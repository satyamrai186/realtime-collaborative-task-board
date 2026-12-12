import { useCallback, useEffect, useState } from "react";
import { API_BASE_URL, socket } from "../socket";
import type { ActivityLogEntry, WorkspaceMemberInfo } from "../types/board";
import { getAvatarColor, getDisplayName, getInitials } from "../utils/avatar";

interface ActivitySidebarProps {
  workspaceId: string;
  boardId: string;
  members: WorkspaceMemberInfo[];
  selectedCardId: string | null;
  onClearCardFilter: () => void;
  isOpen: boolean;
  onClose: () => void;
  onSelectCardId?: (cardId: string) => void;
}

const ACTION_META: Record<string, { icon: string; label: string; color: string }> = {
  created_card: { icon: "➕", label: "Created Task", color: "bg-emerald-100 text-emerald-700" },
  edited_card: { icon: "✏️", label: "Updated Task", color: "bg-sky-100 text-sky-700" },
  edited_description: { icon: "📝", label: "Edited Description", color: "bg-sky-100 text-sky-700" },
  completed_card: { icon: "✅", label: "Completed Task", color: "bg-green-100 text-green-700" },
  reopened_card: { icon: "🔄", label: "Reopened Task", color: "bg-amber-100 text-amber-700" },
  deleted_card: { icon: "🗑️", label: "Deleted Task", color: "bg-rose-100 text-rose-700" },
  assigned_card: { icon: "👤", label: "Assigned Task", color: "bg-indigo-100 text-indigo-700" },
  changed_priority: { icon: "🚩", label: "Changed Priority", color: "bg-orange-100 text-orange-700" },
  commented_card: { icon: "💬", label: "Commented", color: "bg-purple-100 text-purple-700" },
  moved_card: { icon: "🔀", label: "Moved Task", color: "bg-blue-100 text-blue-700" },
  reordered_card: { icon: "↕️", label: "Reordered Task", color: "bg-slate-100 text-slate-700" },
  uploaded_attachment: { icon: "📎", label: "Uploaded File", color: "bg-teal-100 text-teal-700" },
  deleted_attachment: { icon: "🗑️", label: "Deleted File", color: "bg-rose-100 text-rose-700" },
  member_joined: { icon: "👋", label: "Joined Workspace", color: "bg-indigo-100 text-indigo-700" },
  member_left: { icon: "🚪", label: "Left Workspace", color: "bg-rose-100 text-rose-700" },
  undid_action: { icon: "↩️", label: "Undid Action", color: "bg-zinc-100 text-zinc-700" },
};

const ACTIVITY_FILTER_TYPES = [
  { value: "all", label: "All Activity Types" },
  { value: "created_card", label: "Created Task" },
  { value: "edited_card", label: "Updated Task" },
  { value: "completed_card", label: "Completed Task" },
  { value: "reopened_card", label: "Reopened Task" },
  { value: "deleted_card", label: "Deleted Task" },
  { value: "assigned_card", label: "Assigned Member" },
  { value: "changed_priority", label: "Changed Priority" },
  { value: "commented_card", label: "Added Comment" },
  { value: "moved_card", label: "Moved Across Lists" },
  { value: "uploaded_attachment", label: "Uploaded Attachment" },
  { value: "deleted_attachment", label: "Deleted Attachment" },
  { value: "member_joined", label: "Member Joined" },
  { value: "member_left", label: "Member Left" },
];

function formatActivityText(entry: ActivityLogEntry): string {
  if (entry.details) return entry.details;
  const title =
    entry.newState?.title ??
    entry.previousState?.title ??
    (entry.cardId ? `Task #${entry.cardId}` : "workspace");

  switch (entry.actionType) {
    case "created_card":
      return `Created "${title}"`;
    case "moved_card":
      return `Moved "${title}"`;
    case "completed_card":
      return `Completed "${title}"`;
    case "reopened_card":
      return `Reopened "${title}"`;
    case "assigned_card":
      return `Updated assignee on "${title}"`;
    case "changed_priority":
      return `Changed priority on "${title}"`;
    case "uploaded_attachment":
      return `Uploaded an attachment to "${title}"`;
    case "member_joined":
      return "Joined the workspace";
    case "member_left":
      return "Left the workspace";
    case "reordered_card":
      return `Reordered "${title}"`;
    case "edited_description":
      return `Updated description on "${title}"`;
    case "commented_card":
      return `Commented on "${title}"`;
    case "deleted_card":
      return `Deleted "${title}"`;
    case "undid_action":
      return `Undid last change on "${title}"`;
    default:
      return `Updated "${title}"`;
  }
}

export function ActivitySidebar({
  workspaceId,
  boardId,
  members,
  selectedCardId,
  onClearCardFilter,
  isOpen,
  onClose,
  onSelectCardId,
}: ActivitySidebarProps) {
  const [logs, setLogs] = useState<ActivityLogEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [page, setPage] = useState(1);
  const [hasMore, setHasMore] = useState(false);
  const [total, setTotal] = useState(0);

  const [filterUserId, setFilterUserId] = useState<string>("all");
  const [filterType, setFilterType] = useState<string>("all");
  const [filterDate, setFilterDate] = useState<string>("");
  const [searchText, setSearchText] = useState<string>("");

  const fetchActivities = useCallback(
    async (pageNum: number, append: boolean) => {
      if (append) setLoadingMore(true);
      else setLoading(true);

      const token = localStorage.getItem("auth_token") ?? "";
      const params = new URLSearchParams();
      params.set("limit", "20");
      params.set("page", String(pageNum));
      if (selectedCardId) params.set("cardId", selectedCardId);
      if (filterUserId !== "all") params.set("userId", filterUserId);
      if (filterType !== "all") params.set("actionType", filterType);
      if (filterDate) params.set("date", filterDate);
      if (searchText.trim()) params.set("q", searchText.trim());

      const baseUrl = selectedCardId
        ? `${API_BASE_URL}/api/boards/${boardId}/activity`
        : `${API_BASE_URL}/api/workspaces/${workspaceId}/activity`;

      try {
        const res = await fetch(`${baseUrl}?${params.toString()}`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (!res.ok) return;
        const data = await res.json();
        const incoming: ActivityLogEntry[] = data.activities ?? [];
        setLogs((prev) => (append ? [...prev, ...incoming] : incoming));
        setHasMore(Boolean(data.hasMore));
        setTotal(Number(data.total ?? incoming.length));
        setPage(pageNum);
      } catch (err) {
        console.error("[ActivitySidebar] Fetch failed:", err);
      } finally {
        setLoading(false);
        setLoadingMore(false);
      }
    },
    [workspaceId, boardId, selectedCardId, filterUserId, filterType, filterDate, searchText]
  );

  useEffect(() => {
    if (!isOpen) return;
    void fetchActivities(1, false);
  }, [isOpen, fetchActivities]);

  useEffect(() => {
    const handleActivityLogged = (entry: ActivityLogEntry) => {
      if (entry.workspaceId && entry.workspaceId !== workspaceId) return;
      if (selectedCardId !== null && entry.cardId !== selectedCardId) return;
      if (filterUserId !== "all" && entry.userId !== filterUserId) return;
      if (filterType !== "all" && entry.actionType !== filterType) return;
      if (filterDate && !entry.createdAt.startsWith(filterDate)) return;
      if (searchText.trim()) {
        const q = searchText.trim().toLowerCase();
        const hay = `${entry.details ?? ""} ${entry.userEmail} ${entry.newState?.title ?? ""}`.toLowerCase();
        if (!hay.includes(q)) return;
      }

      setLogs((prev) => {
        if (prev.some((item) => item.id === entry.id)) return prev;
        return [entry, ...prev];
      });
      setTotal((t) => t + 1);
    };

    socket.on("activity_logged", handleActivityLogged);
    return () => {
      socket.off("activity_logged", handleActivityLogged);
    };
  }, [
    workspaceId,
    selectedCardId,
    filterUserId,
    filterType,
    filterDate,
    searchText,
  ]);

  if (!isOpen) return null;

  const hasFilters =
    filterUserId !== "all" ||
    filterType !== "all" ||
    filterDate !== "" ||
    searchText.trim() !== "";

  return (
    <aside className="fixed inset-y-0 right-0 z-40 flex w-full shrink-0 flex-col border-l border-zinc-200 bg-white p-4 text-zinc-900 shadow-2xl sm:w-96 lg:static lg:shadow-none">
      <div className="mb-3 flex items-center justify-between border-b border-zinc-100 pb-2.5">
        <div>
          <h2 className="text-sm font-bold text-zinc-800">
            {selectedCardId ? "Card Activity History" : "Live Activity Feed"}
          </h2>
          <p className="text-[11px] text-zinc-400">
            {total} {total === 1 ? "event" : "events"} recorded
          </p>
        </div>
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
          className="mb-2.5 self-start text-xs font-medium text-indigo-600 underline underline-offset-4 hover:text-indigo-800"
        >
          ← Show all workspace activity
        </button>
      )}

      {/* Search & Filters */}
      <div className="mb-3 space-y-2 rounded-xl border border-zinc-200 bg-zinc-50/70 p-2.5">
        <input
          type="search"
          value={searchText}
          onChange={(e) => setSearchText(e.target.value)}
          placeholder="Search tasks, details, users..."
          className="w-full rounded-lg border border-zinc-200 bg-white px-2.5 py-1.5 text-xs text-zinc-800 placeholder-zinc-400 focus:border-indigo-500 focus:outline-none"
        />

        <div className="grid grid-cols-2 gap-1.5">
          <select
            aria-label="Filter by member"
            value={filterUserId}
            onChange={(e) => setFilterUserId(e.target.value)}
            className="rounded-lg border border-zinc-200 bg-white px-2 py-1 text-[11px] text-zinc-700 focus:border-indigo-500 focus:outline-none"
          >
            <option value="all">All Members</option>
            {members.map((m) => (
              <option key={m.userId} value={m.userId}>
                {getDisplayName(m.name, m.email)}
              </option>
            ))}
          </select>

          <select
            aria-label="Filter by activity type"
            value={filterType}
            onChange={(e) => setFilterType(e.target.value)}
            className="rounded-lg border border-zinc-200 bg-white px-2 py-1 text-[11px] text-zinc-700 focus:border-indigo-500 focus:outline-none"
          >
            {ACTIVITY_FILTER_TYPES.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </div>

        <div className="flex items-center gap-1.5">
          <input
            type="date"
            aria-label="Filter by date"
            value={filterDate}
            onChange={(e) => setFilterDate(e.target.value)}
            className="flex-1 rounded-lg border border-zinc-200 bg-white px-2 py-1 text-[11px] text-zinc-700 focus:border-indigo-500 focus:outline-none"
          />
          {hasFilters && (
            <button
              type="button"
              onClick={() => {
                setFilterUserId("all");
                setFilterType("all");
                setFilterDate("");
                setSearchText("");
              }}
              className="rounded-lg border border-zinc-200 bg-white px-2 py-1 text-[11px] font-medium text-zinc-600 hover:bg-zinc-100"
            >
              Reset
            </button>
          )}
        </div>
      </div>

      {/* Activity Timeline */}
      <div className="kanban-scroll flex-1 space-y-2 overflow-y-auto pr-1">
        {loading ? (
          <p className="py-6 text-center text-xs text-zinc-400">
            Loading activity feed...
          </p>
        ) : logs.length === 0 ? (
          <p className="py-6 text-center text-xs text-zinc-400">
            No matching activity found.
          </p>
        ) : (
          <>
            {logs.map((entry) => {
              const meta = ACTION_META[entry.actionType] ?? {
                icon: "📌",
                label: entry.actionType,
                color: "bg-slate-100 text-slate-700",
              };
              const taskTitle =
                entry.newState?.title ?? entry.previousState?.title ?? null;

              return (
                <div
                  key={entry.id}
                  className="rounded-lg border border-zinc-200/90 bg-zinc-50/50 p-2.5 text-xs transition hover:border-zinc-300"
                >
                  <div className="mb-1.5 flex items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-2">
                      <span
                        style={{
                          backgroundColor: getAvatarColor(
                            entry.userAvatarColor,
                            entry.userEmail
                          ),
                        }}
                        className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[10px] font-bold text-white"
                      >
                        {getInitials(entry.userName, entry.userEmail)}
                      </span>
                      <span className="truncate font-semibold text-zinc-900">
                        {getDisplayName(entry.userName, entry.userEmail)}
                      </span>
                    </div>

                    <span
                      className={`inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold ${meta.color}`}
                    >
                      <span>{meta.icon}</span>
                      <span>{meta.label}</span>
                    </span>
                  </div>

                  <p className="leading-relaxed text-zinc-700">
                    {formatActivityText(entry)}
                  </p>

                  {taskTitle && entry.cardId && onSelectCardId && (
                    <button
                      type="button"
                      onClick={() => onSelectCardId(entry.cardId!)}
                      className="mt-1 inline-block rounded bg-white px-1.5 py-0.5 text-[10px] font-medium text-indigo-600 ring-1 ring-zinc-200 hover:bg-indigo-50"
                    >
                      Task: {taskTitle}
                    </button>
                  )}

                  <span className="mt-1.5 block text-[10px] text-zinc-400">
                    {new Date(entry.createdAt).toLocaleString()}
                  </span>
                </div>
              );
            })}

            {hasMore && (
              <button
                type="button"
                disabled={loadingMore}
                onClick={() => void fetchActivities(page + 1, true)}
                className="w-full rounded-lg border border-zinc-200 bg-white py-2 text-xs font-semibold text-zinc-600 transition hover:bg-zinc-50 disabled:opacity-50"
              >
                {loadingMore ? "Loading..." : "Load Older Activity"}
              </button>
            )}
          </>
        )}
      </div>
    </aside>
  );
}
