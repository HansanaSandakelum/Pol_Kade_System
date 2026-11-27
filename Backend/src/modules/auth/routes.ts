import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { route } from '../../lib/http';
import { z } from '../../lib/zod';
import * as svc from './service';
import { env } from '../../config/env';

export const authRouter = Router();

const loginLimiter = rateLimit({
  windowMs: 60_000,
  limit: env.NODE_ENV === 'test' ? 1000 : 10,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  handler: (_req, res) => res.status(429).json({ error: { code: 'UNAUTHORIZED', message: 'Too many login attempts, wait a minute' } }),
});
authRouter.use('/login', loginLimiter);
authRouter.use('/verify-pin', loginLimiter);

const LoginBody = z
  .union([
    z.object({ username: z.string().min(1), password: z.string().min(1), registerId: z.string().optional() }),
    z.object({ userId: z.string().uuid(), pin: z.string().regex(/^\d{4,8}$/), registerId: z.string().optional() }),
  ])
  .openapi('LoginBody');

route(authRouter, '/auth', {
  method: 'post',
  path: '/login',
  summary: 'Log in with username+password or userId+PIN',
  tags: ['Auth'],
  auth: false,
  body: LoginBody,
  handler: ({ body, req }) => svc.login(body as any, req.ip ?? null),
});

route(authRouter, '/auth', {
  method: 'get',
  path: '/users-for-login',
  summary: 'Active users for the PIN login tiles',
  tags: ['Auth'],
  auth: false,
  handler: () => svc.usersForLogin(),
});

route(authRouter, '/auth', {
  method: 'get',
  path: '/me',
  summary: 'Current user, role, permissions and register',
  tags: ['Auth'],
  handler: ({ actor }) => svc.me(actor),
});

route(authRouter, '/auth', {
  method: 'post',
  path: '/verify-pin',
  summary: 'Manager PIN → single-use override token (2 min)',
  tags: ['Auth'],
  body: z.object({ pin: z.string().regex(/^\d{4,8}$/), permission: z.string().min(1) }),
  handler: ({ body, actor }) => svc.verifyPin(actor, body.pin, body.permission),
});

route(authRouter, '/auth', {
  method: 'post',
  path: '/change-password',
  summary: 'Change own password (required on first admin login)',
  tags: ['Auth'],
  body: z.object({ currentPassword: z.string().min(1), newPassword: z.string().min(8) }),
  handler: ({ body, actor }) => svc.changePassword(actor, body.currentPassword, body.newPassword),
});

route(authRouter, '/auth', {
  method: 'post',
  path: '/refresh',
  summary: 'Issue a fresh access token',
  tags: ['Auth'],
  handler: async ({ actor }) => svc.refresh(actor),
});
