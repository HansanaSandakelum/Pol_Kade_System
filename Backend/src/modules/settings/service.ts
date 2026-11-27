import { prisma, type Db } from '../../db/prisma';
import { audit } from '../../lib/audit';
import { AppError } from '../../lib/errors';
import type { Actor } from '../../middleware/auth';
import { SettingsSchema, type Settings } from './schemas';
import { events } from '../../lib/events';

let cache: { value: Settings; at: number } | null = null;

export function invalidateSettingsCache() {
  cache = null;
}

export async function getSettings(db: Db = prisma): Promise<Settings> {
  if (cache && Date.now() - cache.at < 60_000 && db === prisma) return cache.value;
  const row = await db.setting.findUnique({ where: { id: 1 } });
  const value = SettingsSchema.parse(row?.data ?? {});
  if (db === prisma) cache = { value, at: Date.now() };
  return value;
}

function deepMerge(target: any, src: any): any {
  if (Array.isArray(src) || src === null || typeof src !== 'object') return src;
  const out = { ...(target ?? {}) };
  for (const [k, v] of Object.entries(src)) out[k] = deepMerge(out[k], v);
  return out;
}

export async function updateSettings(actor: Actor, patch: Record<string, unknown>) {
  return prisma.$transaction(async (tx) => {
    const row = await tx.setting.findUnique({ where: { id: 1 } });
    const before = SettingsSchema.parse(row?.data ?? {});
    const merged = deepMerge(before, patch);
    const parsed = SettingsSchema.safeParse(merged);
    if (!parsed.success) {
      throw new AppError('VALIDATION_ERROR', 'Invalid settings', {
        issues: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
      });
    }
    await tx.setting.upsert({
      where: { id: 1 },
      create: { id: 1, data: parsed.data, updatedBy: actor.userId },
      update: { data: parsed.data, updatedBy: actor.userId },
    });
    await audit(tx, actor, { action: 'settings.update', entity: 'settings', entityId: '1', before, after: parsed.data });
    invalidateSettingsCache();
    events.emit('settings.changed', parsed.data);
    return parsed.data;
  });
}
