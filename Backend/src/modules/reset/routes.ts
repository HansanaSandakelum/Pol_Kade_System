import { Router } from 'express';
import { route } from '../../lib/http';
import { z } from '../../lib/zod';
import * as svc from './service';

export const resetRouter = Router();
const base = '/reset';
const tags = ['Reset'];

route(resetRouter, base, {
  method: 'get',
  path: '/preview',
  summary: 'How much data each reset option would delete',
  tags,
  permission: 'data.reset',
  handler: () => svc.preview(),
});

route(resetRouter, base, {
  method: 'post',
  path: '/',
  summary: 'Permanently delete chosen data (backup first). Body: scopes, confirm "RESET", the admin PIN',
  tags,
  permission: 'data.reset',
  body: z.object({
    scopes: z.array(z.enum(svc.RESET_SCOPES)).min(1),
    confirm: z.literal('RESET'),
    pin: z.string().regex(/^\d{4,8}$/),
  }),
  handler: ({ actor, body }) => svc.resetData(actor, body),
});
