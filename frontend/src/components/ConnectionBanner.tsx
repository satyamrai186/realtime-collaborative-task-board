import type { ConnectionStatus } from "../hooks/useBoardConnection";

interface ConnectionBannerProps {
  status: ConnectionStatus;
  queuedCount: number;
}

const STATUS_META: Record<
  ConnectionStatus,
  {
    label: string;
    dotClass: string;
    textClass: string;
    bannerClass?: string;
    hint?: string;
  }
> = {
  online: {
    label: "Online",
    dotClass: "bg-emerald-400",
    textClass: "text-white/90",
  },
  offline: {
    label: "Offline",
    dotClass: "bg-rose-400",
    textClass: "text-rose-200",
    bannerClass: "border-rose-300/40 bg-rose-950/60 text-rose-100 backdrop-blur-sm",
    hint: "Changes are saved locally and will sync automatically when reconnected.",
  },
  reconnecting: {
    label: "Reconnecting",
    dotClass: "bg-amber-300 animate-pulse",
    textClass: "text-amber-200",
    bannerClass: "border-amber-300/40 bg-amber-950/60 text-amber-100 backdrop-blur-sm",
    hint: "Restoring real-time WebSocket connection...",
  },
  syncing: {
    label: "Syncing",
    dotClass: "bg-sky-300 animate-ping",
    textClass: "text-sky-100",
    bannerClass: "border-sky-300/40 bg-sky-950/60 text-sky-100 backdrop-blur-sm",
    hint: "Replaying offline changes sequentially to the server...",
  },
};

export function ConnectionStatusPill({
  status,
  queuedCount,
}: ConnectionBannerProps) {
  const cfg = STATUS_META[status];

  return (
    <div
      className={`flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium ${cfg.textClass}`}
    >
      <span className={`h-2 w-2 rounded-full ${cfg.dotClass}`} />
      <span>{cfg.label}</span>
      {queuedCount > 0 && (
        <span className="ml-1 rounded bg-white/20 px-1.5 py-0.5 text-[11px] font-semibold text-white">
          {queuedCount} queued
        </span>
      )}
    </div>
  );
}

export function ConnectionBanner({
  status,
  queuedCount,
}: ConnectionBannerProps) {
  const cfg = STATUS_META[status];
  if (!cfg.bannerClass) return null;

  return (
    <div
      role="status"
      className={`mx-6 mt-3 flex flex-wrap items-center justify-between gap-4 rounded-lg border px-4 py-2 text-xs ${cfg.bannerClass}`}
    >
      <span>
        <strong className="font-semibold">{cfg.label}</strong> — {cfg.hint}
      </span>
      {queuedCount > 0 && (
        <span className="shrink-0 rounded bg-white/15 px-2 py-0.5 text-[11px] font-semibold text-white">
          {queuedCount} pending {queuedCount === 1 ? "change" : "changes"}
        </span>
      )}
    </div>
  );
}
