import { useMemo, useState } from "react";
import type { Card, List } from "../types/board";
import { getAvatarColor, getDisplayName, getInitials } from "../utils/avatar";

interface TableViewProps {
  boardTitle: string;
  lists: List[];
  commentCounts: Record<string, number>;
  isReadOnly: boolean;
  onSelectCard: (card: Card) => void;
  onToggleComplete: (card: Card) => void;
  onDeleteCard: (cardId: string) => void;
}

type SortField = "title" | "status" | "priority" | "dueDate";

function computeCardProgress(
  card: Card,
  listTitle: string,
  commentsCount: number
): number {
  const isDoneList = /\b(done|finished|completed?|closed)\b/i.test(listTitle);
  if (card.isCompleted || isDoneList) return 100;

  const isInProgressList = /\b(in\s*progress|doing|active|working|review)\b/i.test(
    listTitle
  );
  if (isInProgressList) {
    let score = 50;
    if (card.description?.trim()) score += 10;
    if ((card.attachments?.length ?? 0) > 0) score += 10;
    if (commentsCount > 0) score += 10;
    return Math.min(85, score);
  }

  let base = 10;
  if (card.assigneeId) base += 10;
  if (card.description?.trim()) base += 10;
  return base;
}

export function TableView({
  boardTitle,
  lists,
  commentCounts,
  isReadOnly,
  onSelectCard,
  onToggleComplete,
  onDeleteCard,
}: TableViewProps) {
  const [sortBy, setSortBy] = useState<SortField>("dueDate");
  const [sortAsc, setSortAsc] = useState(true);
  const [openMenuId, setOpenMenuId] = useState<string | null>(null);

  const rows = useMemo(() => {
    const nowMs = Date.now();
    const listRows = lists.flatMap((lst) =>
      lst.cards.map((card) => {
        const isDone =
          Boolean(card.isCompleted) ||
          /\b(done|finished|completed?|closed)\b/i.test(lst.title);
        const isOverdue =
          !isDone &&
          Boolean(card.dueDate) &&
          new Date(card.dueDate as string).getTime() < nowMs;
        const isInProg =
          !isDone &&
          /\b(in\s*progress|doing|active|working|review)\b/i.test(lst.title);

        const statusLabel = isDone
          ? "Finished"
          : isOverdue
            ? "Overdue"
            : isInProg
              ? "In Progress"
              : lst.title;

        const cCount = commentCounts[card.id] ?? 0;
        const progress = computeCardProgress(card, lst.title, cCount);
        return {
          card,
          listTitle: lst.title,
          statusLabel,
          isDone,
          isOverdue,
          isInProg,
          progress,
          commentsCount: cCount,
        };
      })
    );

    const priorityRank: Record<string, number> = { High: 1, Medium: 2, Low: 3 };
    return listRows.sort((a, b) => {
      let cmp = 0;
      if (sortBy === "title") {
        cmp = a.card.title.localeCompare(b.card.title);
      } else if (sortBy === "status") {
        cmp = a.statusLabel.localeCompare(b.statusLabel);
      } else if (sortBy === "priority") {
        cmp =
          (priorityRank[a.card.priority || ""] || 9) -
          (priorityRank[b.card.priority || ""] || 9);
      } else {
        const ta = a.card.dueDate
          ? new Date(a.card.dueDate).getTime()
          : Number.MAX_SAFE_INTEGER;
        const tb = b.card.dueDate
          ? new Date(b.card.dueDate).getTime()
          : Number.MAX_SAFE_INTEGER;
        cmp = ta - tb;
      }
      return sortAsc ? cmp : -cmp;
    });
  }, [commentCounts, lists, sortAsc, sortBy]);

  const toggleSort = (field: SortField) => {
    if (sortBy === field) {
      setSortAsc((prev) => !prev);
    } else {
      setSortBy(field);
      setSortAsc(true);
    }
  };

  return (
    <div className="flex-1 p-4 sm:p-5">
      <div className="overflow-hidden rounded-2xl border border-white/75 bg-white/85 shadow-[0_8px_30px_rgb(0,0,0,0.06)] backdrop-blur-xl">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200/70 px-5 py-3.5">
          <div>
            <h2 className="text-sm font-bold text-slate-900">
              All Tasks Table View
            </h2>
            <p className="text-[11px] text-slate-500">
              {rows.length} task(s) across {boardTitle}
            </p>
          </div>
          <span className="text-[11px] text-slate-400">
            Click column headers to sort · Click any row to edit details
          </span>
        </div>

        {rows.length === 0 ? (
          <div className="py-16 text-center text-xs text-slate-500">
            No tasks match your active search or filters.
          </div>
        ) : (
          <div className="kanban-scroll overflow-x-auto">
            <table className="w-full min-w-[820px] text-left text-xs">
              <thead className="bg-slate-50/80 text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                <tr>
                  <th className="px-4 py-3">
                    <button
                      type="button"
                      onClick={() => toggleSort("title")}
                      className="flex items-center gap-1 hover:text-slate-800"
                    >
                      Task {sortBy === "title" ? (sortAsc ? "↑" : "↓") : ""}
                    </button>
                  </th>
                  <th className="px-3 py-3">Project / Label</th>
                  <th className="px-3 py-3">
                    <button
                      type="button"
                      onClick={() => toggleSort("status")}
                      className="flex items-center gap-1 hover:text-slate-800"
                    >
                      Status {sortBy === "status" ? (sortAsc ? "↑" : "↓") : ""}
                    </button>
                  </th>
                  <th className="px-3 py-3">
                    <button
                      type="button"
                      onClick={() => toggleSort("priority")}
                      className="flex items-center gap-1 hover:text-slate-800"
                    >
                      Priority {sortBy === "priority" ? (sortAsc ? "↑" : "↓") : ""}
                    </button>
                  </th>
                  <th className="px-3 py-3">Progress</th>
                  <th className="px-3 py-3">Assignee</th>
                  <th className="px-3 py-3">
                    <button
                      type="button"
                      onClick={() => toggleSort("dueDate")}
                      className="flex items-center gap-1 hover:text-slate-800"
                    >
                      Due Date {sortBy === "dueDate" ? (sortAsc ? "↑" : "↓") : ""}
                    </button>
                  </th>
                  <th className="px-3 py-3 text-center">Files / Cmt</th>
                  <th className="px-4 py-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100/90">
                {rows.map(
                  ({
                    card,
                    statusLabel,
                    isDone,
                    isOverdue,
                    isInProg,
                    progress,
                    commentsCount,
                  }) => {
                    const projectTag =
                      card.category || card.labels[0] || boardTitle;
                    const assigneeLabel = card.assigneeEmail
                      ? getDisplayName(card.assigneeName, card.assigneeEmail)
                      : "Unassigned";

                    return (
                      <tr
                        key={card.id}
                        className="group transition-colors hover:bg-violet-50/40"
                      >
                        <td className="px-4 py-3">
                          <button
                            type="button"
                            onClick={() => onSelectCard(card)}
                            className={`text-left font-semibold text-slate-800 hover:text-violet-700 hover:underline ${
                              isDone ? "line-through opacity-70" : ""
                            }`}
                          >
                            {card.title}
                          </button>
                        </td>
                        <td className="px-3 py-3">
                          <span className="inline-block rounded-full bg-indigo-50 px-2.5 py-0.5 text-[11px] font-medium text-indigo-700">
                            {projectTag}
                          </span>
                        </td>
                        <td className="px-3 py-3">
                          <span
                            className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
                              isDone
                                ? "bg-emerald-100/80 text-emerald-700"
                                : isOverdue
                                  ? "bg-rose-100/85 text-rose-700"
                                  : isInProg
                                    ? "bg-violet-100/85 text-violet-700"
                                    : "bg-slate-100 text-slate-700"
                            }`}
                          >
                            <span
                              className={`h-1.5 w-1.5 rounded-full ${
                                isDone
                                  ? "bg-emerald-500"
                                  : isOverdue
                                    ? "bg-rose-500"
                                    : isInProg
                                      ? "bg-violet-500"
                                      : "bg-slate-400"
                              }`}
                            />
                            {statusLabel}
                          </span>
                        </td>
                        <td className="px-3 py-3">
                          {card.priority ? (
                            <span
                              className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                                card.priority === "High"
                                  ? "bg-rose-100 text-rose-700"
                                  : card.priority === "Low"
                                    ? "bg-emerald-100 text-emerald-700"
                                    : "bg-amber-100 text-amber-800"
                              }`}
                            >
                              {card.priority}
                            </span>
                          ) : (
                            <span className="text-slate-400">—</span>
                          )}
                        </td>
                        <td className="px-3 py-3">
                          <div className="flex items-center gap-2">
                            <div className="h-1.5 w-16 overflow-hidden rounded-full bg-slate-200/70">
                              <div
                                className={`h-full rounded-full ${
                                  isDone
                                    ? "bg-emerald-500"
                                    : isOverdue
                                      ? "bg-rose-400"
                                      : "bg-violet-500"
                                }`}
                                style={{ width: `${progress}%` }}
                              />
                            </div>
                            <span className="font-mono text-[11px] font-medium text-slate-600">
                              {progress}%
                            </span>
                          </div>
                        </td>
                        <td className="px-3 py-3">
                          <div className="flex items-center gap-2">
                            <span
                              className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[10px] font-bold text-white"
                              style={{
                                backgroundColor: card.assigneeEmail
                                  ? getAvatarColor(null, card.assigneeEmail)
                                  : "#cbd5e1",
                              }}
                            >
                              {card.assigneeEmail
                                ? getInitials(card.assigneeName, card.assigneeEmail)
                                : "—"}
                            </span>
                            <span className="truncate text-slate-600">
                              {assigneeLabel}
                            </span>
                          </div>
                        </td>
                        <td className="px-3 py-3">
                          {card.dueDate ? (
                            <span
                              className={
                                isOverdue
                                  ? "font-semibold text-rose-600"
                                  : "text-slate-600"
                              }
                            >
                              {new Date(card.dueDate).toLocaleDateString()}
                            </span>
                          ) : (
                            <span className="text-slate-400">No due date</span>
                          )}
                        </td>
                        <td className="px-3 py-3 text-center text-[11px] text-slate-500">
                          📎 {card.attachments?.length ?? 0} · 💬 {commentsCount}
                        </td>
                        <td className="relative px-4 py-3 text-right">
                          <button
                            type="button"
                            onClick={() =>
                              setOpenMenuId((prev) =>
                                prev === card.id ? null : card.id
                              )
                            }
                            className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                            aria-label={`Actions for ${card.title}`}
                          >
                            ⋮
                          </button>

                          {openMenuId === card.id && (
                            <div className="absolute right-4 z-30 mt-1 w-40 rounded-xl border border-slate-200 bg-white py-1 text-left text-xs text-slate-700 shadow-xl">
                              <button
                                type="button"
                                onClick={() => {
                                  setOpenMenuId(null);
                                  onSelectCard(card);
                                }}
                                className="block w-full px-3 py-1.5 hover:bg-slate-50"
                              >
                                Open Details
                              </button>
                              {!isReadOnly && (
                                <>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setOpenMenuId(null);
                                      onToggleComplete(card);
                                    }}
                                    className="block w-full px-3 py-1.5 hover:bg-slate-50"
                                  >
                                    {isDone ? "Reopen Task" : "Mark Finished"}
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setOpenMenuId(null);
                                      onDeleteCard(card.id);
                                    }}
                                    className="block w-full px-3 py-1.5 text-rose-600 hover:bg-rose-50"
                                  >
                                    Delete Task
                                  </button>
                                </>
                              )}
                            </div>
                          )}
                        </td>
                      </tr>
                    );
                  }
                )}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
