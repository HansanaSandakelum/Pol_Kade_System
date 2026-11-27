import { spawn } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { env } from '../../config/env';
import { prisma } from '../../db/prisma';
import { audit } from '../../lib/audit';
import { businessDate } from '../../lib/dates';
import { AppError, conflict, notFound, validation } from '../../lib/errors';
import { logger } from '../../lib/logger';
import { setMaintenance } from '../../middleware/maintenance';
import type { Actor } from '../../middleware/auth';
import { getSettings, invalidateSettingsCache } from '../settings/service';

const FILE_RE = /^[A-Za-z0-9_.-]+\.dump$/;
let running: Promise<unknown> | null = null;

function dbParams() {
  const u = new URL(env.DATABASE_URL);
  return {
    host: u.hostname,
    port: u.port || '5432',
    user: decodeURIComponent(u.username),
    password: decodeURIComponent(u.password),
    database: u.pathname.replace(/^\//, '').split('?')[0],
  };
}

function bin(name: 'pg_dump' | 'pg_restore') {
  const exe = process.platform === 'win32' ? `${name}.exe` : name;
  return env.PG_BIN_PATH ? path.join(env.PG_BIN_PATH, exe) : exe;
}

/** Resolve a backup file name inside BACKUP_DIR (no path traversal). */
export function safeBackupPath(fileName: string) {
  if (!FILE_RE.test(fileName)) throw validation('Invalid backup file name');
  const full = path.resolve(env.BACKUP_DIR, fileName);
  if (path.dirname(full) !== path.resolve(env.BACKUP_DIR)) throw validation('Invalid backup path');
  return full;
}

/** Run a pg tool. Password goes through PGPASSWORD, never the command line. */
function runPg(tool: 'pg_dump' | 'pg_restore', args: string[], opts: { stdoutFile?: string; stdinFile?: string } = {}) {
  const p = dbParams();
  return new Promise<void>((resolve, reject) => {
    let child;
    if (env.PG_DOCKER_CONTAINER) {
      // Development: the DB runs in docker — stream the dump via stdin/stdout.
      const dockerArgs = ['exec', '-i', '-e', 'PGPASSWORD', env.PG_DOCKER_CONTAINER, tool, '-U', p.user, ...args];
      child = spawn('docker', dockerArgs, { env: { ...process.env, PGPASSWORD: p.password }, stdio: ['pipe', 'pipe', 'pipe'] });
    } else {
      child = spawn(bin(tool), ['-h', p.host, '-p', p.port, '-U', p.user, ...args], {
        env: { ...process.env, PGPASSWORD: p.password },
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      });
    }
    let stderr = '';
    child.stderr.on('data', (d) => (stderr += d.toString()));
    if (opts.stdoutFile) child.stdout.pipe(fs.createWriteStream(opts.stdoutFile));
    else child.stdout.resume();
    if (opts.stdinFile) fs.createReadStream(opts.stdinFile).pipe(child.stdin);
    else child.stdin.end();
    child.on('error', (err) => reject(new Error(`${tool} could not start: ${err.message}. Check PG_BIN_PATH in .env`)));
    child.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`${tool} exited with ${code}: ${stderr.trim().slice(-2000)}`))));
  });
}

function stamp(tz: string) {
  const d = new Date();
  const ymd = businessDate(d, tz).replaceAll('-', '');
  const hm = new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).format(d).replaceAll(':', '');
  return { ymd, hm: hm.slice(0, 4), hms: hm };
}

async function prune(keep: number) {
  const files = (await fsp.readdir(env.BACKUP_DIR)).filter((f) => /^grocerease_\d{8}_\d{4,6}(_[a-z_]+)?\.dump$/.test(f)).sort().reverse();
  for (const f of files.slice(keep)) await fsp.rm(path.join(env.BACKUP_DIR, f), { force: true });
}

export async function runBackup(type: 'scheduled' | 'manual' | 'pre_restore', actor: Actor | null = null) {
  if (running && type !== 'pre_restore') throw conflict('A backup or restore is already running');
  const job = (async () => {
    const settings = await getSettings();
    await fsp.mkdir(env.BACKUP_DIR, { recursive: true });
    const s = stamp(settings.locale.timezone);
    let fileName = `grocerease_${s.ymd}_${s.hm}${type === 'pre_restore' ? '_pre_restore' : ''}.dump`;
    if (fs.existsSync(path.join(env.BACKUP_DIR, fileName))) fileName = `grocerease_${s.ymd}_${s.hms}${type === 'pre_restore' ? '_pre_restore' : ''}.dump`;
    const full = path.join(env.BACKUP_DIR, fileName);
    const log = await prisma.backupLog.create({ data: { fileName, status: 'running', type } });
    try {
      const db = dbParams().database;
      if (env.PG_DOCKER_CONTAINER) await runPg('pg_dump', ['-Fc', db], { stdoutFile: full });
      else await runPg('pg_dump', ['-Fc', '-f', full, db]);
      const size = (await fsp.stat(full)).size;
      if (size === 0) throw new Error('pg_dump produced an empty file');
      let copied: string | null = null;
      if (settings.backup.secondaryPath) {
        try {
          await fsp.mkdir(settings.backup.secondaryPath, { recursive: true });
          copied = path.join(settings.backup.secondaryPath, fileName);
          await fsp.copyFile(full, copied);
        } catch (err) {
          logger.error({ err }, 'copy to secondary backup path failed');
          copied = null;
        }
      }
      await prune(settings.backup.keep);
      const done = await prisma.backupLog.update({ where: { id: log.id }, data: { status: 'success', finishedAt: new Date(), sizeBytes: BigInt(size), error: copied || !settings.backup.secondaryPath ? null : 'secondary copy failed' } });
      await audit(prisma, actor, { action: 'backup.create', entity: 'backup', entityId: log.id, after: { fileName, size, type, secondary: copied } });
      logger.info({ fileName, size }, 'backup finished');
      return { ...done, secondaryCopy: copied };
    } catch (err) {
      await fsp.rm(full, { force: true });
      await prisma.backupLog.update({ where: { id: log.id }, data: { status: 'failed', finishedAt: new Date(), error: (err as Error).message.slice(0, 2000) } });
      logger.error({ err }, 'backup failed');
      throw new AppError('INTERNAL', `Backup failed: ${(err as Error).message}`);
    }
  })();
  if (type !== 'pre_restore') running = job;
  try {
    return await job;
  } finally {
    if (type !== 'pre_restore') running = null;
  }
}

export async function listBackups() {
  await fsp.mkdir(env.BACKUP_DIR, { recursive: true });
  const files = await Promise.all(
    (await fsp.readdir(env.BACKUP_DIR))
      .filter((f) => FILE_RE.test(f))
      .map(async (f) => {
        const st = await fsp.stat(path.join(env.BACKUP_DIR, f));
        return { fileName: f, sizeBytes: st.size, modifiedAt: st.mtime };
      }),
  );
  files.sort((a, b) => b.modifiedAt.getTime() - a.modifiedAt.getTime());
  const logs = await prisma.backupLog.findMany({ orderBy: { startedAt: 'desc' }, take: 50 });
  const lastSuccess = logs.find((l) => l.status === 'success') ?? null;
  return { directory: env.BACKUP_DIR, files, logs, lastSuccessAt: lastSuccess?.finishedAt ?? null };
}

async function runMigrations() {
  const prismaCli = path.resolve(process.cwd(), 'node_modules', 'prisma', 'build', 'index.js');
  await new Promise<void>((resolve, reject) => {
    const child = spawn(process.execPath, [prismaCli, 'migrate', 'deploy'], { env: process.env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (out += d));
    child.on('error', reject);
    child.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`migrate deploy failed: ${out.slice(-2000)}`))));
  });
}

/** Restore: pre_restore backup → maintenance mode → pg_restore --clean → migrations → leave maintenance. */
export async function restoreBackup(actor: Actor, src: { fileName?: string; upload?: { buffer: Buffer; originalname: string } }) {
  if (running) throw conflict('A backup or restore is already running');
  let full: string;
  if (src.upload) {
    if (!/\.dump$/i.test(src.upload.originalname)) throw validation('Upload a .dump file made by GrocerEase');
    await fsp.mkdir(env.BACKUP_DIR, { recursive: true });
    const name = `uploaded_${Date.now()}.dump`;
    full = safeBackupPath(name);
    await fsp.writeFile(full, src.upload.buffer);
  } else if (src.fileName) {
    full = safeBackupPath(src.fileName);
    if (!fs.existsSync(full)) throw notFound('Backup file');
  } else {
    throw validation('Give a backup fileName or upload a file');
  }
  const head = Buffer.alloc(5);
  const fd = await fsp.open(full, 'r');
  await fd.read(head, 0, 5, 0);
  await fd.close();
  if (head.toString('latin1') !== 'PGDMP') throw validation('Not a PostgreSQL custom-format dump');

  const job = (async () => {
    const pre = await runBackup('pre_restore', actor);
    setMaintenance(true, 'Restoring a backup — please wait');
    const started = new Date();
    try {
      await prisma.$disconnect();
      const db = dbParams().database;
      const args = ['--clean', '--if-exists', '--no-owner', '--no-privileges', '--single-transaction', '-d', db];
      if (env.PG_DOCKER_CONTAINER) await runPg('pg_restore', args, { stdinFile: full });
      else await runPg('pg_restore', [...args, full]);
      await runMigrations();
      await prisma.$connect();
      invalidateSettingsCache();
      await prisma.backupLog.create({ data: { fileName: path.basename(full), status: 'success', type: 'pre_restore', startedAt: started, finishedAt: new Date(), error: `restored (pre-restore copy: ${pre.fileName})` } });
      await audit(prisma, actor, { action: 'backup.restore', entity: 'backup', after: { restored: path.basename(full), preRestore: pre.fileName } });
      return { restored: path.basename(full), preRestoreBackup: pre.fileName };
    } catch (err) {
      await prisma.$connect().catch(() => undefined);
      logger.error({ err }, 'restore failed');
      throw new AppError('INTERNAL', `Restore failed: ${(err as Error).message}. The pre-restore backup ${pre.fileName} is available.`);
    } finally {
      setMaintenance(false);
    }
  })();
  running = job;
  try {
    return await job;
  } finally {
    running = null;
  }
}
