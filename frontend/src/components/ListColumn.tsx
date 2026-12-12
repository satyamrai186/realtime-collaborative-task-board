import { useEffect, useRef, useState, type FormEvent } from "react";
import { Draggable, Droppable } from "@hello-pangea/dnd";
import { ReactionBar } from "./ReactionBar";
import type { Card, List, TaskReactionGroup } from "../types/board";

interface ListColumnProps {
  list: List;
  currentUserId: string;
  isReadOnly: boolean;
  isDragBlocked: boolean;
  pendingCardIds: Set<string>;
  queuedCardIds: Set<string>;
  onAddCard: (listId: string, title: string) => Promise<void>;
  onSelectCard: (card: Card) => void;
  onOpenHistory: (cardId: string) => void;
  onReactionsChanged: (cardId: string, reactions: TaskReactionGroup[]) => void;
}

const STRIP_COLORS: Record<string, string> = {
  urgent: "bg-rose-500",
  security: "bg-rose-500",
  backend: "bg-indigo-500",
  infra: "bg-amber-400",
  frontend: "bg-sky-500",
  feature: "bg-purple-500",
  realtime: "bg-green-500",
};

function getLabelStripColor(label: string, idx: number): string {
  const mapped = STRIP_COLORS[label.trim().toLowerCase()];
  if (mapped) return mapped;
  const fallbacks = ["bg-green-500", "bg-sky-500", "bg-amber-400", "bg-purple-500"];
  return fallbacks[idx % fallbacks.length];
}

function formatDueBadge(iso: string): { text: string; className: string } {
  const due = new Date(iso).getTime();
  const diffHours = (due - Date.now()) / (1000 * 60 * 60);

  if (diffHours < 0) {
    return {
      text: new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric" }),
      className: "bg-rose-100 text-rose-700",
    };
  }
  if (diffHours <= 24) {
    return {
      text: new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric" }),
      className: "bg-amber-100 text-amber-800",
    };
  }
  return {
    text: new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric" }),
    className: "bg-slate-100 text-slate-600",
  };
}

export function ListColumn({
  list,
  currentUserId,
  isReadOnly,
  isDragBlocked,
  pendingCardIds,
  queuedCardIds,
  onAddCard,
  onSelectCard,
  onOpenHistory,
  onReactionsChanged,
}: ListColumnProps) {
  const [adding, setAdding] = useState(false);
  const [newTitle, setNewTitle] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!menuOpen) return;
    const handleOutside = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    document.addEventListener("mousedown", handleOutside);
    return () => document.removeEventListener("mousedown", handleOutside);
  }, [menuOpen]);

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

  return (
    <section className="flex max-h-[calc(100vh-12rem)] w-72 shrink-0 flex-col self-start rounded-xl bg-[#f1f2f4] p-2.5 shadow-sm">
      <header className="relative mb-2 flex items-center justify-between px-1.5 py-1">
        <div className="flex items-center gap-2">
          <h2 className="text-[15px] font-semibold text-slate-700">
            {list.title}
          </h2>
          <span className="rounded-full bg-slate-200/80 px-2 py-0.5 text-[11px] font-medium text-slate-600">
            {list.cards.length}
          </span>
        </div>

        <div ref={menuRef} className="relative">
          <button
            type="button"
            aria-label={`List actions for ${list.title}`}
            onClick={() => setMenuOpen((prev) => !prev)}
            className="rounded-md p-1 text-slate-500 transition hover:bg-slate-200 hover:text-slate-700"
          >
            <svg className="h-4 w-4" viewBox="0 0 24 24" fill="currentColor">
              <circle cx="5" cy="12" r="1.75" />
              <circle cx="12" cy="12" r="1.75" />
              <circle cx="19" cy="12" r="1.75" />
            </svg>
          </button>

          {menuOpen && (
            <div className="absolute right-0 z-20 mt-1 w-44 rounded-lg border border-slate-200 bg-white py-1 text-xs text-slate-700 shadow-lg">
              {!isReadOnly && (
                <button
                  type="button"
                  onClick={() => {
                    setAdding(true);
                    setMenuOpen(false);
                  }}
                  className="block w-full px-3 py-1.5 text-left hover:bg-slate-100"
                >
                  + Add card to this list
                </button>
              )}
              <div className="px-3 py-1.5 text-[11px] text-slate-400">
                {list.cards.length} {list.cards.length === 1 ? "card" : "cards"}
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
            className={`kanban-scroll flex min-h-[2.5rem] flex-1 flex-col gap-2 overflow-y-auto rounded-lg p-0.5 transition-colors ${
              snapshot.isDraggingOver ? "bg-slate-200/75" : ""
            }`}
          >
            {list.cards.length === 0 && !snapshot.isDraggingOver && (
              <div className="rounded-lg border border-dashed border-slate-300/80 px-3 py-4 text-center text-xs text-slate-400">
                Drop a card here
              </div>
            )}

            {list.cards.map((card, index) => {
              const isSyncing = pendingCardIds.has(card.id);
              const isQueuedOffline = queuedCardIds.has(card.id);
              const dueBadge = card.dueDate ? formatDueBadge(card.dueDate) : null;
              const initials = card.assigneeEmail
                ? card.assigneeEmail[0].toUpperCase()
                : "U";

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
                      className={`group rounded-lg border bg-white p-2.5 text-slate-800 shadow-sm transition ${
                        isDragBlocked
                          ? "cursor-default"
                          : "cursor-grab active:cursor-grabbing"
                      } ${
                        dragSnapshot.isDragging
                          ? "rotate-2 border-indigo-400 shadow-xl ring-2 ring-indigo-500/30"
                          : "border-slate-200/80 hover:border-slate-300 hover:bg-gray-50"
                      } ${isSyncing ? "opacity-75" : ""}`}
                    >
                      {/* Colored label strips */}
                      <div className="mb-2 flex flex-wrap items-center justify-between gap-1">
                        <div className="flex flex-wrap gap-1.5">
                          {card.labels.length > 0 ? (
                            card.labels.map((lbl, idx) => (
                              <span
                                key={lbl}
                                title={lbl}
                                className={`h-2 w-8 rounded-full ${getLabelStripColor(
                                  lbl,
                                  idx
                                )}`}
                              />
                            ))
                          ) : (
                            <span
                              title="Task"
                              className="h-2 w-8 rounded-full bg-green-500"
                            />
                          )}
                        </div>
                        <span
                          title={`Version ${card.version}`}
                          className="font-mono text-[10px] text-slate-400"
                        >
                          v{card.version}
                        </span>
                      </div>

                      {/* Card Title */}
                      <button
                        type="button"
                        onClick={() => onSelectCard(card)}
                        className="w-full text-left text-sm font-medium leading-snug text-slate-800 hover:text-indigo-700"
                      >
                        {card.title}
                      </button>

                      {(card.isCompleted || card.priority || card.estimatedTime) && (
                        <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                          {card.isCompleted && (
                            <span className="rounded bg-emerald-100 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-700">
                              ✓ Completed
                            </span>
                          )}
                          {card.priority && (
                            <span
                              className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${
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
                          {card.estimatedTime && (
                            <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-600">
                              {card.estimatedTime}
                            </span>
                          )}
                        </div>
                      )}

                      {/* Card Footer Badges + Avatar */}
                      <div className="mt-2.5 flex items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2 text-slate-500">
                          {/* Due Date badge */}
                          <span
                            title={dueBadge ? `Due ${dueBadge.text}` : "No due date"}
                            className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium ${
                              dueBadge
                                ? dueBadge.className
                                : "text-slate-500"
                            }`}
                          >
                            <svg
                              className="h-3.5 w-3.5"
                              viewBox="0 0 24 24"
                              fill="none"
                              stroke="currentColor"
                              strokeWidth={2}
                            >
                              <circle cx="12" cy="12" r="10" />
                              <polyline points="12 6 12 12 16 14" />
                            </svg>
                            {dueBadge && <span>{dueBadge.text}</span>}
                          </span>

                          {/* Comments / Description indicator */}
                          <button
                            type="button"
                            onClick={() => onSelectCard(card)}
                            title={card.description ? "Has description & comments" : "Comments"}
                            className="inline-flex items-center gap-0.5 text-[11px] text-slate-500 hover:text-slate-700"
                          >
                            <svg
                              className="h-3.5 w-3.5"
                              viewBox="0 0 24 24"
                              fill="none"
                              stroke="currentColor"
                              strokeWidth={2}
                            >
                              <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
                            </svg>
                          </button>

                          {/* Attachment count indicator */}
                          <button
                            type="button"
                            onClick={() => onSelectCard(card)}
                            title={
                              (card.attachments?.length ?? 0) > 0
                                ? `${card.attachments?.length} attachment(s)`
                                : "Attachments"
                            }
                            className="inline-flex items-center gap-0.5 text-[11px] text-slate-500 hover:text-slate-700"
                          >
                            <svg
                              className="h-3.5 w-3.5"
                              viewBox="0 0 24 24"
                              fill="none"
                              stroke="currentColor"
                              strokeWidth={2}
                            >
                              <path d="m21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l8.57-8.57A4 4 0 1 1 18 8.84l-8.59 8.57a2 2 0 0 1-2.83-2.83l8.49-8.48" />
                            </svg>
                            {(card.attachments?.length ?? 0) > 0 && (
                              <span>{card.attachments?.length}</span>
                            )}
                          </button>

                          {/* Checklist placeholder icon */}
                          <span title="Checklist" className="inline-flex items-center text-slate-500">
                            <svg
                              className="h-3.5 w-3.5"
                              viewBox="0 0 24 24"
                              fill="none"
                              stroke="currentColor"
                              strokeWidth={2}
                            >
                              <rect x="3" y="5" width="6" height="6" rx="1" />
                              <path d="m3 17 2 2 4-4" />
                              <path d="M13 6h8" />
                              <path d="M13 12h8" />
                              <path d="M13 18h8" />
                            </svg>
                          </span>

                          {/* History button */}
                          <button
                            type="button"
                            onClick={() => onOpenHistory(card.id)}
                            title="Card history"
                            className="text-[11px] font-medium text-slate-400 hover:text-slate-700"
                          >
                            History
                          </button>
                        </div>

                        {/* Circular Avatar Placeholder (bottom right) */}
                        <span
                          title={
                            card.assigneeEmail
                              ? `Assigned to ${card.assigneeEmail}`
                              : "Unassigned"
                          }
                          className={`inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[11px] font-semibold ${
                            card.assigneeEmail
                              ? "bg-indigo-600 text-white"
                              : "bg-slate-200 text-slate-600"
                          }`}
                        >
                          {initials}
                        </span>
                      </div>

                      {/* Task Reactions Bar */}
                      <div className="mt-2 border-t border-slate-100 pt-1.5">
                        <ReactionBar
                          cardId={card.id}
                          currentUserId={currentUserId}
                          reactions={card.reactions ?? []}
                          onReactionsChanged={onReactionsChanged}
                        />
                      </div>

                      {isQueuedOffline ? (
                        <p className="mt-2 rounded bg-amber-50 px-2 py-0.5 text-[11px] font-medium text-amber-700">
                          Saved offline (queued)
                        </p>
                      ) : isSyncing ? (
                        <p className="mt-2 text-[11px] font-medium text-indigo-600">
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
        <div className="mt-2">
          {adding ? (
            <form onSubmit={(e) => void handleSubmit(e)} className="space-y-2">
              <textarea
                rows={2}
                value={newTitle}
                onChange={(e) => setNewTitle(e.target.value)}
                placeholder="Enter a title for this card..."
                autoFocus
                className="w-full resize-none rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-sm text-slate-800 shadow-xs focus:border-indigo-500 focus:outline-none"
              />
              <div className="flex items-center gap-1.5">
                <button
                  type="submit"
                  disabled={submitting || !newTitle.trim()}
                  className="rounded-md bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
                >
                  {submitting ? "Adding..." : "Add card"}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setAdding(false);
                    setNewTitle("");
                  }}
                  className="rounded-md px-2 py-1.5 text-xs font-medium text-slate-500 hover:bg-slate-200 hover:text-slate-700"
                >
                  ✕
                </button>
              </div>
            </form>
          ) : (
            <button
              type="button"
              onClick={() => setAdding(true)}
              className="w-full rounded-lg px-2.5 py-1.5 text-left text-sm font-medium text-slate-500 transition hover:bg-slate-200 hover:text-slate-700"
            >
              + Add a card
            </button>
          )}
        </div>
      )}
    </section>
  );
}
