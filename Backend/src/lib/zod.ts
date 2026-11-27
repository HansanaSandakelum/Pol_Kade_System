import { extendZodWithOpenApi } from '@asteasolutions/zod-to-openapi';
import { z } from 'zod';

extendZodWithOpenApi(z);

export { z };

// ── Reusable field schemas ──
export const zId = z.string().uuid();
/** Money in integer cents. */
export const zCents = z.number().int().safe();
export const zCentsPos = zCents.positive();
export const zCentsNonNeg = zCents.nonnegative();
/** Quantities: up to 3 decimals. */
export const zQty = z
  .number()
  .positive()
  .refine((v) => Math.abs(Math.round(v * 1000) - v * 1000) < 1e-6, 'Quantity allows at most 3 decimals');
export const zSignedQty = z
  .number()
  .refine((v) => v !== 0, 'Quantity must not be zero')
  .refine((v) => Math.abs(Math.round(v * 1000) - v * 1000) < 1e-6, 'Quantity allows at most 3 decimals');
export const zYmd = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Expected YYYY-MM-DD');
export const zBoolQ = z
  .union([z.boolean(), z.enum(['true', 'false', '1', '0'])])
  .transform((v) => v === true || v === 'true' || v === '1');
export const zDiscount = z.discriminatedUnion('type', [
  z.object({ type: z.literal('percent'), value: z.number().min(0).max(100) }),
  z.object({ type: z.literal('amount'), value: zCentsNonNeg }),
]);
export const zPaymentMethod = z.enum(['cash', 'card', 'credit', 'qr', 'bank', 'gift_card', 'store_credit', 'loyalty']);

export const PaginationQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(25),
  search: z.string().trim().optional(),
  sort: z
    .string()
    .regex(/^[a-zA-Z_]+:(asc|desc)$/)
    .optional(),
});
export type Pagination = z.infer<typeof PaginationQuery>;
