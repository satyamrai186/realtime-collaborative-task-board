import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import { API_BASE_URL, socket } from "../socket";
import type {
  Board,
  CalendarTask,
  CalendarTaskStatus,
  Card,
  TaskPriority,
} from "../types/board";
import { getDisplayName } from "../utils/avatar";
import { updateCardDueDate } from "../utils/productivityApi";

interface CalendarViewProps {
  board: Board;
  currentUserId: string;
  isReadOnly: boolean;
  onSelectCard: (cardId: string) => void;
  onCardUpdated: (card: Card) => void;
  onShowToast: (msg: string) => void;
}

type CalendarMode = "month" | "week" | "day";

function toLocalDateKey(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function deriveStatus(card: Card, listTitle: string): CalendarTaskStatus {
  if (card.isCompleted || /\b(done|completed?|finished|closed)\b/i.test(listTitle)) {
    return "completed";
  }
  if (/\b(in\s*progress|doing|active|working|review)\b/i.test(listTitle)) {
    return "in_progress";
  }
  return "pending";
}

function getStatusPillStyle(status: CalendarTaskStatus, isOverdue: boolean) {
  if (status === "completed") {
    return {
      dot: "bg-emerald-500",
      cardClass:
        "border-emerald-200 bg-emerald-50/80 text-emerald-900 hover:bg-emerald-100/80",
      badgeText: "✓ Done",
      badgeClass: "bg-emerald-600 text-white",
    };
  }
  if (isOverdue) {
    return {
      dot: "bg-rose-600",
      cardClass:
        "border-rose-300 bg-rose-50 text-rose-950 hover:bg-rose-100/80",
      badgeText: "Overdue",
      badgeClass: "bg-rose-600 text-white",
    };
  }
  if (status === "in_progress") {
    return {
      dot: "bg-amber-500",
      cardClass:
        "border-amber-200 bg-amber-50/90 text-amber-950 hover:bg-amber-100/80",
      badgeText: "In Progress",
      badgeClass: "bg-amber-500/20 text-amber-800",
    };
  }
  return {
    dot: "bg-indigo-500",
    cardClass:
      "border-slate-200 bg-white text-slate-800 hover:border-indigo-300 hover:bg-indigo-50/50",
    badgeText: "Pending",
    badgeClass: "bg-indigo-500/15 text-indigo-700",
  };
}

export function CalendarView({
  board,
  currentUserId,
  isReadOnly,
  onSelectCard,
  onCardUpdated,
  onShowToast,
}: CalendarViewProps) {
  const [mode, setMode] = useState<CalendarMode>("month");
  const [cursorDate, setCursorDate] = useState<Date>(() => new Date());
  const [assigneeScope, setAssigneeScope] = useState<"all" | "me">("all");
  const [statusFilter, setStatusFilter] = useState<
    "all" | "pending" | "in_progress" | "completed"
  >("all");
  const [priorityFilter, setPriorityFilter] = useState<
    "all" | "High" | "Medium" | "Low" | "none"
  >("all");

  const [dbTasks, setDbTasks] = useState<CalendarTask[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [draggedCardId, setDraggedCardId] = useState<string | null>(null);
  const [dropDateKey, setDropDateKey] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  // Create-task-on-date modal state
  const [createDateKey, setCreateDateKey] = useState<string | null>(null);
  const [newTitle, setNewTitle] = useState("");
  const [newListId, setNewListId] = useState(board.lists[0]?.id ?? "");
  const [newPriority, setNewPriority] = useState<string>("Medium");
  const [newAssigneeId, setNewAssigneeId] = useState<string>("");
  const [newDueTime, setNewDueTime] = useState("17:00");
  const [creating, setCreating] = useState(false);

  const loadCalendarFromDB = useCallback(async () => {
    const token = localStorage.getItem("auth_token") ?? "";
    const qs = new URLSearchParams({
      assignee: assigneeScope,
      status: statusFilter,
      priority: priorityFilter,
    });
    try {
      const resp = await fetch(
        `${API_BASE_URL}/api/boards/${board.id}/calendar?${qs.toString()}`,
        { headers: { Authorization: `Bearer ${token}` } }
      );
      if (resp.ok) {
        const data = await resp.json();
        setDbTasks(data.tasks ?? []);
      }
    } catch {
      // Fallback gracefully to live board cards if offline
    } finally {
      setLoading(false);
    }
  }, [assigneeScope, board.id, priorityFilter, statusFilter]);

  useEffect(() => {
    setLoading(true);
    void loadCalendarFromDB();
  }, [loadCalendarFromDB, board]);

  useEffect(() => {
    const handleSync = () => void loadCalendarFromDB();
    socket.on("board_sync", handleSync);
    socket.on("card_deleted", handleSync);
    return () => {
      socket.off("board_sync", handleSync);
      socket.off("card_deleted", handleSync);
    };
  }, [loadCalendarFromDB]);

  useEffect(() => {
    if (!newListId && board.lists[0]?.id) {
      setNewListId(board.lists[0].id);
    }
  }, [board.lists, newListId]);

  const tasks: CalendarTask[] = useMemo(() => {
    if (dbTasks) return dbTasks;
    const nowMs = Date.now();
    const out: CalendarTask[] = [];
    for (const lst of board.lists) {
      for (const c of lst.cards) {
        const st = deriveStatus(c, lst.title);
        const overdue =
          Boolean(c.dueDate) &&
          st !== "completed" &&
          new Date(c.dueDate as string).getTime() < nowMs;
        if (assigneeScope === "me" && c.assigneeId !== currentUserId) continue;
        if (statusFilter === "completed" && st !== "completed") continue;
        if (statusFilter === "pending" && st === "completed") continue;
        if (statusFilter === "in_progress" && st !== "in_progress") continue;
        if (priorityFilter === "none" && c.priority) continue;
        if (
          priorityFilter !== "all" &&
          priorityFilter !== "none" &&
          c.priority !== priorityFilter
        ) {
          continue;
        }
        out.push({
          ...c,
          listTitle: lst.title,
          calendarStatus: st,
          isOverdue: overdue,
        });
      }
    }
    return out;
  }, [assigneeScope, board.lists, currentUserId, dbTasks, priorityFilter, statusFilter]);

  const tasksByDateKey = useMemo(() => {
    const map = new Map<string, CalendarTask[]>();
    for (const t of tasks) {
      if (!t.dueDate) continue;
      const key = toLocalDateKey(new Date(t.dueDate));
      if (!map.has(key)) map.set(key, []);
      map.get(key)!.push(t);
    }
    return map;
  }, [tasks]);

  const unscheduledTasks = useMemo(
    () => tasks.filter((t) => !t.dueDate),
    [tasks]
  );

  const overdueTasks = useMemo(
    () => tasks.filter((t) => t.isOverdue),
    [tasks]
  );

  const todayKey = toLocalDateKey(new Date());

  const navigate = (direction: -1 | 0 | 1) => {
    if (direction === 0) {
      setCursorDate(new Date());
      return;
    }
    const next = new Date(cursorDate);
    if (mode === "month") {
      next.setMonth(next.getMonth() + direction, 1);
    } else if (mode === "week") {
      next.setDate(next.getDate() + direction * 7);
    } else {
      next.setDate(next.getDate() + direction);
    }
    setCursorDate(next);
  };

  const monthDays = useMemo(() => {
    const year = cursorDate.getFullYear();
    const month = cursorDate.getMonth();
    const firstOfMonth = new Date(year, month, 1);
    const startOffset = firstOfMonth.getDay(); // 0=Sun
    const gridStart = new Date(year, month, 1 - startOffset);
    const cells: Date[] = [];
    for (let i = 0; i < 42; i += 1) {
      const d = new Date(gridStart);
      d.setDate(gridStart.getDate() + i);
      cells.push(d);
    }
    return cells;
  }, [cursorDate]);

  const weekDays = useMemo(() => {
    const d = new Date(cursorDate);
    const dayOfWeek = d.getDay();
    const start = new Date(d);
    start.setDate(d.getDate() - dayOfWeek);
    return Array.from({ length: 7 }, (_, i) => {
      const item = new Date(start);
      item.setDate(start.getDate() + i);
      return item;
    });
  }, [cursorDate]);

  const headerTitle = useMemo(() => {
    if (mode === "month") {
      return cursorDate.toLocaleDateString(undefined, {
        month: "long",
        year: "numeric",
      });
    }
    if (mode === "week") {
      const first = weekDays[0];
      const last = weekDays[6];
      return `${first.toLocaleDateString(undefined, {
        month: "short",
        day: "numeric",
      })} – ${last.toLocaleDateString(undefined, {
        month: "short",
        day: "numeric",
        year: "numeric",
      })}`;
    }
    return cursorDate.toLocaleDateString(undefined, {
      weekday: "long",
      month: "long",
      day: "numeric",
      year: "numeric",
    });
  }, [cursorDate, mode, weekDays]);

  const moveTaskToDateKey = async (card: Card, targetDateKey: string) => {
    if (isReadOnly) return;
    setActionError(null);
    const [y, m, d] = targetDateKey.split("-").map(Number);
    const existing = card.dueDate ? new Date(card.dueDate) : null;
    const hours = existing && !Number.isNaN(existing.getTime()) ? existing.getHours() : 17;
    const minutes = existing && !Number.isNaN(existing.getTime()) ? existing.getMinutes() : 0;
    const targetLocal = new Date(y, m - 1, d, hours, minutes, 0, 0);

    try {
      const res = await updateCardDueDate(card.id, targetLocal.toISOString());
      onCardUpdated(res.card);
      onShowToast(
        `Updated deadline for "${card.title}" to ${targetLocal.toLocaleDateString()}.`
      );
      await loadCalendarFromDB();
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : "Failed to update task deadline."
      );
    }
  };

  const handleCreateTask = async (e: FormEvent) => {
    e.preventDefault();
    if (!createDateKey || !newTitle.trim() || !newListId || creating || isReadOnly) {
      return;
    }
    setCreating(true);
    setActionError(null);
    const [y, m, d] = createDateKey.split("-").map(Number);
    const [hh, mm] = (newDueTime || "17:00").split(":").map(Number);
    const dueIso = new Date(y, m - 1, d, hh || 17, mm || 0, 0, 0).toISOString();
    const token = localStorage.getItem("auth_token") ?? "";

    try {
      const resp = await fetch(`${API_BASE_URL}/api/lists/${newListId}/cards`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          title: newTitle.trim(),
          dueDate: dueIso,
          priority: newPriority || null,
          assigneeId: newAssigneeId || null,
        }),
      });
      const data = await resp.json();
      if (!resp.ok) {
        setActionError(data.error ?? "Failed to create task.");
        return;
      }
      if (data.card) {
        onCardUpdated(data.card);
      }
      setCreateDateKey(null);
      setNewTitle("");
      onShowToast(`Created "${data.card?.title || "Task"}" for ${createDateKey}.`);
      await loadCalendarFromDB();
    } catch {
      setActionError("Network error while creating task.");
    } finally {
      setCreating(false);
    }
  };

  const renderTaskChip = (task: CalendarTask, compact = true) => {
    const style = getStatusPillStyle(task.calendarStatus, task.isOverdue);
    return (
      <div
        key={task.id}
        draggable={!isReadOnly}
        onDragStart={(e) => {
          setDraggedCardId(task.id);
          e.dataTransfer.setData("text/plain", task.id);
        }}
        onDragEnd={() => {
          setDraggedCardId(null);
          setDropDateKey(null);
        }}
        onClick={(e) => {
          e.stopPropagation();
          onSelectCard(task.id);
        }}
        role="button"
        tabIndex={0}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            onSelectCard(task.id);
          }
        }}
        className={`group cursor-pointer rounded-md border px-2 py-1 text-left transition ${style.cardClass}`}
        title={`${task.title} (${task.listTitle})`}
      >
        <div className="flex items-center gap-1.5">
          <span className={`h-2 w-2 shrink-0 rounded-full ${style.dot}`} />
          <span
            className={`min-w-0 flex-1 truncate text-[11px] font-semibold ${
              task.calendarStatus === "completed" ? "line-through opacity-75" : ""
            }`}
          >
            {task.title}
          </span>
        </div>

        <div className="mt-0.5 flex flex-wrap items-center gap-1 text-[10px]">
          <span className={`rounded px-1 py-0.5 font-semibold ${style.badgeClass}`}>
            {style.badgeText}
          </span>
          {task.priority && (
            <span
              className={`rounded px-1 py-0.5 font-medium ${
                task.priority === "High"
                  ? "bg-rose-100 text-rose-700"
                  : task.priority === "Low"
                    ? "bg-emerald-100 text-emerald-700"
                    : "bg-amber-100 text-amber-800"
              }`}
            >
              {task.priority}
            </span>
          )}
          {!compact && task.dueDate && (
            <span className="text-slate-500">
              {new Date(task.dueDate).toLocaleTimeString([], {
                hour: "2-digit",
                minute: "2-digit",
              })}
            </span>
          )}
          {!compact && task.assigneeEmail && (
            <span className="truncate text-slate-500">
              · {getDisplayName(task.assigneeName, task.assigneeEmail)}
            </span>
          )}
        </div>
      </div>
    );
  };

  const dayKeyCursor = toLocalDateKey(cursorDate);

  return (
    <div className="mx-auto flex w-full max-w-7xl flex-1 flex-col gap-4 p-4 sm:p-5">
      <div className="rounded-2xl border border-white/20 bg-white/95 p-4 text-slate-900 shadow-lg backdrop-blur-sm">
        {/* Top Toolbar */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 pb-3.5">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-base font-bold text-slate-900 sm:text-lg">
              {headerTitle}
            </h2>
            <div className="flex items-center rounded-lg border border-slate-200 bg-slate-50 p-0.5 text-xs">
              <button
                type="button"
                onClick={() => navigate(-1)}
                className="rounded-md px-2.5 py-1 font-medium text-slate-600 hover:bg-white hover:text-slate-900"
              >
                ← Prev
              </button>
              <button
                type="button"
                onClick={() => navigate(0)}
                className="rounded-md px-2.5 py-1 font-semibold text-indigo-600 hover:bg-white"
              >
                Today
              </button>
              <button
                type="button"
                onClick={() => navigate(1)}
                className="rounded-md px-2.5 py-1 font-medium text-slate-600 hover:bg-white hover:text-slate-900"
              >
                Next →
              </button>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {overdueTasks.length > 0 && (
              <span className="rounded-full bg-rose-100 px-2.5 py-1 text-xs font-semibold text-rose-700">
                {overdueTasks.length} Overdue
              </span>
            )}
            <div className="flex items-center rounded-lg border border-slate-200 bg-slate-100 p-0.5 text-xs font-medium">
              {(["month", "week", "day"] as const).map((m) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => setMode(m)}
                  className={`rounded-md px-3 py-1 capitalize transition ${
                    mode === m
                      ? "bg-white font-semibold text-indigo-700 shadow-xs"
                      : "text-slate-600 hover:text-slate-900"
                  }`}
                >
                  {m}
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Filters */}
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2.5 text-xs">
          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="Task ownership filter"
              value={assigneeScope}
              onChange={(e) => setAssigneeScope(e.target.value as "all" | "me")}
              className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 font-medium text-slate-700"
            >
              <option value="all">All team tasks</option>
              <option value="me">Assigned to me</option>
            </select>

            <select
              aria-label="Calendar status filter"
              value={statusFilter}
              onChange={(e) =>
                setStatusFilter(
                  e.target.value as "all" | "pending" | "in_progress" | "completed"
                )
              }
              className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 font-medium text-slate-700"
            >
              <option value="all">All statuses</option>
              <option value="pending">Pending &amp; Active</option>
              <option value="in_progress">In Progress only</option>
              <option value="completed">Completed tasks</option>
            </select>

            <select
              aria-label="Calendar priority filter"
              value={priorityFilter}
              onChange={(e) =>
                setPriorityFilter(
                  e.target.value as "all" | "High" | "Medium" | "Low" | "none"
                )
              }
              className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 font-medium text-slate-700"
            >
              <option value="all">All priorities</option>
              <option value="High">High priority</option>
              <option value="Medium">Medium priority</option>
              <option value="Low">Low priority</option>
              <option value="none">No priority</option>
            </select>
          </div>

          <div className="flex flex-wrap items-center gap-3 text-[11px] text-slate-500">
            <span className="inline-flex items-center gap-1">
              <span className="h-2 w-2 rounded-full bg-indigo-500" /> Pending
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="h-2 w-2 rounded-full bg-amber-500" /> In Progress
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="h-2 w-2 rounded-full bg-emerald-500" /> Completed
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="h-2 w-2 rounded-full bg-rose-600" /> Overdue
            </span>
            {!isReadOnly && (
              <span className="hidden text-slate-400 sm:inline">
                · Click a date to add or drag a task card to reschedule
              </span>
            )}
          </div>
        </div>

        {actionError && (
          <div className="mt-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
            {actionError}
          </div>
        )}

        {/* Calendar Grid Body */}
        {loading && !dbTasks ? (
          <div className="flex items-center justify-center py-16 text-xs text-slate-500">
            Loading calendar from database...
          </div>
        ) : mode === "month" ? (
          <div className="mt-4 overflow-x-auto">
            <div className="min-w-[700px]">
              <div className="grid grid-cols-7 gap-1.5 pb-1.5 text-center text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                {["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map((d) => (
                  <div key={d}>{d}</div>
                ))}
              </div>
              <div className="grid grid-cols-7 gap-1.5">
                {monthDays.map((dateObj) => {
                  const key = toLocalDateKey(dateObj);
                  const isCurrentMonth =
                    dateObj.getMonth() === cursorDate.getMonth();
                  const isToday = key === todayKey;
                  const cellTasks = tasksByDateKey.get(key) ?? [];
                  const isDropTarget = dropDateKey === key;

                  return (
                    <div
                      key={key}
                      onDragOver={(e) => {
                        if (isReadOnly || !draggedCardId) return;
                        e.preventDefault();
                        setDropDateKey(key);
                      }}
                      onDragLeave={() => {
                        if (dropDateKey === key) setDropDateKey(null);
                      }}
                      onDrop={(e) => {
                        if (isReadOnly) return;
                        e.preventDefault();
                        const cid =
                          e.dataTransfer.getData("text/plain") || draggedCardId;
                        setDropDateKey(null);
                        setDraggedCardId(null);
                        const card = tasks.find((t) => t.id === cid);
                        if (card) void moveTaskToDateKey(card, key);
                      }}
                      onClick={() => {
                        if (!isReadOnly) setCreateDateKey(key);
                      }}
                      className={`min-h-[110px] rounded-xl border p-1.5 transition ${
                        isDropTarget
                          ? "border-indigo-500 bg-indigo-50 ring-2 ring-indigo-300"
                          : isToday
                            ? "border-indigo-400 bg-indigo-50/40"
                            : isCurrentMonth
                              ? "border-slate-200 bg-slate-50/70 hover:border-slate-300"
                              : "border-slate-100 bg-slate-50/30 opacity-65"
                      }`}
                    >
                      <div className="mb-1 flex items-center justify-between px-0.5">
                        <span
                          className={`inline-flex h-5 min-w-5 items-center justify-center rounded-full px-1 text-[11px] font-semibold ${
                            isToday
                              ? "bg-indigo-600 text-white"
                              : "text-slate-700"
                          }`}
                        >
                          {dateObj.getDate()}
                        </span>
                        {!isReadOnly && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setCreateDateKey(key);
                            }}
                            title={`Add task due ${key}`}
                            className="rounded px-1 text-[11px] font-semibold text-slate-400 hover:bg-slate-200 hover:text-indigo-700"
                          >
                            +
                          </button>
                        )}
                      </div>

                      <div className="space-y-1">
                        {cellTasks.slice(0, 3).map((t) => renderTaskChip(t, true))}
                        {cellTasks.length > 3 && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setCursorDate(dateObj);
                              setMode("day");
                            }}
                            className="w-full rounded bg-slate-200/80 px-1.5 py-0.5 text-[10px] font-semibold text-slate-700 hover:bg-slate-300"
                          >
                            +{cellTasks.length - 3} more
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        ) : mode === "week" ? (
          <div className="mt-4 grid grid-cols-1 gap-2.5 md:grid-cols-7">
            {weekDays.map((dateObj) => {
              const key = toLocalDateKey(dateObj);
              const isToday = key === todayKey;
              const cellTasks = tasksByDateKey.get(key) ?? [];
              const isDropTarget = dropDateKey === key;

              return (
                <div
                  key={key}
                  onDragOver={(e) => {
                    if (isReadOnly || !draggedCardId) return;
                    e.preventDefault();
                    setDropDateKey(key);
                  }}
                  onDrop={(e) => {
                    if (isReadOnly) return;
                    e.preventDefault();
                    const cid =
                      e.dataTransfer.getData("text/plain") || draggedCardId;
                    setDropDateKey(null);
                    setDraggedCardId(null);
                    const card = tasks.find((t) => t.id === cid);
                    if (card) void moveTaskToDateKey(card, key);
                  }}
                  className={`flex min-h-[220px] flex-col rounded-xl border p-2.5 ${
                    isDropTarget
                      ? "border-indigo-500 bg-indigo-50"
                      : isToday
                        ? "border-indigo-400 bg-indigo-50/40"
                        : "border-slate-200 bg-slate-50/60"
                  }`}
                >
                  <div className="mb-2 flex items-center justify-between border-b border-slate-200 pb-1.5">
                    <div>
                      <p className="text-[10px] font-semibold uppercase text-slate-500">
                        {dateObj.toLocaleDateString(undefined, { weekday: "short" })}
                      </p>
                      <p
                        className={`text-sm font-bold ${
                          isToday ? "text-indigo-700" : "text-slate-800"
                        }`}
                      >
                        {dateObj.getDate()}
                      </p>
                    </div>
                    {!isReadOnly && (
                      <button
                        type="button"
                        onClick={() => setCreateDateKey(key)}
                        className="rounded-md border border-slate-200 bg-white px-2 py-0.5 text-[11px] font-semibold text-indigo-600 hover:bg-indigo-50"
                      >
                        + Add
                      </button>
                    )}
                  </div>

                  <div className="space-y-1.5">
                    {cellTasks.length === 0 ? (
                      <p className="py-4 text-center text-[11px] text-slate-400">
                        No tasks due
                      </p>
                    ) : (
                      cellTasks.map((t) => renderTaskChip(t, false))
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          /* DAY VIEW */
          <div className="mt-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-slate-50 p-3">
              <div>
                <h3 className="text-sm font-semibold text-slate-900">
                  Tasks Due on{" "}
                  {cursorDate.toLocaleDateString(undefined, {
                    weekday: "short",
                    month: "short",
                    day: "numeric",
                  })}
                </h3>
                <p className="text-xs text-slate-500">
                  {(tasksByDateKey.get(dayKeyCursor) ?? []).length} scheduled task(s)
                </p>
              </div>
              {!isReadOnly && (
                <button
                  type="button"
                  onClick={() => setCreateDateKey(dayKeyCursor)}
                  className="rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-500"
                >
                  + Add Task for This Day
                </button>
              )}
            </div>

            {(tasksByDateKey.get(dayKeyCursor) ?? []).length === 0 ? (
              <div className="rounded-xl border border-dashed border-slate-300 py-10 text-center text-xs text-slate-500">
                No tasks scheduled for this date.
              </div>
            ) : (
              <div className="space-y-2">
                {(tasksByDateKey.get(dayKeyCursor) ?? []).map((task) => (
                  <div
                    key={task.id}
                    className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white p-3"
                  >
                    <div className="min-w-0 flex-1">
                      {renderTaskChip(task, false)}
                    </div>
                    {!isReadOnly && (
                      <div className="flex items-center gap-2 text-xs">
                        <label className="text-[11px] text-slate-500">
                          Move to date:
                        </label>
                        <input
                          type="date"
                          value={dayKeyCursor}
                          onChange={(e) => {
                            if (e.target.value) {
                              void moveTaskToDateKey(task, e.target.value);
                            }
                          }}
                          className="rounded-lg border border-slate-300 px-2 py-1 text-xs text-slate-700"
                        />
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* Unscheduled Tasks quick drawer for scheduling via calendar */}
        {unscheduledTasks.length > 0 && (
          <div className="mt-4 rounded-xl border border-slate-200 bg-slate-50 p-3">
            <h4 className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">
              Unscheduled Tasks ({unscheduledTasks.length}) —{" "}
              {!isReadOnly
                ? "drag onto calendar or pick a date to schedule"
                : "tasks without a due date"}
            </h4>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
              {unscheduledTasks.map((task) => (
                <div
                  key={task.id}
                  draggable={!isReadOnly}
                  onDragStart={(e) => {
                    setDraggedCardId(task.id);
                    e.dataTransfer.setData("text/plain", task.id);
                  }}
                  className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 bg-white p-2 text-xs"
                >
                  <button
                    type="button"
                    onClick={() => onSelectCard(task.id)}
                    className="min-w-0 flex-1 truncate text-left font-medium text-slate-800 hover:text-indigo-700"
                  >
                    {task.title}
                  </button>
                  {!isReadOnly && (
                    <input
                      type="date"
                      aria-label={`Set due date for ${task.title}`}
                      onChange={(e) => {
                        if (e.target.value) {
                          void moveTaskToDateKey(task, e.target.value);
                        }
                      }}
                      className="rounded border border-slate-200 px-1.5 py-0.5 text-[11px] text-slate-600"
                    />
                  )}
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Create Task on Date Modal */}
      {createDateKey && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-xs"
          onClick={() => !creating && setCreateDateKey(null)}
        >
          <form
            onSubmit={(e) => void handleCreateTask(e)}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-5 text-slate-900 shadow-2xl"
          >
            <h3 className="text-base font-bold text-slate-900">
              Create Task for {createDateKey}
            </h3>
            <p className="mt-0.5 text-xs text-slate-500">
              Adds the task to your board and displays it on the calendar.
            </p>

            <div className="mt-4 space-y-3 text-xs">
              <div>
                <label className="mb-1 block font-semibold text-slate-700">
                  Task Title
                </label>
                <input
                  type="text"
                  required
                  autoFocus
                  value={newTitle}
                  onChange={(e) => setNewTitle(e.target.value)}
                  placeholder="Enter task title..."
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block font-semibold text-slate-700">
                    List
                  </label>
                  <select
                    value={newListId}
                    onChange={(e) => setNewListId(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 px-2.5 py-2 text-xs text-slate-800"
                  >
                    {board.lists.map((lst) => (
                      <option key={lst.id} value={lst.id}>
                        {lst.title}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="mb-1 block font-semibold text-slate-700">
                    Due Time
                  </label>
                  <input
                    type="time"
                    value={newDueTime}
                    onChange={(e) => setNewDueTime(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 px-2.5 py-2 text-xs text-slate-800"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block font-semibold text-slate-700">
                    Priority
                  </label>
                  <select
                    value={newPriority}
                    onChange={(e) => setNewPriority(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 px-2.5 py-2 text-xs text-slate-800"
                  >
                    <option value="">None</option>
                    {(["High", "Medium", "Low"] as TaskPriority[]).map((p) => (
                      <option key={p} value={p}>
                        {p}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="mb-1 block font-semibold text-slate-700">
                    Assignee
                  </label>
                  <select
                    value={newAssigneeId}
                    onChange={(e) => setNewAssigneeId(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 px-2.5 py-2 text-xs text-slate-800"
                  >
                    <option value="">Unassigned</option>
                    {board.members.map((m) => (
                      <option key={m.userId} value={m.userId}>
                        {getDisplayName(m.name, m.email)}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            </div>

            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setCreateDateKey(null)}
                className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-100"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={creating || !newTitle.trim()}
                className="rounded-lg bg-indigo-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-indigo-500 disabled:opacity-50"
              >
                {creating ? "Creating..." : "Create Task"}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
