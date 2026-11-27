import fs from 'node:fs';
import { Router } from 'express';
import multer from 'multer';
import { notFound } from '../../lib/errors';
import { route, SENT } from '../../lib/http';
import { z } from '../../lib/zod';
import * as svc from './service';

export const backupRouter = Router();
const base = '/backup';
const tags = ['Backup'];
const bigUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 2 * 1024 * 1024 * 1024, files: 1 } }).single('file');

route(backupRouter, base, {
  method: 'post',
  path: '/',
  summary: 'Run a manual backup now',
  tags,
  permission: 'backup.manage',
  status: 201,
  handler: ({ actor }) => svc.runBackup('manual', actor),
});

route(backupRouter, base, {
  method: 'get',
  path: '/list',
  summary: 'Backup files and history',
  tags,
  permission: 'backup.manage',
  handler: () => svc.listBackups(),
});

route(backupRouter, base, {
  method: 'post',
  path: '/restore',
  summary: 'Restore a backup (multipart "file" or JSON { fileName }) — maintenance mode while running',
  tags,
  permission: 'backup.manage',
  upload: bigUpload,
  handler: async ({ req, actor }) => {
    const file = (req as any).file;
    const fileName = typeof req.body?.fileName === 'string' ? req.body.fileName : undefined;
    return svc.restoreBackup(actor, { fileName, upload: file });
  },
});

route(backupRouter, base, {
  method: 'get',
  path: '/:file',
  summary: 'Download a backup file',
  tags,
  permission: 'backup.manage',
  params: z.object({ file: z.string().min(1).max(200) }),
  handler: async ({ params, res }) => {
    const full = svc.safeBackupPath(params.file);
    if (!fs.existsSync(full)) throw notFound('Backup file');
    res.download(full, params.file);
    return SENT;
  },
});
