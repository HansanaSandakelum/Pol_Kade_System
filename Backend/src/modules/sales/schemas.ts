import { z, zCents, zCentsNonNeg, zCentsPos, zDiscount, zId, zPaymentMethod, zQty } from '../../lib/zod';

export const SaleLineInput = z
  .object({
    productId: zId.optional(),
    /** misc item (needs sale.misc_item) — no product */
    misc: z.object({ name: z.string().min(1).max(200), price: zCentsNonNeg }).optional(),
    qty: zQty,
    barcode: z.string().max(64).optional(),
    /** unit price override in cents (needs sale.price_override when it differs) */
    unitPrice: zCentsNonNeg.optional(),
    /** price-embedded scale barcode: exact line amount in cents */
    linePrice: zCentsNonNeg.optional(),
    discount: zDiscount.optional(),
    note: z.string().max(300).optional(),
  })
  .refine((l) => !!l.productId !== !!l.misc, 'Each line needs either productId or misc')
  .openapi('SaleLineInput');

export const PaymentInput = z
  .object({
    method: zPaymentMethod,
    /** amount applied (cash: may exceed what is due → change) */
    amount: zCentsPos,
    /** cash handed over (defaults to amount) */
    tendered: zCentsPos.optional(),
    reference: z.string().max(100).optional(),
    giftCardCode: z.string().max(64).optional(),
    giftCardId: zId.optional(),
  })
  .openapi('PaymentInput');

export const QuoteBody = z
  .object({
    customerId: zId.nullable().optional(),
    lines: z.array(SaleLineInput).min(1).max(500),
    cartDiscount: zDiscount.nullable().optional(),
    paymentMethods: z.array(zPaymentMethod).optional(),
    payments: z.array(PaymentInput).optional(),
  })
  .openapi('QuoteBody');

export const CreateSaleBody = z
  .object({
    clientSaleId: z.string().min(8).max(64),
    sessionId: zId,
    registerId: zId.optional(),
    customerId: zId.nullable().optional(),
    lines: z.array(SaleLineInput).min(1).max(500),
    cartDiscount: zDiscount.nullable().optional(),
    payments: z.array(PaymentInput).min(1).max(10),
    /** total the till computed, in cents — must equal the server total */
    total: zCents,
    note: z.string().max(500).optional(),
    overrideToken: z.string().optional(),
  })
  .openapi('CreateSaleBody');

export type QuoteInput = z.infer<typeof QuoteBody>;
export type CreateSaleInput = z.infer<typeof CreateSaleBody>;
export type SaleLineIn = z.infer<typeof SaleLineInput>;
export type PaymentIn = z.infer<typeof PaymentInput>;
