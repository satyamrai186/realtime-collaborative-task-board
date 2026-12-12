import type {
  BoardFilters,
  DueDateFilter,
  WorkspaceMemberInfo,
  WorkspaceSummary,
} from "../types/board";
import { getDisplayName } from "../utils/avatar";

export type TaskWorkspaceSubView = "kanban" | "table" | "calendar";

interface BoardFilterBarProps {
  filters: BoardFilters;
  members: WorkspaceMemberInfo[];
  availableLabels: string[];
  totalCards: number;
  visibleCards: number;
  hasActiveFilters: boolean;
  workspaces?: WorkspaceSummary[];
  currentBoardId?: string;
  taskSubView?: TaskWorkspaceSubView;
  onSelectBoard?: (boardId: string) => void;
  onSelectTaskSubView?: (view: TaskWorkspaceSubView) => void;
  onChange: (next: BoardFilters) => void;
  onClear: () => void;
}

export function BoardFilterBar({
  filters,
  members,
  availableLabels,
  totalCards,
  visibleCards,
  hasActiveFilters,
  workspaces = [],
  currentBoardId = "",
  taskSubView = "kanban",
  onSelectBoard,
  onSelectTaskSubView,
  onChange,
  onClear,
}: BoardFilterBarProps) {
  return (
    <section className="flex flex-wrap items-center justify-between gap-3 border-b border-white/55 bg-white/40 px-4 py-2.5 text-slate-700 backdrop-blur-md sm:px-6">
      <div className="flex flex-wrap items-center gap-2">
        {onSelectTaskSubView && (
          <div
            role="tablist"
            aria-label="Task view mode"
            className="flex items-center rounded-xl border border-white/80 bg-white/70 p-0.5 text-xs font-medium shadow-xs"
          >
            <button
              type="button"
              role="tab"
              aria-selected={taskSubView === "kanban"}
              onClick={() => onSelectTaskSubView("kanban")}
              className={`rounded-lg px-2.5 py-1 transition ${
                taskSubView === "kanban"
                  ? "bg-gradient-to-r from-violet-600 to-fuchsia-600 font-semibold text-white shadow-xs"
                  : "text-slate-600 hover:text-slate-900"
              }`}
            >
              Kanban View
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={taskSubView === "table"}
              onClick={() => onSelectTaskSubView("table")}
              className={`rounded-lg px-2.5 py-1 transition ${
                taskSubView === "table"
                  ? "bg-gradient-to-r from-violet-600 to-fuchsia-600 font-semibold text-white shadow-xs"
                  : "text-slate-600 hover:text-slate-900"
              }`}
            >
              Table View
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={taskSubView === "calendar"}
              onClick={() => onSelectTaskSubView("calendar")}
              className={`rounded-lg px-2.5 py-1 transition ${
                taskSubView === "calendar"
                  ? "bg-gradient-to-r from-violet-600 to-fuchsia-600 font-semibold text-white shadow-xs"
                  : "text-slate-600 hover:text-slate-900"
              }`}
            >
              Calendar View
            </button>
          </div>
        )}

        {workspaces.length > 0 && onSelectBoard && (
          <select
            aria-label="Project filter"
            value={currentBoardId}
            onChange={(e) => onSelectBoard(e.target.value)}
            className="rounded-xl border border-white/80 bg-white/75 px-2.5 py-1.5 text-xs font-semibold text-slate-700 shadow-xs focus:border-violet-400 focus:outline-none"
          >
            {workspaces.flatMap((ws) =>
              ws.boards.map((b) => (
                <option key={b.id} value={b.id}>
                  Project: {b.title} ({ws.role})
                </option>
              ))
            )}
          </select>
        )}

        <select
          aria-label="Filter by assignee"
          value={filters.assigneeId}
          onChange={(e) =>
            onChange({
              ...filters,
              assigneeId: e.target.value,
            })
          }
          className="rounded-xl border border-white/80 bg-white/75 px-2.5 py-1.5 text-xs font-medium text-slate-700 shadow-xs focus:border-violet-400 focus:outline-none"
        >
          <option value="all">All Assignees</option>
          <option value="unassigned">Unassigned</option>
          {members.map((m) => (
            <option key={m.userId} value={m.userId}>
              {getDisplayName(m.name, m.email)}
            </option>
          ))}
        </select>

        <select
          aria-label="Filter by label"
          value={filters.label}
          onChange={(e) => onChange({ ...filters, label: e.target.value })}
          className="rounded-xl border border-white/80 bg-white/75 px-2.5 py-1.5 text-xs font-medium text-slate-700 shadow-xs focus:border-violet-400 focus:outline-none"
        >
          <option value="all">All Labels</option>
          {availableLabels.map((lbl) => (
            <option key={lbl} value={lbl}>
              {lbl}
            </option>
          ))}
        </select>

        <select
          aria-label="Filter by due date"
          value={filters.dueFilter}
          onChange={(e) =>
            onChange({ ...filters, dueFilter: e.target.value as DueDateFilter })
          }
          className="rounded-xl border border-white/80 bg-white/75 px-2.5 py-1.5 text-xs font-medium text-slate-700 shadow-xs focus:border-violet-400 focus:outline-none"
        >
          <option value="all">All Due Dates</option>
          <option value="overdue">Overdue</option>
          <option value="due_this_week">Due This Week</option>
          <option value="no_due_date">No Due Date</option>
        </select>

        {hasActiveFilters && (
          <button
            type="button"
            onClick={onClear}
            className="rounded-xl bg-rose-50 px-2.5 py-1.5 text-xs font-semibold text-rose-700 transition hover:bg-rose-100"
          >
            Clear filters
          </button>
        )}
      </div>

      <div className="flex items-center gap-3 text-xs text-slate-600">
        {hasActiveFilters && (
          <span className="rounded-full bg-amber-100/90 px-2.5 py-0.5 text-[11px] font-semibold text-amber-800">
            Reordering paused while filtering
          </span>
        )}
        <span>
          <strong className="font-bold text-slate-900">{visibleCards}</strong> of{" "}
          {totalCards} tasks
        </span>
      </div>
    </section>
  );
}
