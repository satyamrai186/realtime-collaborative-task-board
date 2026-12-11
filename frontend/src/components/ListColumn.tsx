import { useState, type FormEvent } from "react";
import { Draggable, Droppable } from "@hello-pangea/dnd";
import type { Card, List } from "../types/board";

interface ListColumnProps {
  list: List;
  isReadOnly: boolean;
  isDragBlocked: boolean;
  pendingCardIds: Set<number>;
  queuedCardIds: Set<number>;
  onAddCard: (listId: number, title: string) => Promise<void>;
  onSelectCard: (card: Card) => void;
  onOpenHistory: (cardId: number) => void;
}

const LABEL_STYLES: Record<string, string> = {
  urgent: "bg-red-50 text-red-700 border-red-200/80",
  security: "bg-red-50 text-red-700 border-red-200/80",
  backend: "bg-zinc-100 text-zinc-700 border-zinc-200",
  infra: "bg-amber-50 text-amber-800 border-amber-200/80",
  frontend: "bg-zinc-100 text-zinc-700 border-zinc-200",
  feature: "bg-zinc-100 text-zinc-700 border-zinc-200",
  realtime: "bg-emerald-50 text-emerald-700 border-emerald-200/80",
};

function labelBadgeClass(label: string): string {
  return (
    LABEL_STYLES[label.trim().toLowerCase()] ??
    "bg-zinc-100 text-zinc-700 border-zinc-200"
  );
}

function columnDotClass(title: string): string {
  const lower = title.toLowerCase();
  if (lower.includes("done") || lower.includes("complete")) return "bg-emerald-500";
  if (lower.includes("progress") || lower.includes("doing")) return "bg-amber-500";
  if (lower.includes("to do") || lower.includes("todo")) return "bg-zinc-400";
  return "bg-zinc-500";
}

function formatDueBadge(iso: string): { text: string; className: string } {
  const due = new Date(iso).getTime();
  const diffHours = (due - Date.now()) / (1000 * 60 * 60);

  if (diffHours < 0) {
    return {
      text: `Overdue · ${new Date(iso).toLocaleDateString(undefined, {
        month: "short",
        day: "numeric",
      })}`,
      className: "text-red-600 bg-red-50",
    };
  }
  if (diffHours <= 24) {
    return {
      text: "Due <24h",
      className: "text-amber-700 bg-amber-50",
    };
  }
  return {
    text: new Date(iso).toLocaleDateString(undefined, {
      month: "short",
      day: "numeric",
    }),
    className: "text-zinc-500 bg-zinc-100",
  };
}

export function ListColumn({
  list,
  isReadOnly,
  isDragBlocked,
  pendingCardIds,
  queuedCardIds,
  onAddCard,
  onSelectCard,
  onOpenHistory,
}: ListColumnProps) {
  const [adding, setAdding] = useState(false);
  const [newTitle, setNewTitle] = useState("");
  const [submitting, setSubmitting] = useState(false);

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
    <section className="flex max-h-[calc(100vh-12rem)] w-80 shrink-0 flex-col self-start rounded-lg border border-zinc-200 bg-white p-2.5">
      <header className="mb-2 flex items-center justify-between px-1.5 py-1">
        <div className="flex items-center gap-2">
          <span
            className={`h-2 w-2 rounded-full ${columnDotClass(list.title)}`}
          />
          <h2 className="text-sm font-semibold text-zinc-800">{list.title}</h2>
        </div>
        <span className="text-xs font-medium text-zinc-400">
          {list.cards.length}
        </span>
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
            className={`kanban-scroll flex min-h-[3rem] flex-1 flex-col gap-2 overflow-y-auto rounded-md p-0.5 transition-colors ${
              snapshot.isDraggingOver ? "bg-zinc-100/90" : ""
            }`}
          >
            {list.cards.length === 0 && !snapshot.isDraggingOver && (
              <div className="rounded-md border border-dashed border-zinc-200 px-3 py-4 text-center text-xs text-zinc-400">
                No cards
              </div>
            )}

            {list.cards.map((card, index) => {
              const isSyncing = pendingCardIds.has(card.id);
              const isQueuedOffline = queuedCardIds.has(card.id);
              const dueBadge = card.dueDate ? formatDueBadge(card.dueDate) : null;
              const initials = card.assigneeEmail
                ? card.assigneeEmail[0].toUpperCase()
                : null;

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
                      className={`group rounded-md border bg-white p-2.5 text-zinc-900 shadow-sm transition ${
                        isDragBlocked
                          ? "cursor-default"
                          : "cursor-grab active:cursor-grabbing"
                      } ${
                        dragSnapshot.isDragging
                          ? "border-zinc-400 shadow-md ring-2 ring-zinc-900/10"
                          : "border-zinc-200 hover:border-zinc-300"
                      } ${isSyncing ? "opacity-70" : ""}`}
                    >
                      {card.labels.length > 0 && (
                        <div className="mb-1.5 flex flex-wrap gap-1">
                          {card.labels.map((lbl) => (
                            <span
                              key={lbl}
                              className={`rounded border px-1.5 py-0.5 text-[10px] font-medium ${labelBadgeClass(
                                lbl
                              )}`}
                            >
                              {lbl}
                            </span>
                          ))}
                        </div>
                      )}

                      <div className="flex items-start justify-between gap-2">
                        <button
                          type="button"
                          onClick={() => onSelectCard(card)}
                          className="text-left text-[13px] font-medium leading-snug text-zinc-900 hover:text-zinc-600"
                        >
                          {card.title}
                        </button>
                        <span
                          title={`Sync version ${card.version}`}
                          className="shrink-0 font-mono text-[10px] text-zinc-400"
                        >
                          v{card.version}
                        </span>
                      </div>

                      {card.description && (
                        <p className="mt-1 line-clamp-2 text-xs leading-relaxed text-zinc-500">
                          {card.description}
                        </p>
                      )}

                      <div className="mt-2 flex flex-wrap items-center justify-between gap-2 pt-1 text-[11px]">
                        <div className="flex flex-wrap items-center gap-1.5">
                          {card.assigneeEmail && initials && (
                            <span
                              title={`Assigned to ${card.assigneeEmail}`}
                              className="inline-flex items-center gap-1 text-zinc-600"
                            >
                              <span className="inline-flex h-4 w-4 items-center justify-center rounded-full bg-zinc-200 text-[10px] font-semibold text-zinc-700">
                                {initials}
                              </span>
                              <span className="text-[11px]">
                                {card.assigneeEmail.split("@")[0]}
                              </span>
                            </span>
                          )}
                          {dueBadge && (
                            <span
                              className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${dueBadge.className}`}
                            >
                              {dueBadge.text}
                            </span>
                          )}
                        </div>

                        <div className="ml-auto flex items-center gap-2.5">
                          <button
                            type="button"
                            onClick={() => onOpenHistory(card.id)}
                            className="text-zinc-400 transition hover:text-zinc-800"
                          >
                            History
                          </button>
                          <button
                            type="button"
                            onClick={() => onSelectCard(card)}
                            className="text-zinc-400 transition hover:text-zinc-800"
                          >
                            {isReadOnly ? "View" : "Edit"}
                          </button>
                        </div>
                      </div>

                      {isQueuedOffline ? (
                        <p className="mt-1.5 rounded bg-amber-50 px-1.5 py-0.5 text-[10px] font-medium text-amber-700">
                          Saved offline (queued)
                        </p>
                      ) : isSyncing ? (
                        <p className="mt-1.5 text-[10px] font-medium text-zinc-500">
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
              <input
                type="text"
                value={newTitle}
                onChange={(e) => setNewTitle(e.target.value)}
                placeholder="Card title..."
                autoFocus
                className="w-full rounded-md border border-zinc-200 bg-white px-2.5 py-1.5 text-xs text-zinc-900 placeholder-zinc-400 focus:border-zinc-900 focus:outline-none"
              />
              <div className="flex items-center gap-1.5">
                <button
                  type="submit"
                  disabled={submitting || !newTitle.trim()}
                  className="rounded-md bg-zinc-950 px-2.5 py-1 text-xs font-medium text-white hover:bg-zinc-800 disabled:opacity-50"
                >
                  {submitting ? "Adding..." : "Add"}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setAdding(false);
                    setNewTitle("");
                  }}
                  className="rounded-md px-2 py-1 text-xs text-zinc-500 hover:bg-zinc-100 hover:text-zinc-800"
                >
                  Cancel
                </button>
              </div>
            </form>
          ) : (
            <button
              type="button"
              onClick={() => setAdding(true)}
              className="w-full rounded-md px-2 py-1.5 text-left text-xs font-medium text-zinc-500 transition hover:bg-zinc-100 hover:text-zinc-800"
            >
              + Add card
            </button>
          )}
        </div>
      )}
    </section>
  );
}
