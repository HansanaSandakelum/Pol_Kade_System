export type ErrorCode =
  | 'UNAUTHORIZED'
  | 'FORBIDDEN'
  | 'OVERRIDE_REQUIRED'
  | 'NOT_FOUND'
  | 'VALIDATION_ERROR'
  | 'CREDIT_LIMIT_EXCEEDED'
  | 'CREDIT_BLOCKED'
  | 'CUSTOMER_OVERDUE'
  | 'INSUFFICIENT_STOCK'
  | 'SESSION_NOT_OPEN'
  | 'SESSION_ALREADY_OPEN'
  | 'PRICE_MISMATCH'
  | 'RETURN_QTY_EXCEEDED'
  | 'CONFLICT'
  | 'PASSWORD_CHANGE_REQUIRED'
  | 'ACCOUNT_LOCKED'
  | 'MAINTENANCE'
  | 'SCHEMA_MISMATCH'
  | 'CLOUD_UNREACHABLE'
  | 'CLOUD_ERROR'
  | 'INTERNAL';

export const ERROR_STATUS: Record<ErrorCode, number> = {
  UNAUTHORIZED: 401,
  FORBIDDEN: 403,
  OVERRIDE_REQUIRED: 403,
  PASSWORD_CHANGE_REQUIRED: 403,
  NOT_FOUND: 404,
  VALIDATION_ERROR: 422,
  CREDIT_LIMIT_EXCEEDED: 409,
  CREDIT_BLOCKED: 409,
  CUSTOMER_OVERDUE: 409,
  INSUFFICIENT_STOCK: 409,
  SESSION_NOT_OPEN: 409,
  SESSION_ALREADY_OPEN: 409,
  PRICE_MISMATCH: 409,
  RETURN_QTY_EXCEEDED: 409,
  CONFLICT: 409,
  ACCOUNT_LOCKED: 423,
  MAINTENANCE: 503,
  SCHEMA_MISMATCH: 409,
  CLOUD_UNREACHABLE: 502,
  CLOUD_ERROR: 502,
  INTERNAL: 500,
};

export class AppError extends Error {
  readonly status: number;
  constructor(
    readonly code: ErrorCode,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.status = ERROR_STATUS[code];
  }
}

export const notFound = (what = 'Resource') => new AppError('NOT_FOUND', `${what} not found`);
export const validation = (message: string, issues: unknown[] = []) =>
  new AppError('VALIDATION_ERROR', message, { issues });
export const conflict = (message: string, details?: unknown) => new AppError('CONFLICT', message, details);
export const forbidden = (message = 'You do not have permission for this action') =>
  new AppError('FORBIDDEN', message);
export const overrideRequired = (permission: string) =>
  new AppError('OVERRIDE_REQUIRED', `Manager approval required (${permission})`, { permission });
