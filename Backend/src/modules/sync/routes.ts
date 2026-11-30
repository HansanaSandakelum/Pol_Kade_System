/** Shop-side cloud sync routes (APP_MODE=shop). */
import { Router } from 'express';
import { route } from '../../lib/http';
import { z } from '../../lib/zod';
import { queueStatus } from './queue';
import { isSyncStale } from './stale';
import { syncAgent } from '../../jobs/sync.job';
import { pairWithCloud, unpair } from './service';
import { startRestore } from './restore';

export const syncRouter = Router();
const base = '/sync';
const tags = ['Cloud sync'];

route(syncRouter, base, {
  method: 'get',
  path: '/status',
  summary: 'Cloud sync status: paired?, changes waiting, last success / error, next automatic run',
  tags,
  handler: async () => ({ ...(await queueStatus()), stale: await isSyncStale(), agent: syncAgent.status() }),
});

route(syncRouter, base, {
  method: 'post',
  path: '/pair',
  summary: 'Pair this PC with a cloud (one-time code) and queue a full copy of the database',
  tags,
  permission: 'settings.manage',
  body: z.object({ cloudUrl: z.string().min(8).max(300), code: z.string().min(4).max(20) }),
  handler: ({ body, actor }) => pairWithCloud(actor, body),
});

route(syncRouter, base, {
  method: 'post',
  path: '/unpair',
  summary: 'Disconnect this PC from the cloud',
  tags,
  permission: 'settings.manage',
  handler: ({ actor }) => unpair(actor),
});

route(syncRouter, base, {
  method: 'post',
  path: '/now',
  summary: 'Send everything waiting to the cloud now',
  tags,
  handler: () => syncAgent.syncNow(),
});

route(syncRouter, base, {
  method: 'post',
  path: '/restore',
  summary: 'Restore this PC from the cloud (replaces ALL data on this PC). Progress: GET /health → restore',
  tags,
  permission: 'backup.manage',
  status: 202,
  body: z.object({ cloudUrl: z.string().min(8).max(300), code: z.string().min(4).max(20), replaceExisting: z.boolean().optional() }),
  handler: ({ body, actor }) => startRestore(actor, body),
});
