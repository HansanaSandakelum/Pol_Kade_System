import { useEffect, useRef } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { authApi } from '@renderer/api/auth';
import { settingsApi } from '@renderer/api/backoffice';
import { sessionsApi } from '@renderer/api/sessions';
import { useAuthStore } from '@renderer/stores/authStore';
import { useConnectionStore } from '@renderer/stores/connectionStore';
import { setMoneyFormat } from '@renderer/lib/money';
import type { Settings } from '@renderer/types/api';

/** Server settings (shop profile, credit rules, scale barcode format …). */
export function useSettings() {
  const token = useAuthStore((s) => s.token);
  const q = useQuery({ queryKey: ['settings'], queryFn: settingsApi.get, enabled: !!token, staleTime: 60_000 });
  useEffect(() => {
    if (q.data) setMoneyFormat({ symbol: q.data.locale.symbol });
  }, [q.data]);
  return q;
}
export const useSettingsData = (): Settings | undefined => useSettings().data;

/** Poll GET /health every 10 s (every 3 s while still waiting for the server). */
export function useHealthPolling() {
  const { status } = useConnectionStore();
  const qc = useQueryClient();
  const wasOffline = useRef(false);
  useEffect(() => {
    let stop = false;
    let timer: ReturnType<typeof setTimeout>;
    const tick = async () => {
      try {
        const h = await authApi.health();
        useConnectionStore.getState().markOk(h);
        if (wasOffline.current) {
          wasOffline.current = false;
          void qc.invalidateQueries();
        }
      } catch {
        useConnectionStore.getState().markFailure();
        wasOffline.current = true;
      }
      if (!stop) timer = setTimeout(tick, useConnectionStore.getState().status === 'online' ? 10_000 : 3_000);
    };
    void tick();
    return () => {
      stop = true;
      clearTimeout(timer);
    };
  }, [qc]);
  return status;
}

/** Lock the screen after N idle minutes. */
export function useIdleLock(minutes: number | undefined) {
  const token = useAuthStore((s) => s.token);
  const locked = useAuthStore((s) => s.locked);
  useEffect(() => {
    if (!token || locked || !minutes) return;
    let last = Date.now();
    const bump = () => (last = Date.now());
    const events = ['mousemove', 'mousedown', 'keydown', 'touchstart', 'wheel'];
    events.forEach((e) => window.addEventListener(e, bump, { passive: true }));
    const iv = setInterval(() => {
      if (Date.now() - last > minutes * 60_000) useAuthStore.getState().lock();
    }, 5_000);
    return () => {
      events.forEach((e) => window.removeEventListener(e, bump));
      clearInterval(iv);
    };
  }, [token, locked, minutes]);
}

/** The open register session of this till (null when closed). */
export function useCurrentSession() {
  const register = useAuthStore((s) => s.register);
  return useQuery({
    queryKey: ['session', register?.id],
    queryFn: () => sessionsApi.current(register?.id),
    enabled: !!register,
    staleTime: 15_000,
    refetchInterval: 60_000,
  });
}
