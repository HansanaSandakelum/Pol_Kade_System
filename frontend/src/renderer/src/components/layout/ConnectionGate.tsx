import { useEffect, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { CloudDownload, Loader2, Play, ServerCrash, Wrench } from 'lucide-react';
import type { ServerInfo } from '@shared/types/ipc';
import { Button, Input, Label } from '@renderer/components/ui';
import { useConnectionStore } from '@renderer/stores/connectionStore';
import { useConfigStore } from '@renderer/stores/configStore';
import { getBackendUrl, setBaseUrl } from '@renderer/api/client';
import { useHealthPolling } from '@renderer/hooks/useAppData';

/**
 * Until the backend answers /health: "Starting POS server…" (retry every 3 s);
 * after 60 s: "POS server is not running" with Retry + connection settings.
 * While a restore runs: full-screen maintenance message.
 */
export function ConnectionGate({ children }: { children: ReactNode }) {
  const { t } = useTranslation();
  useHealthPolling();
  const { status, everConnected, startedAt, maintenance, restartWaiting } = useConnectionStore();
  const restore = useConnectionStore((s) => s.health?.restore);
  const [now, setNow] = useState(Date.now());
  const [showSettings, setShowSettings] = useState(false);
  useEffect(() => {
    const iv = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(iv);
  }, []);
  // The shop server installed by the one-.exe installer (two Windows services): offer to start it.
  const down = !everConnected && status !== 'online' && now - startedAt > 60_000;
  const [server, setServer] = useState<ServerInfo | null>(null);
  const [starting, setStarting] = useState(false);
  const [startMsg, setStartMsg] = useState<string | null>(null);
  useEffect(() => {
    if (down && window.pos?.server) void window.pos.server.info().then(setServer, () => setServer(null));
  }, [down]);
  const startServer = async () => {
    if (!window.pos?.server) return;
    setStarting(true);
    setStartMsg(null);
    try {
      const r = await window.pos.server.start();
      setStartMsg(r.message);
      if (r.ok) restartWaiting();
      setServer(await window.pos.server.info());
    } finally {
      setStarting(false);
    }
  };

  if (maintenance) {
    if (restore?.state === 'running') {
      const pct = restore.rowsTotal ? Math.min(100, Math.round((restore.rowsDone / restore.rowsTotal) * 100)) : 0;
      return (
        <FullScreen icon={<CloudDownload className="h-10 w-10 text-accent-soft" />} title="Restoring this PC from the cloud" text="Please wait and keep this PC switched on. Selling is paused until it finishes.">
          <div className="mx-auto w-80 text-left">
            <div className="h-2 overflow-hidden rounded-full bg-sidebar-active">
              <div className="h-full rounded-full bg-accent transition-[width] duration-500" style={{ width: `${pct}%` }} />
            </div>
            <p className="mt-3 flex justify-between text-[13px] text-sidebar-muted">
              <span className="truncate">{restore.step}{restore.table ? ` · ${restore.table.replace(/_/g, ' ')}` : ''}</span>
              <span className="tabular-nums">{pct}%</span>
            </p>
            <p className="mt-1 text-[12px] tabular-nums text-sidebar-muted">
              {restore.rowsDone.toLocaleString()} of {restore.rowsTotal.toLocaleString()} records
            </p>
          </div>
        </FullScreen>
      );
    }
    return (
      <FullScreen icon={<Wrench className="h-10 w-10 text-accent-soft" />} title={t('conn.maintenance')} text={t('conn.maintenanceHint')}>
        <Loader2 className="mx-auto h-6 w-6 animate-spin text-sidebar-muted" />
      </FullScreen>
    );
  }
  if (everConnected || status === 'online') return <>{children}</>;

  const waitedLong = now - startedAt > 60_000;
  if (!waitedLong) {
    return (
      <FullScreen icon={<Loader2 className="h-10 w-10 animate-spin text-accent-soft" />} title={t('conn.starting')} text={t('conn.startingHint')}>
        <p className="text-[12px] text-sidebar-muted">{getBackendUrl()}</p>
      </FullScreen>
    );
  }
  return (
    <FullScreen icon={<ServerCrash className="h-10 w-10 text-danger" />} title={t('conn.down')} text={t('conn.downHint', { url: getBackendUrl() })}>
      {server?.services && (
        <p className="mb-4 text-[13px] text-sidebar-muted">
          Database: {serviceWord(server.database)} · API: {serviceWord(server.api)}
        </p>
      )}
      <div className="flex justify-center gap-3">
        {server?.services && (
          <Button size="lg" icon={<Play className="h-5 w-5" />} loading={starting} onClick={() => void startServer()}>
            Start server
          </Button>
        )}
        <Button size="lg" variant={server?.services ? 'secondary' : 'primary'} onClick={restartWaiting}>
          {t('conn.retry')}
        </Button>
        <Button size="lg" variant="secondary" onClick={() => setShowSettings(!showSettings)}>
          {t('conn.settings')}
        </Button>
      </div>
      {startMsg && <p className="mt-4 text-[14px] text-white">{startMsg}</p>}
      {showSettings && <BackendUrlForm onSaved={restartWaiting} />}
    </FullScreen>
  );
}

const serviceWord = (s: string | null) => (s === null ? 'not installed' : s === 'RUNNING' ? 'running' : s === 'STOPPED' ? 'stopped' : s.toLowerCase().replace(/_/g, ' '));

function BackendUrlForm({ onSaved }: { onSaved: () => void }) {
  const cfg = useConfigStore();
  const [url, setUrl] = useState(cfg.config.backendUrl);
  return (
    <div className="mx-auto mt-6 max-w-md rounded-xl bg-card p-4 text-left">
      <Label>Backend URL</Label>
      <div className="flex gap-2">
        <Input value={url} onChange={(e) => setUrl(e.target.value)} />
        <Button
          onClick={async () => {
            await cfg.set('backendUrl', url.replace(/\/+$/, ''));
            setBaseUrl(useConfigStore.getState().config.backendUrl);
            onSaved();
          }}
        >
          Save
        </Button>
      </div>
    </div>
  );
}

function FullScreen({ icon, title, text, children }: { icon: ReactNode; title: string; text: string; children?: ReactNode }) {
  return (
    <div className="flex h-screen w-screen items-center justify-center bg-sidebar p-8">
      <div className="max-w-xl text-center">
        <div className="mb-6 flex justify-center">{icon}</div>
        <h1 className="text-[28px] font-bold tracking-tight text-white">{title}</h1>
        <p className="mx-auto mt-3 max-w-md text-[15px] text-sidebar-muted">{text}</p>
        <div className="mt-8">{children}</div>
      </div>
    </div>
  );
}
