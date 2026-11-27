export type { RegisterSession, SessionReport } from '@renderer/types/api';

export interface CashMovementIn {
  type: 'in' | 'out';
  amount: number;
  reason: string;
}
