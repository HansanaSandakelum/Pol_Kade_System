import { get, http, post } from './client';
import type { Health, LoginResult, LoginTile, OverrideGrant } from '@renderer/types/api';

export const authApi = {
  health: async (): Promise<Health> => (await http.get<{ data: Health }>('/health', { timeout: 4000, skipOverride: true } as object)).data.data,
  usersForLogin: () => get<LoginTile[]>('/auth/users-for-login'),
  loginPin: (userId: string, pin: string, registerId: string) =>
    post<LoginResult>('/auth/login', { userId, pin, registerId }, { skipOverride: true, skipAuthRedirect: true }),
  loginPassword: (username: string, password: string, registerId: string) =>
    post<LoginResult>('/auth/login', { username, password, registerId }, { skipOverride: true, skipAuthRedirect: true }),
  me: () => get<{ user: LoginResult['user']; role: LoginResult['role']; permissions: string[]; register: LoginResult['register'] }>('/auth/me'),
  verifyPin: (pin: string, permission: string) => post<OverrideGrant>('/auth/verify-pin', { pin, permission }, { skipOverride: true, skipAuthRedirect: true }),
  // A wrong current password answers 401 — that must show an error, not log the user out.
  changePassword: (currentPassword: string, newPassword: string) => post<{ ok: true }>('/auth/change-password', { currentPassword, newPassword }, { skipAuthRedirect: true }),
};
