import { useEffect, useState } from "react";
import { API_BASE_URL, socket } from "../socket";
import type { ActivityLogEntry } from "../types/board";

interface ActivitySidebarProps {
  boardId: number;
  selectedCardId: number | null;
  onClearCardFilter: () => void;
  isOpen: boolean;
  onClose: () => void;
}

function formatActivityText(entry: ActivityLogEntry): string {
  const title =
    entry.newState?.title ??
    entry.previousState?.title ??
    `Card #${entry.cardId ?? "?"}`;
  switch (entry.actionType) {
    case "created_card":
      return `created "${title}"`;
    case "moved_card":
      return `moved "${title}" to list #${entry.newState?.listId}`;
    case "reordered_card":
      return `reordered "${title}"`;
    case "edited_description":
      return `updated description on "${title}"`;
    case "commented_card":
      return `commented on "${title}"`;
    case "deleted_card":
      return `deleted "${title}"`;
    case "undid_action":
      return `undid last change on "${title}"`;
    default:
      return `updated "${title}"`;
  }
}

export function ActivitySidebar({
  boardId,
  selectedCardId,
  onClearCardFilter,
  isOpen,
  onClose,
}: ActivitySidebarProps) {
  const [logs, setLogs] = useState<ActivityLogEntry[]>([]);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!isOpen) return;

    let active = true;
    setLoading(true);

    const token = localStorage.getItem("auth_token") ?? "";
    const query = selectedCardId ? `?cardId=${selectedCardId}` : "";

    fetch(`${API_BASE_URL}/api/boards/${boardId}/activity${query}`, {
      headers: { Authorization: `Bearer ${token}` },
    })
      .then((res) => (res.ok ? res.json() : Promise.reject(res.statusText)))
      .then((data) => {
        if (active) setLogs(data.activities ?? []);
      })
      .catch((err) => console.error("[ActivitySidebar] Fetch failed:", err))
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [boardId, selectedCardId, isOpen]);

  useEffect(() => {
    const handleActivityLogged = (entry: ActivityLogEntry) => {
      if (entry.boardId !== boardId) return;
      if (selectedCardId !== null && entry.cardId !== selectedCardId) return;
      setLogs((prev) => [entry, ...prev].slice(0, 50));
    };

    socket.on("activity_logged", handleActivityLogged);
    return () => {
      socket.off("activity_logged", handleActivityLogged);
    };
  }, [boardId, selectedCardId]);

  if (!isOpen) return null;

  return (
    <aside className="flex w-80 shrink-0 flex-col border-l border-zinc-200 bg-white p-4 text-zinc-900">
      <div className="mb-3 flex items-center justify-between border-b border-zinc-100 pb-2.5">
        <h2 className="text-sm font-semibold text-zinc-800">
          {selectedCardId ? `Card #${selectedCardId} History` : "Board Activity"}
        </h2>
        <button
          type="button"
          onClick={onClose}
          className="rounded-md px-2 py-1 text-xs text-zinc-400 transition hover:bg-zinc-100 hover:text-zinc-700"
        >
          ✕
        </button>
      </div>

      {selectedCardId !== null && (
        <button
          type="button"
          onClick={onClearCardFilter}
          className="mb-3 self-start text-xs font-medium text-zinc-600 underline underline-offset-4 hover:text-zinc-900"
        >
          ← Show all board activity
        </button>
      )}

      <div className="kanban-scroll flex-1 space-y-2 overflow-y-auto pr-1">
        {loading ? (
          <p className="text-xs text-zinc-400">Loading history...</p>
        ) : logs.length === 0 ? (
          <p className="text-xs text-zinc-400">No activity recorded yet.</p>
        ) : (
          logs.map((entry) => (
            <div
              key={entry.id}
              className="rounded-md border border-zinc-200 bg-zinc-50/60 p-2.5 text-xs"
            >
              <p className="leading-relaxed text-zinc-700">
                <strong className="font-semibold text-zinc-900">
                  {entry.userEmail}
                </strong>{" "}
                {formatActivityText(entry)}
              </p>
              <span className="mt-1 block text-[11px] text-zinc-400">
                {new Date(entry.createdAt).toLocaleString()}
              </span>
            </div>
          ))
        )}
      </div>
    </aside>
  );
}
