import { useEffect, useState, type FormEvent } from "react";
import { API_BASE_URL } from "../socket";
import type {
  BoardFilters,
  Card,
  List,
  TaskPriority,
  WorkspaceMemberInfo,
  WorkspaceRole,
  WorkspaceSummary,
} from "../types/board";
import { getDisplayName } from "../utils/avatar";

// 1. Quick Add Task Modal (Top Navigation "+ Add Task" button)
interface QuickAddTaskModalProps {
  lists: List[];
  members: WorkspaceMemberInfo[];
  onClose: () => void;
  onTaskCreated: (card: Card) => void;
  onShowToast: (msg: string) => void;
}

export function QuickAddTaskModal({
  lists,
  members,
  onClose,
  onTaskCreated,
  onShowToast,
}: QuickAddTaskModalProps) {
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [listId, setListId] = useState(lists[0]?.id ?? "");
  const [priority, setPriority] = useState<string>("Medium");
  const [assigneeId, setAssigneeId] = useState("");
  const [dueLocal, setDueLocal] = useState("");
  const [labelsInput, setLabelsInput] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!title.trim() || !listId || submitting) return;
    setSubmitting(true);
    setError(null);
    const token = localStorage.getItem("auth_token") ?? "";
    try {
      const resp = await fetch(`${API_BASE_URL}/api/lists/${listId}/cards`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          title: title.trim(),
          description: description.trim() || null,
          priority: priority || null,
          assigneeId: assigneeId || null,
          dueDate: dueLocal ? new Date(dueLocal).toISOString() : null,
          labels: labelsInput
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean),
        }),
      });
      const data = await resp.json();
      if (!resp.ok) {
        setError(data.error ?? "Failed to create task.");
        return;
      }
      if (data.card) onTaskCreated(data.card);
      onShowToast(`Added task "${data.card?.title || title.trim()}"`);
      onClose();
    } catch {
      setError("Network error while creating task.");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4 backdrop-blur-xs"
      onClick={() => !submitting && onClose()}
    >
      <form
        onSubmit={(e) => void handleSubmit(e)}
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-lg rounded-3xl border border-white/80 bg-white/95 p-6 text-slate-900 shadow-2xl backdrop-blur-xl"
      >
        <div className="mb-4 flex items-center justify-between">
          <div>
            <h3 className="text-base font-bold text-slate-900">Create New Task</h3>
            <p className="text-xs text-slate-500">
              Saves immediately to database and broadcasts in real time.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg px-2 py-1 text-xs text-slate-400 hover:bg-slate-100 hover:text-slate-700"
          >
            ✕
          </button>
        </div>

        {error && (
          <div className="mb-3 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
            {error}
          </div>
        )}

        <div className="space-y-3 text-xs">
          <div>
            <label className="mb-1 block font-semibold text-slate-700">
              Task Title
            </label>
            <input
              type="text"
              required
              autoFocus
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="e.g. Finalize Q4 release checklist"
              className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-900 focus:border-violet-500 focus:bg-white focus:outline-none"
            />
          </div>

          <div>
            <label className="mb-1 block font-semibold text-slate-700">
              Description
            </label>
            <textarea
              rows={2}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Optional acceptance criteria or context..."
              className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-900 focus:border-violet-500 focus:bg-white focus:outline-none"
            />
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block font-semibold text-slate-700">
                Column
              </label>
              <select
                value={listId}
                onChange={(e) => setListId(e.target.value)}
                className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-800"
              >
                {lists.map((lst) => (
                  <option key={lst.id} value={lst.id}>
                    {lst.title}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="mb-1 block font-semibold text-slate-700">
                Priority
              </label>
              <select
                value={priority}
                onChange={(e) => setPriority(e.target.value)}
                className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-800"
              >
                <option value="">None</option>
                {(["High", "Medium", "Low"] as TaskPriority[]).map((p) => (
                  <option key={p} value={p}>
                    {p}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block font-semibold text-slate-700">
                Assignee
              </label>
              <select
                value={assigneeId}
                onChange={(e) => setAssigneeId(e.target.value)}
                className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-800"
              >
                <option value="">Unassigned</option>
                {members.map((m) => (
                  <option key={m.userId} value={m.userId}>
                    {getDisplayName(m.name, m.email)} ({m.role})
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="mb-1 block font-semibold text-slate-700">
                Due Date
              </label>
              <input
                type="datetime-local"
                value={dueLocal}
                onChange={(e) => setDueLocal(e.target.value)}
                className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-800"
              />
            </div>
          </div>

          <div>
            <label className="mb-1 block font-semibold text-slate-700">
              Labels / Project Tags (comma-separated)
            </label>
            <input
              type="text"
              value={labelsInput}
              onChange={(e) => setLabelsInput(e.target.value)}
              placeholder="Frontend, Urgent"
              className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-900"
            />
          </div>
        </div>

        <div className="mt-5 flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl border border-slate-200 px-3.5 py-2 text-xs font-medium text-slate-600 hover:bg-slate-50"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={submitting || !title.trim()}
            className="rounded-xl bg-gradient-to-r from-violet-600 via-purple-600 to-fuchsia-600 px-4 py-2 text-xs font-semibold text-white shadow-sm hover:brightness-105 disabled:opacity-50"
          >
            {submitting ? "Creating..." : "Create Task"}
          </button>
        </div>
      </form>
    </div>
  );
}

// 2. Projects Switcher Modal (Sidebar "Projects")
interface ProjectsModalProps {
  workspaces: WorkspaceSummary[];
  currentBoardId: string;
  isReadOnly: boolean;
  onSelectBoard: (boardId: string) => void;
  onOpenAIGenerator: () => void;
  onClose: () => void;
}

export function ProjectsModal({
  workspaces,
  currentBoardId,
  isReadOnly,
  onSelectBoard,
  onOpenAIGenerator,
  onClose,
}: ProjectsModalProps) {
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4 backdrop-blur-xs"
      onClick={onClose}
    >
      <div
        className="w-full max-w-lg rounded-3xl border border-white/80 bg-white/95 p-6 text-slate-900 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-4 flex items-center justify-between">
          <div>
            <h3 className="text-base font-bold text-slate-900">
              Workspaces &amp; Projects
            </h3>
            <p className="text-xs text-slate-500">
              Switch between your accessible workspace boards.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg px-2 py-1 text-xs text-slate-400 hover:bg-slate-100"
          >
            ✕
          </button>
        </div>

        <div className="kanban-scroll max-h-80 space-y-3 overflow-y-auto pr-1">
          {workspaces.map((ws) => (
            <div
              key={ws.id}
              className="rounded-2xl border border-slate-200/80 bg-slate-50/70 p-3.5"
            >
              <div className="mb-2 flex items-center justify-between text-xs">
                <span className="font-bold text-slate-800">{ws.name}</span>
                <span className="rounded-full bg-violet-100 px-2 py-0.5 text-[10px] font-semibold text-violet-700">
                  {ws.role}
                </span>
              </div>
              <div className="space-y-1.5">
                {ws.boards.map((b) => {
                  const isCurrent = b.id === currentBoardId;
                  return (
                    <button
                      key={b.id}
                      type="button"
                      onClick={() => {
                        onSelectBoard(b.id);
                        onClose();
                      }}
                      className={`flex w-full items-center justify-between rounded-xl border px-3 py-2 text-left text-xs transition ${
                        isCurrent
                          ? "border-violet-300 bg-violet-50 font-semibold text-violet-900"
                          : "border-slate-200 bg-white text-slate-700 hover:border-violet-200 hover:bg-violet-50/40"
                      }`}
                    >
                      <span>{b.title}</span>
                      {isCurrent && (
                        <span className="text-[10px] font-bold text-violet-600">
                          Active
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
        </div>

        {!isReadOnly && (
          <div className="mt-4 flex justify-end border-t border-slate-100 pt-3">
            <button
              type="button"
              onClick={() => {
                onClose();
                onOpenAIGenerator();
              }}
              className="rounded-xl bg-gradient-to-r from-violet-600 to-fuchsia-600 px-4 py-2 text-xs font-semibold text-white hover:brightness-105"
            >
              ✨ Generate Tasks with AI
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

// 3. Integrations & Collaboration Tools Hub Modal (Sidebar "Integrations")
interface IntegrationsModalProps {
  isReadOnly: boolean;
  onClose: () => void;
  onOpenAIGenerator: () => void;
  onOpenMeetings: () => void;
  onOpenLeaderboard: () => void;
  onOpenActivity: () => void;
  onOpenPomodoro: () => void;
  onOpenTimeReports: () => void;
}

export function IntegrationsModal({
  isReadOnly,
  onClose,
  onOpenAIGenerator,
  onOpenMeetings,
  onOpenLeaderboard,
  onOpenActivity,
  onOpenPomodoro,
  onOpenTimeReports,
}: IntegrationsModalProps) {
  const items = [
    ...(!isReadOnly
      ? [
          {
            title: "AI Task Generator",
            desc: "Break down project briefs into prioritized, dependency-ordered board cards.",
            badge: "AI API",
            action: onOpenAIGenerator,
          },
        ]
      : []),
    {
      title: "WebRTC Video & Voice Meetings",
      desc: "Peer-to-peer screen sharing, camera/mic controls & live emoji reactions.",
      badge: "WebRTC + STUN/TURN",
      action: onOpenMeetings,
    },
    {
      title: "Team Leaderboard & Badges",
      desc: "Server-verified points, weekly/monthly rankings, and deadline bonuses.",
      badge: "Gamification",
      action: onOpenLeaderboard,
    },
    {
      title: "Live Workspace Activity Feed",
      desc: "Audit log of task transitions, attachments, undo actions, and members.",
      badge: "Audit Stream",
      action: onOpenActivity,
    },
    {
      title: "Pomodoro Focus Engine",
      desc: "Persistent 25/5/15 cycles synced cleanly across background tabs & refreshes.",
      badge: "Focus Timer",
      action: onOpenPomodoro,
    },
    {
      title: "Time Tracker & Reports",
      desc: "Server-timestamped duration tracking aggregated by member and task.",
      badge: "Reports",
      action: onOpenTimeReports,
    },
  ];

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4 backdrop-blur-xs"
      onClick={onClose}
    >
      <div
        className="w-full max-w-2xl rounded-3xl border border-white/80 bg-white/95 p-6 text-slate-900 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-4 flex items-center justify-between">
          <div>
            <h3 className="text-base font-bold text-slate-900">
              Workspace Integrations &amp; Modules
            </h3>
            <p className="text-xs text-slate-500">
              Launch integrated real-time tools powered by your workspace backend.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg px-2 py-1 text-xs text-slate-400 hover:bg-slate-100"
          >
            ✕
          </button>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {items.map((item) => (
            <button
              key={item.title}
              type="button"
              onClick={() => {
                onClose();
                item.action();
              }}
              className="rounded-2xl border border-slate-200/80 bg-slate-50/70 p-4 text-left transition hover:border-violet-300 hover:bg-violet-50/50"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-bold text-slate-900">
                  {item.title}
                </span>
                <span className="rounded-full bg-violet-100 px-2 py-0.5 text-[10px] font-semibold text-violet-700">
                  {item.badge}
                </span>
              </div>
              <p className="mt-1.5 text-[11px] leading-relaxed text-slate-500">
                {item.desc}
              </p>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

// 4. Priority Labels Quick-Filter Modal (Sidebar "Priority Labels")
interface PriorityLabelsModalProps {
  availableLabels: string[];
  filters: BoardFilters;
  onApplyLabel: (label: string) => void;
  onApplyDueFilter: (dueFilter: BoardFilters["dueFilter"]) => void;
  onClear: () => void;
  onClose: () => void;
}

export function PriorityLabelsModal({
  availableLabels,
  filters,
  onApplyLabel,
  onApplyDueFilter,
  onClear,
  onClose,
}: PriorityLabelsModalProps) {
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4 backdrop-blur-xs"
      onClick={onClose}
    >
      <div
        className="w-full max-w-md rounded-3xl border border-white/80 bg-white/95 p-6 text-slate-900 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-4 flex items-center justify-between">
          <div>
            <h3 className="text-base font-bold text-slate-900">
              Priority &amp; Label Filters
            </h3>
            <p className="text-xs text-slate-500">
              Quickly focus on urgent tasks or project categories.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg px-2 py-1 text-xs text-slate-400 hover:bg-slate-100"
          >
            ✕
          </button>
        </div>

        <div className="space-y-4 text-xs">
          <div>
            <p className="mb-2 font-semibold uppercase tracking-wide text-slate-400">
              Schedule Urgency
            </p>
            <div className="flex flex-wrap gap-2">
              {(
                [
                  { id: "overdue", label: "Overdue Tasks", style: "bg-rose-100 text-rose-700" },
                  { id: "due_this_week", label: "Due This Week", style: "bg-amber-100 text-amber-800" },
                  { id: "all", label: "All Schedules", style: "bg-slate-100 text-slate-700" },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => {
                    onApplyDueFilter(opt.id);
                    onClose();
                  }}
                  className={`rounded-full px-3 py-1 font-semibold transition ${opt.style} ${
                    filters.dueFilter === opt.id ? "ring-2 ring-violet-500" : ""
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          <div>
            <p className="mb-2 font-semibold uppercase tracking-wide text-slate-400">
              Board Labels ({availableLabels.length})
            </p>
            {availableLabels.length === 0 ? (
              <p className="text-slate-400">No labels added to cards yet.</p>
            ) : (
              <div className="flex flex-wrap gap-2">
                {availableLabels.map((lbl) => (
                  <button
                    key={lbl}
                    type="button"
                    onClick={() => {
                      onApplyLabel(lbl);
                      onClose();
                    }}
                    className={`rounded-full border px-3 py-1 font-medium transition ${
                      filters.label === lbl
                        ? "border-violet-500 bg-violet-100 text-violet-800"
                        : "border-slate-200 bg-slate-50 text-slate-700 hover:bg-violet-50"
                    }`}
                  >
                    #{lbl}
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>

        <div className="mt-5 flex justify-end gap-2 border-t border-slate-100 pt-3">
          <button
            type="button"
            onClick={() => {
              onClear();
              onClose();
            }}
            className="rounded-xl border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50"
          >
            Reset Filters
          </button>
        </div>
      </div>
    </div>
  );
}

// 5. Settings Modal (Sidebar "Settings")
interface SettingsModalProps {
  userEmail: string;
  currentRole: WorkspaceRole;
  onClose: () => void;
  onOpenMembers: () => void;
  onOpenDailyGoals: () => void;
}

export function SettingsModal({
  userEmail,
  currentRole,
  onClose,
  onOpenMembers,
  onOpenDailyGoals,
}: SettingsModalProps) {
  const [prefs, setPrefs] = useState({
    reactions: true,
    mentions: true,
    assignments: true,
    dueSoon: true,
  });
  const [saving, setSaving] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);

  useEffect(() => {
    const token = localStorage.getItem("auth_token") ?? "";
    fetch(`${API_BASE_URL}/api/auth/notification-preferences`, {
      headers: { Authorization: `Bearer ${token}` },
    })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (d?.preferences) {
          setPrefs({
            reactions: d.preferences.reactions !== false,
            mentions: d.preferences.mentions !== false,
            assignments: d.preferences.assignments !== false,
            dueSoon: d.preferences.dueSoon !== false,
          });
        }
      })
      .catch(() => {});
  }, []);

  const togglePref = async (key: keyof typeof prefs) => {
    const next = { ...prefs, [key]: !prefs[key] };
    setPrefs(next);
    setSaving(true);
    setSavedNotice(false);
    const token = localStorage.getItem("auth_token") ?? "";
    try {
      await fetch(`${API_BASE_URL}/api/auth/notification-preferences`, {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ [key]: next[key] }),
      });
      setSavedNotice(true);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4 backdrop-blur-xs"
      onClick={onClose}
    >
      <div
        className="w-full max-w-md rounded-3xl border border-white/80 bg-white/95 p-6 text-slate-900 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-4 flex items-center justify-between">
          <div>
            <h3 className="text-base font-bold text-slate-900">
              Account &amp; Workspace Settings
            </h3>
            <p className="text-xs text-slate-500">
              {userEmail} · Role: <strong>{currentRole}</strong>
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg px-2 py-1 text-xs text-slate-400 hover:bg-slate-100"
          >
            ✕
          </button>
        </div>

        <div className="space-y-2.5 text-xs">
          <p className="font-semibold uppercase tracking-wide text-slate-400">
            Notification Preferences
          </p>
          {(
            [
              { key: "assignments", label: "Notify on task assignments" },
              { key: "dueSoon", label: "Notify on tasks due within 24h" },
              { key: "mentions", label: "Notify on @mentions in comments" },
              { key: "reactions", label: "Notify on task emoji reactions" },
            ] as const
          ).map((item) => (
            <label
              key={item.key}
              className="flex cursor-pointer items-center justify-between rounded-xl border border-slate-200/80 bg-slate-50/70 px-3 py-2.5"
            >
              <span className="font-medium text-slate-700">{item.label}</span>
              <input
                type="checkbox"
                disabled={saving}
                checked={prefs[item.key]}
                onChange={() => void togglePref(item.key)}
                className="h-4 w-4 rounded border-slate-300 text-violet-600"
              />
            </label>
          ))}
          {savedNotice && (
            <p className="text-[11px] font-medium text-emerald-700">
              Preferences saved.
            </p>
          )}
        </div>

        <div className="mt-5 flex flex-wrap justify-between gap-2 border-t border-slate-100 pt-4 text-xs">
          <button
            type="button"
            onClick={() => {
              onClose();
              onOpenMembers();
            }}
            className="rounded-xl border border-slate-200 px-3 py-1.5 font-semibold text-slate-700 hover:bg-slate-50"
          >
            Manage Members
          </button>
          <button
            type="button"
            onClick={() => {
              onClose();
              onOpenDailyGoals();
            }}
            className="rounded-xl bg-violet-600 px-3.5 py-1.5 font-semibold text-white hover:bg-violet-500"
          >
            Goal Privacy Settings
          </button>
        </div>
      </div>
    </div>
  );
}

// 6. Support & Sync Guide Modal (Sidebar "Support")
export function SupportModal({ onClose }: { onClose: () => void }) {
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4 backdrop-blur-xs"
      onClick={onClose}
    >
      <div
        className="w-full max-w-md rounded-3xl border border-white/80 bg-white/95 p-6 text-slate-900 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-3 flex items-center justify-between">
          <h3 className="text-base font-bold text-slate-900">
            Workspace Shortcuts &amp; Sync Guide
          </h3>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg px-2 py-1 text-xs text-slate-400 hover:bg-slate-100"
          >
            ✕
          </button>
        </div>

        <ul className="space-y-2.5 text-xs text-slate-600">
          <li className="rounded-xl bg-slate-50 p-3">
            <strong className="text-slate-900">Optimistic Custom Sync + Conflicts:</strong>{" "}
            Every card carries a monotonic <code className="rounded bg-slate-200 px-1">version</code>.
            Concurrent updates are guarded atomically on the server and overwritten cleanly on mismatch.
          </li>
          <li className="rounded-xl bg-slate-50 p-3">
            <strong className="text-slate-900">Offline Queue Replay:</strong> Changes
            made offline are stored locally in sequence and replayed automatically once WebSocket connectivity returns.
          </li>
          <li className="rounded-xl bg-slate-50 p-3">
            <strong className="text-slate-900">Keyboard Undo:</strong> Press{" "}
            <kbd className="rounded border border-slate-300 bg-white px-1.5 py-0.5 text-[10px] font-semibold">
              Ctrl + Z
            </kbd>{" "}
            /{" "}
            <kbd className="rounded border border-slate-300 bg-white px-1.5 py-0.5 text-[10px] font-semibold">
              Cmd + Z
            </kbd>{" "}
            to safely undo your last untouched card change.
          </li>
        </ul>
      </div>
    </div>
  );
}
