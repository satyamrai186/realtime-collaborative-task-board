import type {
  BoardFilters,
  DueDateFilter,
  WorkspaceMemberInfo,
} from "../types/board";

interface BoardFilterBarProps {
  filters: BoardFilters;
  members: WorkspaceMemberInfo[];
  availableLabels: string[];
  totalCards: number;
  visibleCards: number;
  onChange: (next: BoardFilters) => void;
  onClear: () => void;
  hasActiveFilters: boolean;
}

export function BoardFilterBar({
  filters,
  members,
  availableLabels,
  totalCards,
  visibleCards,
  onChange,
  onClear,
  hasActiveFilters,
}: BoardFilterBarProps) {
  return (
    <section className="flex flex-wrap items-center justify-between gap-3 border-b border-white/15 bg-black/10 px-5 py-2.5 backdrop-blur-xs">
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative">
          <svg
            className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-white/75"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth={2}
          >
            <circle cx="11" cy="11" r="8" />
            <path d="m21 21-4.3-4.3" />
          </svg>
          <input
            type="search"
            value={filters.query}
            onChange={(e) => onChange({ ...filters, query: e.target.value })}
            placeholder="Search cards..."
            className="w-60 rounded-md border border-white/25 bg-white/15 py-1.5 pr-3 pl-8 text-xs text-white placeholder-white/75 transition focus:border-white/50 focus:bg-white/25 focus:outline-none"
          />
        </div>

        <select
          aria-label="Filter by assignee"
          value={String(filters.assigneeId)}
          onChange={(e) => {
            const val = e.target.value;
            onChange({
              ...filters,
              assigneeId:
                val === "all" || val === "unassigned" ? val : Number(val),
            });
          }}
          className="rounded-md border border-white/25 bg-white/15 px-2.5 py-1.5 text-xs font-medium text-white focus:border-white/50 focus:outline-none [&>option]:text-slate-900"
        >
          <option value="all">All Assignees</option>
          <option value="unassigned">Unassigned</option>
          {members.map((m) => (
            <option key={m.userId} value={m.userId}>
              {m.email}
            </option>
          ))}
        </select>

        <select
          aria-label="Filter by label"
          value={filters.label}
          onChange={(e) => onChange({ ...filters, label: e.target.value })}
          className="rounded-md border border-white/25 bg-white/15 px-2.5 py-1.5 text-xs font-medium text-white focus:border-white/50 focus:outline-none [&>option]:text-slate-900"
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
          className="rounded-md border border-white/25 bg-white/15 px-2.5 py-1.5 text-xs font-medium text-white focus:border-white/50 focus:outline-none [&>option]:text-slate-900"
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
            className="rounded-md px-2.5 py-1.5 text-xs font-medium text-white transition hover:bg-white/20"
          >
            Clear filters
          </button>
        )}
      </div>

      <div className="flex items-center gap-3 text-xs text-white/85">
        {hasActiveFilters && (
          <span className="rounded bg-black/25 px-2 py-0.5 text-[11px] font-medium text-amber-200">
            Reordering paused while filtering
          </span>
        )}
        <span>
          <strong className="font-semibold text-white">{visibleCards}</strong>{" "}
          of {totalCards} cards
        </span>
      </div>
    </section>
  );
}
