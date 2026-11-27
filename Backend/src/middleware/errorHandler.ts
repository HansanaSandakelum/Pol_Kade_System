import type { NextFunction, Request, Response } from 'express';
import { Prisma } from '@prisma/client';
import { AppError } from '../lib/errors';
import { logger } from '../lib/logger';

export function notFoundHandler(req: Request, res: Response) {
  res.status(404).json({ error: { code: 'NOT_FOUND', message: `Route ${req.method} ${req.path} not found` } });
}

export function errorHandler(err: unknown, req: Request, res: Response, _next: NextFunction) {
  if (err instanceof AppError) {
    if (err.status >= 500) logger.error({ err, reqId: (req as any).id }, err.message);
    return res.status(err.status).json({ error: { code: err.code, message: err.message, details: err.details } });
  }
  const e = err as any;
  if (e?.type === 'entity.too.large') {
    return res.status(413).json({ error: { code: 'VALIDATION_ERROR', message: 'Request body too large' } });
  }
  if (e?.type === 'entity.parse.failed') {
    return res.status(422).json({ error: { code: 'VALIDATION_ERROR', message: 'Malformed JSON body' } });
  }
  if (e?.name === 'MulterError') {
    return res.status(422).json({ error: { code: 'VALIDATION_ERROR', message: e.message } });
  }
  if (err instanceof Prisma.PrismaClientKnownRequestError) {
    if (err.code === 'P2002') {
      return res.status(409).json({
        error: { code: 'CONFLICT', message: 'A record with the same unique value already exists', details: { target: err.meta?.target } },
      });
    }
    if (err.code === 'P2025') return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Record not found' } });
    if (err.code === 'P2003') {
      return res.status(409).json({ error: { code: 'CONFLICT', message: 'The record is referenced by other data', details: { field: err.meta?.field_name } } });
    }
  }
  const msg = String(e?.message ?? '');
  if (msg.includes('append-only') || msg.includes('can never be deleted') || msg.includes('walk-in customer')) {
    return res.status(409).json({ error: { code: 'CONFLICT', message: msg.split('\n').pop()?.trim() || msg } });
  }
  logger.error({ err, reqId: (req as any).id, path: req.path }, 'unhandled error');
  if (process.env.DEBUG_ERRORS) console.error(err);
  return res.status(500).json({ error: { code: 'INTERNAL', message: 'Unexpected server error' } });
}
