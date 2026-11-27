import { get, getList, post } from './client';
import type { CashMovementIn, RegisterSession, SessionReport } from './types-extra';

export const sessionsApi = {
  current: (registerId?: string) => get<RegisterSession | null>('/register-sessions/current', { registerId }),
  open: (openingFloat: number, openingDenoms: Record<string, number> | null, note?: string) =>
    post<RegisterSession>('/register-sessions/open', { openingFloat, openingDenoms, note }),
  cashMovement: (id: string, body: CashMovementIn) => post(`/register-sessions/${id}/cash-movement`, body),
  xReport: (id: string) => get<SessionReport>(`/register-sessions/${id}/x-report`),
  close: (id: string, countedCash: number, countedDenoms: Record<string, number> | null, note?: string) =>
    post<{ session: RegisterSession; zReport: SessionReport }>(`/register-sessions/${id}/close`, { countedCash, countedDenoms, note }),
  list: (q: { from?: string; to?: string; page?: number; pageSize?: number }) => getList<RegisterSession>('/register-sessions', q),
  detail: (id: string) => get<RegisterSession & { report: SessionReport; cashMovements: { id: string; type: string; amount: number; reason: string | null; at: string }[] }>(`/register-sessions/${id}`),
};
