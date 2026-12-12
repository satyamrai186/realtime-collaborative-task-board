import { useEffect, useRef, useState, type FormEvent } from "react";
import { Draggable, Droppable } from "@hello-pangea/dnd";
import { ReactionBar } from "./ReactionBar";
import type { Card, List, TaskReactionGroup } from "../types/board";
import { getAvatarColor, getDisplayName, getInitials } from "../utils/avatar";

interface ListColumnProps {
  list: List;
  boardTitle?: string;
  commentCounts?: Record<string, number>;
  currentUserId: string;
  isReadOnly: boolean;
  isDragBlocked: boolean;
  pendingCardIds: Set<string>;
  queuedCardIds: Set<string>;
  onAddCard: (listId: string, title: string) => Promise<void>;
  onSelectCard: (card: Card) => void;
  onOpenHistory: (cardId: string) => void;
  onReactionsChanged: (cardId: string, reactions: TaskReactionGroup[]) => void;
  onToggleComplete?: (card: Card) => void;
  onDeleteCard?: (cardId: string) => void;
}

const PROJECT_BADGE_TONES = [
  "bg-violet-100/90 text-violet-700",
  "bg-sky-100/90 text-sky-700",
  "bg-pink-100/90 text-pink-700",
  "bg-amber-100/90 text-amber-800",
  "bg-emerald-100/90 text-emerald-700",
];

function getProjectBadgeTone(tag: string): string {
  let hash = 0;
  for (let i = 0; i < tag.length; i += 1) {
    hash = (hash * 31 + tag.charCodeAt(i)) >>> 0;
  }
  return PROJECT_BADGE_TONES[hash % PROJECT_BADGE_TONES.length];
}

function getColumnVisualTheme(list: List) {
  const title = list.title;
  const isFinishedCol = /\b(done|finished|completed?|closed)\b/i.test(title);
  const isInProgressCol = /\b(in\s*progress|doing|active|working|review)\b/i.test(
    title
  );

  if (isFinishedCol) {
    return {
      kind: "finished" as const,
      dotClass: "bg-emerald-500 shadow-[0_0_8px_rgba(16,185,129,0.5)]",
      countPill: "bg-emerald-100/90 text-emerald-700",
      subtitle: title.toLowerCase() === "done" ? "Finished" : null,
      headerBorder: "border-emerald-200/70",
      progressBar: "bg-emerald-500",
    };
  }
  if (isInProgressCol) {
    return {
      kind: "in_progress" as const,
      dotClass: "bg-violet-500 shadow-[0_0_8px_rgba(139,92,246,0.5)]",
      countPill: "bg-violet-100/90 text-violet-700",
      subtitle: null,
      headerBorder: "border-violet-200/70",
      progressBar: "bg-violet-500",
    };
  }
  return {
    kind: "pending" as const,
    dotClass: "bg-rose-400 shadow-[0_0_8px_rgba(251,113,133,0.45)]",
    countPill: "bg-rose-100/85 text-rose-700",
    subtitle: null,
    headerBorder: "border-rose-200/60",
    progressBar: "bg-rose-400",
  };
}

function formatDueBadge(
  iso: string,
  isDone: boolean
): { text: string; className: string; isOverdue: boolean } {
  const due = new Date(iso).getTime();
  const diffHours = (due - Date.now()) / (1000 * 60 * 60);
  const text = new Date(iso).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
  });

  if (isDone) {
    return { text, className: "bg-emerald-50 text-emerald-700", isOverdue: false };
  }
  if (diffHours < 0) {
    return { text, className: "bg-rose-100 text-rose-700", isOverdue: true };
  }
  if (diffHours <= 24) {
    return { text, className: "bg-amber-100 text-amber-800", isOverdue: false };
  }
  return { text, className: "bg-slate-100/90 text-slate-600", isOverdue: false };
}

function deriveCardProgress(
  card: Card,
  colKind: "finished" | "in_progress" | "pending",
  commentsCount: number
): number {
  if (card.isCompleted || colKind === "finished") return 100;
  if (colKind === "in_progress") {
    let pct = 50;
    if (card.description?.trim()) pct += 10;
    if ((card.attachments?.length ?? 0) > 0) pct += 15;
    if (commentsCount > 0) pct += 10;
    return Math.min(85, pct);
  }
  let pct = 10;
  if (card.assigneeId) pct += 10;
  if (card.description?.trim()) pct += 10;
  return pct;
}

export function ListColumn({
  list,
  boardTitle = "Project",
  commentCounts = {},
  currentUserId,
  isReadOnly,
  isDragBlocked,
  pendingCardIds,
  queuedCardIds,
  onAddCard,
  onSelectCard,
  onOpenHistory,
  onReactionsChanged,
  onToggleComplete,
  onDeleteCard,
}: ListColumnProps) {
  const [adding, setAdding] = useState(false);
  const [newTitle, setNewTitle] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [openCardMenuId, setOpenCardMenuId] = useState<string | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!menuOpen && !openCardMenuId) return;
    const handleOutside = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
      const target = e.target as HTMLElement | null;
      if (!target?.closest("[data-card-action-menu]")) {
        setOpenCardMenuId(null);
      }
    };
    document.addEventListener("mousedown", handleOutside);
    return () => document.removeEventListener("mousedown", handleOutside);
  }, [menuOpen, openCardMenuId]);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const trimmed = newTitle.trim();
    if (!trimmed || submitting) return;

    setSubmitting(true);
    try {
      await onAddCard(list.id, trimmed);
      setNewTitle("");
      setAdding(false);
    } finally {
      setSubmitting(false);
    }
  };

  const theme = getColumnVisualTheme(list);
  const nowMs = Date.now();
  const overdueInList = list.cards.filter(
    (c) =>
      !c.isCompleted &&
      theme.kind !== "finished" &&
      c.dueDate &&
      new Date(c.dueDate).getTime() < nowMs
  ).length;

  return (
    <section className="flex max-h-[calc(100vh-14.5rem)] w-80 shrink-0 flex-col self-start rounded-3xl border border-white/75 bg-white/50 p-3 shadow-[0_12px_35px_-12px_rgba(30,27,75,0.12)] backdrop-blur-xl sm:w-[310px]">
      {/* Column Header with Green / Purple / Soft-Red indicators */}
      <header
        className={`relative mb-3 flex items-center justify-between border-b pb-2.5 px-1.5 ${theme.headerBorder}`}
      >
        <div className="flex min-w-0 items-center gap-2">
          <span className={`h-2.5 w-2.5 shrink-0 rounded-full ${theme.dotClass}`} />
          <h2 className="truncate text-sm font-bold text-slate-800">
            {list.title}
          </h2>
          {theme.subtitle && (
            <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-semibold text-emerald-700">
              {theme.subtitle}
            </span>
          )}
          <span
            className={`rounded-full px-2 py-0.5 text-[11px] font-bold ${theme.countPill}`}
          >
            {list.cards.length}
          </span>
          {overdueInList > 0 && (
            <span className="rounded-full bg-rose-500/15 px-2 py-0.5 text-[10px] font-semibold text-rose-700">
              {overdueInList} overdue
            </span>
          )}
        </div>

        <div ref={menuRef} className="relative">
          <button
            type="button"
            aria-label={`List actions for ${list.title}`}
            onClick={() => setMenuOpen((prev) => !prev)}
            className="rounded-lg p-1 text-slate-400 transition hover:bg-white/80 hover:text-slate-700"
          >
            <svg className="h-4 w-4" viewBox="0 0 24 24" fill="currentColor">
              <circle cx="5" cy="12" r="1.75" />
              <circle cx="12" cy="12" r="1.75" />
              <circle cx="19" cy="12" r="1.75" />
            </svg>
          </button>

          {menuOpen && (
            <div className="absolute right-0 z-30 mt-1 w-44 rounded-xl border border-slate-200/80 bg-white py-1 text-xs text-slate-700 shadow-xl">
              {!isReadOnly && (
                <button
                  type="button"
                  onClick={() => {
                    setAdding(true);
                    setMenuOpen(false);
                  }}
                  className="block w-full px-3 py-1.5 text-left font-medium hover:bg-violet-50 hover:text-violet-700"
                >
                  + Add task to column
                </button>
              )}
              <div className="px-3 py-1.5 text-[11px] text-slate-400">
                {list.cards.length} {list.cards.length === 1 ? "task" : "tasks"}
              </div>
            </div>
          )}
        </div>
      </header>

      <Droppable
        droppableId={`list-${list.id}`}
        type="CARD"
        isDropDisabled={isDragBlocked}
      >
        {(provided, snapshot) => (
          <div
            ref={provided.innerRef}
            {...provided.droppableProps}
            className={`kanban-scroll flex min-h-[3rem] flex-1 flex-col gap-2.5 overflow-y-auto rounded-2xl p-0.5 transition-colors ${
              snapshot.isDraggingOver ? "bg-violet-100/50 ring-2 ring-violet-300/60" : ""
            }`}
          >
            {list.cards.length === 0 && !snapshot.isDraggingOver && (
              <div className="rounded-2xl border border-dashed border-slate-300/70 bg-white/40 px-3 py-6 text-center text-xs text-slate-400">
                Drop a task card here
              </div>
            )}

            {list.cards.map((card, index) => {
              const isSyncing = pendingCardIds.has(card.id);
              const isQueuedOffline = queuedCardIds.has(card.id);
              const isDone = Boolean(card.isCompleted) || theme.kind === "finished";
              const dueBadge = card.dueDate
                ? formatDueBadge(card.dueDate, isDone)
                : null;
              const cCount = commentCounts[card.id] ?? 0;
              const attachCount = card.attachments?.length ?? 0;
              const progressPct = deriveCardProgress(card, theme.kind, cCount);
              const projectTag = card.category || card.labels[0] || boardTitle;
              const assigneeDisplay = card.assigneeEmail
                ? getDisplayName(card.assigneeName, card.assigneeEmail)
                : "Unassigned";

              return (
                <Draggable
                  key={card.id}
                  draggableId={`card-${card.id}`}
                  index={index}
                  isDragDisabled={isDragBlocked}
                >
                  {(dragProvided, dragSnapshot) => (
                    <article
                      ref={dragProvided.innerRef}
                      {...dragProvided.draggableProps}
                      {...(isDragBlocked ? {} : dragProvided.dragHandleProps)}
                      className={`group rounded-2xl border bg-white/90 p-3.5 text-slate-800 shadow-[0_6px_20px_-6px_rgba(30,27,75,0.08)] backdrop-blur-sm transition-all duration-150 ${
                        isDragBlocked
                          ? "cursor-default"
                          : "cursor-grab active:cursor-grabbing"
                      } ${
                        dragSnapshot.isDragging
                          ? "rotate-1 border-violet-400 bg-white shadow-2xl ring-2 ring-violet-500/30"
                          : "border-white/90 hover:-translate-y-0.5 hover:border-violet-200/80 hover:bg-white hover:shadow-[0_12px_28px_-8px_rgba(124,58,237,0.16)]"
                      } ${isSyncing ? "opacity-75" : ""}`}
                    >
                      {/* Top Row: Project Label + Priority Badge + 3-Dot Menu */}
                      <div className="mb-2 flex items-start justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span
                            className={`rounded-full px-2.5 py-0.5 text-[10px] font-semibold ${getProjectBadgeTone(
                              projectTag
                            )}`}
                          >
                            {projectTag}
                          </span>
                          {card.priority && (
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
                          )}
                          {dueBadge?.isOverdue && (
                            <span className="rounded-full bg-rose-500/15 px-2 py-0.5 text-[10px] font-bold text-rose-700">
                              Overdue
                            </span>
                          )}
                        </div>

                        <div data-card-action-menu className="relative shrink-0">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setOpenCardMenuId((prev) =>
                                prev === card.id ? null : card.id
                              );
                            }}
                            aria-label={`Card menu for ${card.title}`}
                            className="rounded-lg p-1 text-slate-400 transition hover:bg-slate-100 hover:text-slate-700"
                          >
                            <svg
                              className="h-3.5 w-3.5"
                              viewBox="0 0 24 24"
                              fill="currentColor"
                            >
                              <circle cx="5" cy="12" r="2" />
                              <circle cx="12" cy="12" r="2" />
                              <circle cx="19" cy="12" r="2" />
                            </svg>
                          </button>

                          {openCardMenuId === card.id && (
                            <div
                              onClick={(e) => e.stopPropagation()}
                              className="absolute right-0 z-30 mt-1 w-40 rounded-xl border border-slate-200 bg-white py-1 text-xs text-slate-700 shadow-xl"
                            >
                              <button
                                type="button"
                                onClick={() => {
                                  setOpenCardMenuId(null);
                                  onSelectCard(card);
                                }}
                                className="block w-full px-3 py-1.5 text-left hover:bg-violet-50 hover:text-violet-700"
                              >
                                Edit Details
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setOpenCardMenuId(null);
                                  onOpenHistory(card.id);
                                }}
                                className="block w-full px-3 py-1.5 text-left hover:bg-violet-50 hover:text-violet-700"
                              >
                                View History
                              </button>
                              {!isReadOnly && onToggleComplete && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setOpenCardMenuId(null);
                                    onToggleComplete(card);
                                  }}
                                  className="block w-full px-3 py-1.5 text-left hover:bg-emerald-50 hover:text-emerald-700"
                                >
                                  {card.isCompleted
                                    ? "Reopen Task"
                                    : "Mark Finished"}
                                </button>
                              )}
                              {!isReadOnly && onDeleteCard && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setOpenCardMenuId(null);
                                    onDeleteCard(card.id);
                                  }}
                                  className="block w-full px-3 py-1.5 text-left text-rose-600 hover:bg-rose-50"
                                >
                                  Delete Task
                                </button>
                              )}
                            </div>
                          )}
                        </div>
                      </div>

                      {/* Task Title */}
                      <button
                        type="button"
                        onClick={() => onSelectCard(card)}
                        className={`w-full text-left text-sm font-semibold leading-snug text-slate-800 transition-colors hover:text-violet-700 ${
                          isDone ? "line-through opacity-75" : ""
                        }`}
                      >
                        {card.title}
                      </button>

                      {/* Progress Bar & Percentage */}
                      <div className="mt-2.5">
                        <div className="mb-1 flex items-center justify-between text-[10px] font-medium text-slate-500">
                          <span>Progress</span>
                          <span className="font-semibold text-slate-700">
                            {progressPct}%
                          </span>
                        </div>
                        <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-100">
                          <div
                            className={`h-full rounded-full transition-all duration-300 ${
                              dueBadge?.isOverdue
                                ? "bg-rose-500"
                                : theme.progressBar
                            }`}
                            style={{ width: `${progressPct}%` }}
                          />
                        </div>
                      </div>

                      {/* Footer: Due Date, Comments, Attachments & Team Avatar */}
                      <div className="mt-3 flex items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-500">
                          {dueBadge ? (
                            <span
                              title={`Due ${dueBadge.text}`}
                              className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 font-medium ${dueBadge.className}`}
                            >
                              📅 {dueBadge.text}
                            </span>
                          ) : (
                            <span className="text-[10px] text-slate-400">
                              v{card.version}
                            </span>
                          )}

                          <button
                            type="button"
                            onClick={() => onSelectCard(card)}
                            title="Comments"
                            className="inline-flex items-center gap-1 rounded-full bg-slate-100/80 px-2 py-0.5 font-medium text-slate-600 hover:bg-slate-200/70"
                          >
                            💬 {cCount}
                          </button>

                          <button
                            type="button"
                            onClick={() => onSelectCard(card)}
                            title={`${attachCount} attachment(s)`}
                            className="inline-flex items-center gap-1 rounded-full bg-slate-100/80 px-2 py-0.5 font-medium text-slate-600 hover:bg-slate-200/70"
                          >
                            📎 {attachCount}
                          </button>
                        </div>

                        <span
                          title={assigneeDisplay}
                          className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[10px] font-bold text-white ring-2 ring-white"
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
                      </div>

                      {/* Task Reactions Bar */}
                      <div className="mt-2.5 border-t border-slate-100 pt-2">
                        <ReactionBar
                          cardId={card.id}
                          currentUserId={currentUserId}
                          reactions={card.reactions ?? []}
                          onReactionsChanged={onReactionsChanged}
                        />
                      </div>

                      {isQueuedOffline ? (
                        <p className="mt-2 rounded-lg bg-amber-50 px-2 py-1 text-[11px] font-medium text-amber-700">
                          Saved offline (queued)
                        </p>
                      ) : isSyncing ? (
                        <p className="mt-2 text-[11px] font-medium text-violet-600">
                          Syncing...
                        </p>
                      ) : null}
                    </article>
                  )}
                </Draggable>
              );
            })}

            {provided.placeholder}
          </div>
        )}
      </Droppable>

      {!isReadOnly && (
        <div className="mt-2.5">
          {adding ? (
            <form onSubmit={(e) => void handleSubmit(e)} className="space-y-2">
              <textarea
                rows={2}
                value={newTitle}
                onChange={(e) => setNewTitle(e.target.value)}
                placeholder="Enter a title for this card..."
                autoFocus
                className="w-full resize-none rounded-xl border border-violet-200 bg-white px-3 py-2 text-sm text-slate-800 shadow-xs focus:border-violet-500 focus:outline-none"
              />
              <div className="flex items-center gap-1.5">
                <button
                  type="submit"
                  disabled={submitting || !newTitle.trim()}
                  className="rounded-lg bg-gradient-to-r from-violet-600 to-fuchsia-600 px-3 py-1.5 text-xs font-semibold text-white hover:brightness-105 disabled:opacity-50"
                >
                  {submitting ? "Adding..." : "Add card"}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setAdding(false);
                    setNewTitle("");
                  }}
                  className="rounded-lg px-2 py-1.5 text-xs font-medium text-slate-500 hover:bg-white/80 hover:text-slate-700"
                >
                  ✕
                </button>
              </div>
            </form>
          ) : (
            <button
              type="button"
              onClick={() => setAdding(true)}
              className="w-full rounded-xl px-2.5 py-2 text-left text-xs font-semibold text-slate-500 transition hover:bg-white/75 hover:text-violet-700"
            >
              + Add a card
            </button>
          )}
        </div>
      )}
    </section>
  );
}
