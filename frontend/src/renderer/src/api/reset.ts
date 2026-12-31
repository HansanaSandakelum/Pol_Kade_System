import { get, post } from './client';

export const RESET_SCOPES = ['sales', 'credit', 'customers', 'products', 'stock', 'purchases', 'expenses'] as const;
export type ResetScope = (typeof RESET_SCOPES)[number];

export interface ResetPreview {
  counts: {
    sales: { sales: number; returns: number };
    credit: { entries: number };
    customers: { customers: number };
    products: { products: number };
    stock: { movements: number };
    purchases: { suppliers: number; grns: number };
    expenses: { expenses: number };
  };
  openSessions: number;
  requires: Record<ResetScope, ResetScope[]>;
}

export interface ResetResult {
  scopes: ResetScope[];
  deleted: Record<string, number>;
  backupFile: string;
}

export const resetApi = {
  preview: () => get<ResetPreview>('/reset/preview'),
  // backup + delete can take a while on a big database
  run: (scopes: ResetScope[], pin: string) => post<ResetResult>('/reset', { scopes, confirm: 'RESET', pin }, { timeout: 900_000 }),
};
