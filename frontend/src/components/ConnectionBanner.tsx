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
    textClass: "text-zinc-600",
  },
  offline: {
    label: "Offline",
    dotClass: "bg-rose-500",
    textClass: "text-rose-600",
    bannerClass: "border-rose-200 bg-rose-50 text-rose-800",
    hint: "Changes are saved locally and will sync automatically when reconnected.",
  },
  reconnecting: {
    label: "Reconnecting",
    dotClass: "bg-amber-500 animate-pulse",
    textClass: "text-amber-700",
    bannerClass: "border-amber-200 bg-amber-50 text-amber-900",
    hint: "Restoring real-time WebSocket connection...",
  },
  syncing: {
    label: "Syncing",
    dotClass: "bg-zinc-900 animate-ping",
    textClass: "text-zinc-800",
    bannerClass: "border-zinc-200 bg-zinc-100 text-zinc-800",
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
      className={`flex items-center gap-1.5 px-2 py-1 text-xs font-medium ${cfg.textClass}`}
    >
      <span className={`h-2 w-2 rounded-full ${cfg.dotClass}`} />
      <span>{cfg.label}</span>
      {queuedCount > 0 && (
        <span className="ml-1 rounded bg-zinc-100 px-1.5 py-0.5 text-[11px] font-medium text-zinc-700">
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
      className={`mx-6 mt-3 flex flex-wrap items-center justify-between gap-4 rounded-md border px-3.5 py-2 text-xs ${cfg.bannerClass}`}
    >
      <span>
        <strong className="font-semibold">{cfg.label}</strong> — {cfg.hint}
      </span>
      {queuedCount > 0 && (
        <span className="shrink-0 rounded bg-white/80 px-2 py-0.5 text-[11px] font-medium text-zinc-800">
          {queuedCount} pending {queuedCount === 1 ? "change" : "changes"}
        </span>
      )}
    </div>
  );
}
