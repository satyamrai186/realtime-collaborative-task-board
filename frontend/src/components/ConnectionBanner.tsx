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
    dotClass: "bg-emerald-500",
    textClass: "text-slate-700 bg-white/75 border border-white/80",
  },
  offline: {
    label: "Offline",
    dotClass: "bg-rose-500",
    textClass: "text-rose-700 bg-rose-50 border border-rose-200",
    bannerClass: "border-rose-200 bg-rose-50/90 text-rose-800 backdrop-blur-sm",
    hint: "Changes are saved locally and will sync automatically when reconnected.",
  },
  reconnecting: {
    label: "Reconnecting",
    dotClass: "bg-amber-500 animate-pulse",
    textClass: "text-amber-800 bg-amber-50 border border-amber-200",
    bannerClass: "border-amber-200 bg-amber-50/90 text-amber-800 backdrop-blur-sm",
    hint: "Restoring real-time WebSocket connection...",
  },
  syncing: {
    label: "Syncing",
    dotClass: "bg-sky-500 animate-ping",
    textClass: "text-sky-800 bg-sky-50 border border-sky-200",
    bannerClass: "border-sky-200 bg-sky-50/90 text-sky-800 backdrop-blur-sm",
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
      className={`flex items-center gap-1.5 rounded-xl px-2.5 py-1.5 text-xs font-semibold shadow-xs ${cfg.textClass}`}
    >
      <span className={`h-2 w-2 rounded-full ${cfg.dotClass}`} />
      <span>{cfg.label}</span>
      {queuedCount > 0 && (
        <span className="ml-1 rounded-full bg-amber-500/20 px-1.5 py-0.5 text-[11px] font-bold text-amber-800">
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
