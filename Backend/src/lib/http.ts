/**
 * `route()` registers one endpoint: Express handler + Zod validation + auth/permission
 * checks + OpenAPI documentation + response envelope + optional idempotency.
 */
import type { NextFunction, Request, RequestHandler, Response, Router } from 'express';
import { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import type { ZodTypeAny, z as Z } from 'zod';
import { z } from './zod';
import { AppError } from './errors';
import { ListResult } from './pagination';
import { authenticate, type Actor } from '../middleware/auth';
import { requirePermission } from '../middleware/permissions';
import { prisma } from '../db/prisma';

export const registry = new OpenAPIRegistry();
registry.registerComponent('securitySchemes', 'bearerAuth', { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' });

/** A raw response the handler already sent (files, streams). */
export const SENT = Symbol('sent');

export interface HandlerCtx<B, Q, P> {
  body: B;
  query: Q;
  params: P;
  actor: Actor;
  req: Request;
  res: Response;
}

type Infer<T> = T extends ZodTypeAny ? Z.infer<T> : undefined;

export interface RouteDef<B extends ZodTypeAny | undefined, Q extends ZodTypeAny | undefined, P extends ZodTypeAny | undefined> {
  method: 'get' | 'post' | 'patch' | 'put' | 'delete';
  path: string;
  summary: string;
  tags: string[];
  /** default true */
  auth?: boolean;
  /** permission required (an override token can satisfy it when `overridable`) */
  permission?: string;
  overridable?: boolean;
  body?: B;
  query?: Q;
  params?: P;
  status?: number;
  /** multipart upload middleware (multer) */
  upload?: RequestHandler;
  /** support the Idempotency-Key header (24 h) */
  idempotent?: boolean;
  description?: string;
  handler: (ctx: HandlerCtx<Infer<B>, Infer<Q>, Infer<P>>) => Promise<unknown>;
}

const envelope = z.object({ data: z.any(), meta: z.any().optional() });
const errorEnvelope = z.object({
  error: z.object({ code: z.string(), message: z.string(), details: z.any().optional() }),
});

function toOpenApiPath(p: string) {
  return p.replace(/:([A-Za-z0-9_]+)/g, '{$1}');
}

async function withIdempotency(req: Request, res: Response, scope: string, run: () => Promise<{ status: number; body: unknown }>) {
  const key = req.header('Idempotency-Key');
  if (!key) {
    const r = await run();
    return res.status(r.status).json(r.body);
  }
  const fullKey = `${scope}:${key}`;
  const inserted = await prisma.$executeRaw`
    INSERT INTO idempotency_keys (key, scope, status_code, response) VALUES (${fullKey}, ${scope}, 0, '{}'::jsonb)
    ON CONFLICT (key) DO NOTHING`;
  if (inserted === 0) {
    const existing = await prisma.idempotencyKey.findUnique({ where: { key: fullKey } });
    if (existing && existing.statusCode > 0) {
      res.setHeader('Idempotent-Replay', 'true');
      return res.status(existing.statusCode).json(existing.response);
    }
    throw new AppError('CONFLICT', 'A request with this Idempotency-Key is still being processed');
  }
  try {
    const r = await run();
    await prisma.idempotencyKey.update({
      where: { key: fullKey },
      data: { statusCode: r.status, response: JSON.parse(JSON.stringify(r.body)) },
    });
    return res.status(r.status).json(r.body);
  } catch (err) {
    await prisma.idempotencyKey.delete({ where: { key: fullKey } }).catch(() => undefined);
    throw err;
  }
}

export function route<B extends ZodTypeAny | undefined = undefined, Q extends ZodTypeAny | undefined = undefined, P extends ZodTypeAny | undefined = undefined>(
  router: Router,
  basePath: string,
  def: RouteDef<B, Q, P>,
) {
  const auth = def.auth !== false;
  const middlewares: RequestHandler[] = [];
  if (auth) middlewares.push(authenticate);
  if (def.permission) middlewares.push(requirePermission(def.permission, { overridable: def.overridable ?? false }));
  if (def.upload) middlewares.push(def.upload);

  const handler = async (req: Request, res: Response, _next: NextFunction) => {
    const parse = (schema: ZodTypeAny | undefined, value: unknown, where: string) => {
      if (!schema) return undefined;
      const r = schema.safeParse(value ?? {});
      if (!r.success) {
        throw new AppError('VALIDATION_ERROR', `Invalid ${where}`, {
          issues: r.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message, code: i.code })),
        });
      }
      return r.data;
    };
    const ctx = {
      body: parse(def.body, req.body, 'request body'),
      query: parse(def.query, req.query, 'query string'),
      params: parse(def.params, req.params, 'path parameters'),
      actor: (req as any).actor as Actor,
      req,
      res,
    } as HandlerCtx<Infer<B>, Infer<Q>, Infer<P>>;

    const run = async () => {
      const result = await def.handler(ctx);
      if (result === SENT) return { status: -1, body: null };
      if (result instanceof ListResult) return { status: def.status ?? 200, body: { data: result.items, meta: result.meta } };
      if (result && typeof result === 'object' && '__envelope' in (result as any)) {
        const r = result as any;
        return { status: r.status ?? def.status ?? 200, body: { data: r.data, meta: r.meta } };
      }
      return { status: def.status ?? 200, body: { data: result ?? null } };
    };

    if (def.idempotent) {
      return withIdempotency(req, res, `${def.method}:${basePath}${def.path}`, run);
    }
    const r = await run();
    if (r.status === -1) return;
    res.status(r.status).json(r.body);
  };

  router[def.method](def.path, ...middlewares, handler);

  // ── OpenAPI ──
  const request: Record<string, unknown> = {};
  if (def.params) request.params = def.params;
  if (def.query) request.query = def.query;
  if (def.body) request.body = { content: { 'application/json': { schema: def.body } } };
  if (def.upload) request.body = { content: { 'multipart/form-data': { schema: z.object({ file: z.any() }) } } };
  const headers = def.idempotent ? z.object({ 'idempotency-key': z.string().optional() }) : undefined;
  if (headers) request.headers = headers;
  registry.registerPath({
    method: def.method,
    path: toOpenApiPath(`/api/v1${basePath}${def.path === '/' ? '' : def.path}`),
    summary: def.summary,
    description: [def.description, def.permission ? `Permission: \`${def.permission}\`${def.overridable ? ' (manager override allowed)' : ''}` : '']
      .filter(Boolean)
      .join('\n\n'),
    tags: def.tags,
    security: auth ? [{ bearerAuth: [] }] : [],
    request: request as any,
    responses: {
      [def.status ?? 200]: { description: 'Success', content: { 'application/json': { schema: envelope } } },
      default: { description: 'Error', content: { 'application/json': { schema: errorEnvelope } } },
    },
  });
}

/** Return a custom status/meta from a handler. */
export const respond = (data: unknown, opts: { status?: number; meta?: unknown } = {}) => ({
  __envelope: true,
  data,
  status: opts.status,
  meta: opts.meta,
});
