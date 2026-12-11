import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { DragDropContext, type DropResult } from "@hello-pangea/dnd";
import { useBoardConnection } from "../hooks/useBoardConnection";
import { API_BASE_URL, socket } from "../socket";
import {
  buildCardUpdatePayload,
  enqueueOfflineAction,
  getOfflineQueue,
  type NewOfflineAction,
} from "../utils/offlineSync";
import { ActivitySidebar } from "./ActivitySidebar";
import { BoardFilterBar } from "./BoardFilterBar";
import { CardModal } from "./CardModal";
import { ConnectionBanner, ConnectionStatusPill } from "./ConnectionBanner";
import { ListColumn } from "./ListColumn";
import { NotificationBell } from "./NotificationBell";
import { WorkspaceMembersModal } from "./WorkspaceMembersModal";
import type {
  Board as BoardType,
  BoardFilters,
  BoardSyncEvent,
  Card,
  CardUpdateRejectedEvent,
  List,
  UnauthorizedActionEvent,
  WorkspaceSummary,
} from "../types/board";

const POSITION_STEP = 1024;

const DEFAULT_FILTERS: BoardFilters = {
  query: "",
  assigneeId: "all",
  label: "all",
  dueFilter: "all",
};

function parsePrefixedId(rawId: string, prefix: string): number {
  return Number(rawId.replace(prefix, ""));
}

function sortCards(cards: Card[]): Card[] {
  return [...cards].sort((a, b) => a.position - b.position || a.id - b.id);
}

function calculateNewPosition(prevCard?: Card, nextCard?: Card): number {
  if (!prevCard && !nextCard) return POSITION_STEP;
  if (!prevCard && nextCard) {
    return nextCard.position > 1
      ? nextCard.position / 2
      : nextCard.position - POSITION_STEP;
  }
  if (prevCard && !nextCard) return prevCard.position + POSITION_STEP;
  return (prevCard!.position + nextCard!.position) / 2;
}

function applyCardToBoard(
  board: BoardType,
  incomingCard: Card,
  ignoreStale: boolean
): BoardType {
  const existingCard = board.lists
    .flatMap((list) => list.cards)
    .find((card) => card.id === incomingCard.id);

  if (
    ignoreStale &&
    existingCard &&
    incomingCard.version < existingCard.version
  ) {
    return board;
  }

  const targetListExists = board.lists.some(
    (list) => list.id === incomingCard.listId
  );

  if (!existingCard && !targetListExists) {
    return board;
  }

  return {
    ...board,
    lists: board.lists.map((list) => {
      const withoutCard = list.cards.filter((c) => c.id !== incomingCard.id);
      if (list.id !== incomingCard.listId) {
        return { ...list, cards: withoutCard };
      }
      return {
        ...list,
        cards: sortCards([...withoutCard, incomingCard]),
      };
    }),
  };
}

function removeCardFromBoard(board: BoardType, cardId: number): BoardType {
  return {
    ...board,
    lists: board.lists.map((list) => ({
      ...list,
      cards: list.cards.filter((card) => card.id !== cardId),
    })),
  };
}

function matchesCardFilters(card: Card, filters: BoardFilters): boolean {
  const q = filters.query.trim().toLowerCase();
  if (q) {
    const inTitle = card.title.toLowerCase().includes(q);
    const inDesc = (card.description ?? "").toLowerCase().includes(q);
    if (!inTitle && !inDesc) return false;
  }

  if (filters.assigneeId === "unassigned" && card.assigneeId !== null) {
    return false;
  }
  if (
    typeof filters.assigneeId === "number" &&
    card.assigneeId !== filters.assigneeId
  ) {
    return false;
  }

  if (filters.label !== "all" && !card.labels.includes(filters.label)) {
    return false;
  }

  if (filters.dueFilter !== "all") {
    if (filters.dueFilter === "no_due_date") {
      if (card.dueDate !== null) return false;
    } else {
      if (card.dueDate === null) return false;
      const now = Date.now();
      const dueTime = new Date(card.dueDate).getTime();
      const sevenDaysMs = 7 * 24 * 60 * 60 * 1000;

      if (filters.dueFilter === "overdue" && dueTime >= now) return false;
      if (
        filters.dueFilter === "due_this_week" &&
        (dueTime < now || dueTime > now + sevenDaysMs)
      ) {
        return false;
      }
    }
  }

  return true;
}

interface BoardProps {
  boardId: number;
  userEmail: string;
  workspaces: WorkspaceSummary[];
  onSelectBoard: (boardId: number) => void;
  onAccessRevoked: (reason: string) => void;
  onSignOut: () => void;
}

export function Board({
  boardId,
  userEmail,
  workspaces,
  onSelectBoard,
  onAccessRevoked,
  onSignOut,
}: BoardProps) {
  const [board, setBoard] = useState<BoardType | null>(null);
  const [pendingCardIds, setPendingCardIds] = useState<Set<number>>(new Set());
  const [conflictNotices, setConflictNotices] = useState<string[]>([]);
  const [toast, setToast] = useState<string | null>(null);
  const [filters, setFilters] = useState<BoardFilters>(DEFAULT_FILTERS);
  const [isActivityOpen, setIsActivityOpen] = useState(false);
  const [historyCardId, setHistoryCardId] = useState<number | null>(null);
  const [selectedCardId, setSelectedCardId] = useState<number | null>(null);
  const [isMembersOpen, setIsMembersOpen] = useState(false);
  const [isUndoing, setIsUndoing] = useState(false);
  const [addingList, setAddingList] = useState(false);
  const [newListTitle, setNewListTitle] = useState("");

  const rollbackSnapshotsRef = useRef<Map<number, Card>>(new Map());
  const inFlightActionsRef = useRef<Map<number, NewOfflineAction>>(new Map());
  const toastTimerRef = useRef<number | null>(null);

  const showToast = useCallback((message: string) => {
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    setToast(message);
    toastTimerRef.current = window.setTimeout(() => {
      setToast(null);
    }, 3200);
  }, []);

  const { connectionStatus, queuedCount, refreshQueueCount } =
    useBoardConnection(true);

  const queuedCardIds = useMemo(() => {
    void queuedCount;
    return new Set(getOfflineQueue().map((item) => item.cardId));
  }, [queuedCount]);

  const loadBoard = useCallback(async () => {
    const token = localStorage.getItem("auth_token") ?? "";
    try {
      const resp = await fetch(`${API_BASE_URL}/api/boards/${boardId}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (resp.status === 401 || resp.status === 403) {
        onAccessRevoked("You no longer have access to this workspace.");
        return;
      }
      if (!resp.ok) return;

      const data: BoardType = await resp.json();
      let hydrated: BoardType = {
        ...data,
        lists: [...data.lists]
          .sort((a, b) => a.position - b.position || a.id - b.id)
          .map((list) => ({ ...list, cards: sortCards(list.cards) })),
      };

      const pendingOffline = getOfflineQueue();
      for (const queued of pendingOffline) {
        const current = hydrated.lists
          .flatMap((l) => l.cards)
          .find((c) => c.id === queued.cardId);

        if (current && current.version === queued.version) {
          hydrated = applyCardToBoard(
            hydrated,
            {
              ...current,
              listId: queued.listId,
              position: queued.position,
              ...(queued.title !== undefined ? { title: queued.title } : {}),
              ...(queued.description !== undefined
                ? { description: queued.description }
                : {}),
              ...(queued.assigneeId !== undefined
                ? { assigneeId: queued.assigneeId }
                : {}),
              ...(queued.labels !== undefined ? { labels: queued.labels } : {}),
              ...(queued.dueDate !== undefined
                ? { dueDate: queued.dueDate }
                : {}),
            },
            false
          );
        }
      }

      setBoard(hydrated);
    } catch (err) {
      console.error("[Board] Failed to load board:", err);
    }
  }, [boardId, onAccessRevoked]);

  useEffect(() => {
    void loadBoard();
  }, [loadBoard]);

  useEffect(() => {
    const handleBoardSync = (data: BoardSyncEvent) => {
      const serverCard = data.card;
      setBoard((prev) =>
        prev ? applyCardToBoard(prev, serverCard, true) : prev
      );

      inFlightActionsRef.current.delete(serverCard.id);
      rollbackSnapshotsRef.current.delete(serverCard.id);
      setPendingCardIds((prev) => {
        const next = new Set(prev);
        next.delete(serverCard.id);
        return next;
      });
    };

    const handleCardDeleted = (data: { boardId: number; cardId: number }) => {
      if (data.boardId !== boardId) return;
      setBoard((prev) =>
        prev ? removeCardFromBoard(prev, data.cardId) : prev
      );
      setSelectedCardId((prev) => (prev === data.cardId ? null : prev));
    };

    const handleListCreated = (data: { boardId: number; list: List }) => {
      if (data.boardId !== boardId) return;
      setBoard((prev) => {
        if (!prev) return prev;
        if (prev.lists.some((l) => l.id === data.list.id)) return prev;
        return {
          ...prev,
          lists: [...prev.lists, data.list].sort(
            (a, b) => a.position - b.position || a.id - b.id
          ),
        };
      });
    };

    const handleCardRejected = (data: CardUpdateRejectedEvent) => {
      const targetId = data.cardId;

      if (targetId !== undefined) {
        inFlightActionsRef.current.delete(targetId);

        if (data.reason === "card_not_found") {
          setBoard((prev) =>
            prev ? removeCardFromBoard(prev, targetId) : prev
          );
        } else if (data.latestCard) {
          const authoritative = data.latestCard;
          setBoard((prev) =>
            prev ? applyCardToBoard(prev, authoritative, false) : prev
          );
        } else {
          const snapshot = rollbackSnapshotsRef.current.get(targetId);
          if (snapshot) {
            setBoard((prev) =>
              prev ? applyCardToBoard(prev, snapshot, false) : prev
            );
          }
        }

        rollbackSnapshotsRef.current.delete(targetId);
        setPendingCardIds((prev) => {
          const next = new Set(prev);
          next.delete(targetId);
          return next;
        });
      }

      const notice =
        data.reason === "version_conflict" && data.latestCard
          ? `Sync conflict on "${data.latestCard.title}": someone else modified it first (now v${data.latestCard.version}). Your board was updated to the latest state.`
          : data.message;

      setConflictNotices((prev) =>
        prev.includes(notice) ? prev : [...prev, notice]
      );
    };

    const handleUnauthorized = (data: UnauthorizedActionEvent) => {
      if (data.cardId !== undefined) {
        inFlightActionsRef.current.delete(data.cardId);
        rollbackSnapshotsRef.current.delete(data.cardId);
        setPendingCardIds((prev) => {
          const next = new Set(prev);
          next.delete(data.cardId!);
          return next;
        });
      }

      if (data.latestCard) {
        const authoritative = data.latestCard;
        setBoard((prev) =>
          prev ? applyCardToBoard(prev, authoritative, false) : prev
        );
      }

      setConflictNotices((prev) =>
        prev.includes(data.message) ? prev : [...prev, data.message]
      );
    };

    const handleAccessRevoked = (data: { message: string }) => {
      onAccessRevoked(data.message);
    };

    const handleUndoSucceeded = (data: { card?: Card }) => {
      setIsUndoing(false);
      showToast(
        data.card
          ? `Undid last change on "${data.card.title}".`
          : "Undid last action."
      );
    };

    const handleUndoRejected = (data: {
      message: string;
      latestCard?: Card | null;
    }) => {
      setIsUndoing(false);
      if (data.latestCard) {
        const authoritative = data.latestCard;
        setBoard((prev) =>
          prev ? applyCardToBoard(prev, authoritative, false) : prev
        );
      }
      setConflictNotices((prev) =>
        prev.includes(data.message) ? prev : [...prev, data.message]
      );
    };

    const rescueInFlightOnDisconnect = () => {
      if (inFlightActionsRef.current.size === 0) return;

      for (const action of inFlightActionsRef.current.values()) {
        enqueueOfflineAction(action);
      }
      inFlightActionsRef.current.clear();
      setPendingCardIds(new Set());
      refreshQueueCount();
    };

    socket.on("board_sync", handleBoardSync);
    socket.on("card_deleted", handleCardDeleted);
    socket.on("list_created", handleListCreated);
    socket.on("card_update_rejected", handleCardRejected);
    socket.on("unauthorized_action", handleUnauthorized);
    socket.on("workspace_access_revoked", handleAccessRevoked);
    socket.on("undo_succeeded", handleUndoSucceeded);
    socket.on("undo_rejected", handleUndoRejected);
    socket.on("disconnect", rescueInFlightOnDisconnect);
    window.addEventListener("offline", rescueInFlightOnDisconnect);

    return () => {
      socket.off("board_sync", handleBoardSync);
      socket.off("card_deleted", handleCardDeleted);
      socket.off("list_created", handleListCreated);
      socket.off("card_update_rejected", handleCardRejected);
      socket.off("unauthorized_action", handleUnauthorized);
      socket.off("workspace_access_revoked", handleAccessRevoked);
      socket.off("undo_succeeded", handleUndoSucceeded);
      socket.off("undo_rejected", handleUndoRejected);
      socket.off("disconnect", rescueInFlightOnDisconnect);
      window.removeEventListener("offline", rescueInFlightOnDisconnect);
    };
  }, [boardId, onAccessRevoked, refreshQueueCount, showToast]);

  const isReadOnly = board?.currentUserRole === "Viewer";

  const handleUndoClick = useCallback(() => {
    if (!board || isReadOnly || !socket.connected || isUndoing) return;
    setIsUndoing(true);
    socket.emit("undo_last_action", { boardId: board.id });
  }, [board, isReadOnly, isUndoing]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isInput =
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable);
      if (isInput) return;

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z" && !e.shiftKey) {
        e.preventDefault();
        handleUndoClick();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [handleUndoClick]);

  const hasActiveFilters =
    filters.query.trim() !== "" ||
    filters.assigneeId !== "all" ||
    filters.label !== "all" ||
    filters.dueFilter !== "all";

  const dispatchCardUpdate = (
    card: Card,
    patch: Partial<
      Pick<
        NewOfflineAction,
        | "listId"
        | "position"
        | "title"
        | "description"
        | "assigneeId"
        | "labels"
        | "dueDate"
      >
    >
  ) => {
    if (isReadOnly) return;

    if (!rollbackSnapshotsRef.current.has(card.id)) {
      rollbackSnapshotsRef.current.set(card.id, card);
    }

    const nextAssigneeEmail =
      patch.assigneeId !== undefined
        ? (board?.members.find((m) => m.userId === patch.assigneeId)?.email ??
          null)
        : card.assigneeEmail;

    const optimisticCard: Card = {
      ...card,
      ...patch,
      assigneeEmail: nextAssigneeEmail,
    };

    setBoard((prev) =>
      prev ? applyCardToBoard(prev, optimisticCard, false) : prev
    );

    const actionPayload: NewOfflineAction = {
      cardId: card.id,
      listId: patch.listId ?? card.listId,
      position: patch.position ?? card.position,
      version: card.version,
      ...(patch.title !== undefined ? { title: patch.title } : {}),
      ...(patch.description !== undefined
        ? { description: patch.description }
        : {}),
      ...(patch.assigneeId !== undefined
        ? { assigneeId: patch.assigneeId }
        : {}),
      ...(patch.labels !== undefined ? { labels: patch.labels } : {}),
      ...(patch.dueDate !== undefined ? { dueDate: patch.dueDate } : {}),
    };

    if (!socket.connected || !navigator.onLine) {
      enqueueOfflineAction(actionPayload);
      refreshQueueCount();
      showToast("Saved change offline — will sync when reconnected.");
      return;
    }

    inFlightActionsRef.current.set(card.id, actionPayload);
    setPendingCardIds((prev) => new Set(prev).add(card.id));
    socket.emit("card_update", buildCardUpdatePayload(actionPayload));
  };

  const onDragEnd = (result: DropResult) => {
    if (isReadOnly || hasActiveFilters || !board) return;

    const { source, destination, draggableId } = result;
    if (!destination) return;
    if (
      destination.droppableId === source.droppableId &&
      destination.index === source.index
    ) {
      return;
    }

    const sourceListId = parsePrefixedId(source.droppableId, "list-");
    const destListId = parsePrefixedId(destination.droppableId, "list-");
    const cardId = parsePrefixedId(draggableId, "card-");

    const sourceList = board.lists.find((l) => l.id === sourceListId);
    const destList = board.lists.find((l) => l.id === destListId);
    if (!sourceList || !destList) return;

    const draggedCard = sourceList.cards.find((c) => c.id === cardId);
    if (!draggedCard) return;

    const sourceCardsRemaining = sourceList.cards.filter(
      (c) => c.id !== draggedCard.id
    );
    const destCardsRemaining =
      sourceListId === destListId ? sourceCardsRemaining : destList.cards;

    const newPosition = calculateNewPosition(
      destCardsRemaining[destination.index - 1],
      destCardsRemaining[destination.index]
    );

    dispatchCardUpdate(draggedCard, {
      listId: destListId,
      position: newPosition,
    });
  };

  const handleAddCard = async (listId: number, title: string) => {
    const token = localStorage.getItem("auth_token") ?? "";
    const resp = await fetch(`${API_BASE_URL}/api/lists/${listId}/cards`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ title }),
    });
    const data = await resp.json();
    if (!resp.ok) {
      setConflictNotices((prev) => [
        ...prev,
        data.error ?? "Failed to create card.",
      ]);
      return;
    }
    if (data.card) {
      setBoard((prev) =>
        prev ? applyCardToBoard(prev, data.card, true) : prev
      );
      showToast(`Created "${data.card.title}".`);
    }
  };

  const handleDeleteCard = async (cardId: number) => {
    const token = localStorage.getItem("auth_token") ?? "";
    const resp = await fetch(`${API_BASE_URL}/api/cards/${cardId}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${token}` },
    });
    const data = await resp.json();
    if (!resp.ok) {
      setConflictNotices((prev) => [
        ...prev,
        data.error ?? "Failed to delete card.",
      ]);
      return;
    }
    setBoard((prev) => (prev ? removeCardFromBoard(prev, cardId) : prev));
    showToast("Card deleted.");
  };

  const handleAddList = async (e: FormEvent) => {
    e.preventDefault();
    const trimmed = newListTitle.trim();
    if (!trimmed || !board || isReadOnly) return;

    const token = localStorage.getItem("auth_token") ?? "";
    const resp = await fetch(`${API_BASE_URL}/api/boards/${board.id}/lists`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ title: trimmed }),
    });
    const data = await resp.json();
    if (!resp.ok) {
      setConflictNotices((prev) => [
        ...prev,
        data.error ?? "Failed to create list.",
      ]);
      return;
    }
    if (data.list) {
      setBoard((prev) => {
        if (!prev || prev.lists.some((l) => l.id === data.list.id)) return prev;
        return { ...prev, lists: [...prev.lists, data.list] };
      });
      setNewListTitle("");
      setAddingList(false);
      showToast(`Added column "${data.list.title}".`);
    }
  };

  const { availableLabels, filteredLists, totalCards, visibleCards } =
    useMemo(() => {
      if (!board) {
        return {
          availableLabels: [],
          filteredLists: [],
          totalCards: 0,
          visibleCards: 0,
        };
      }

      const labelSet = new Set<string>();
      let total = 0;
      let visible = 0;

      const mapped = board.lists.map((lst) => {
        total += lst.cards.length;
        lst.cards.forEach((c) => c.labels.forEach((l) => labelSet.add(l)));
        const matched = lst.cards.filter((card) =>
          matchesCardFilters(card, filters)
        );
        visible += matched.length;
        return { ...lst, cards: matched };
      });

      return {
        availableLabels: Array.from(labelSet).sort(),
        filteredLists: mapped,
        totalCards: total,
        visibleCards: visible,
      };
    }, [board, filters]);

  const selectedCard = useMemo(() => {
    if (!board || selectedCardId === null) return null;
    return (
      board.lists
        .flatMap((l) => l.cards)
        .find((c) => c.id === selectedCardId) ?? null
    );
  }, [board, selectedCardId]);

  if (!board) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#F9F9F9] text-sm text-zinc-500">
        Loading workspace board...
      </div>
    );
  }

  return (
    <div className="flex min-h-screen flex-col bg-[#F9F9F9] text-zinc-900">
      <header className="relative z-30 flex flex-wrap items-center justify-between gap-4 border-b border-zinc-200 bg-white px-6 py-3">
        <div className="flex flex-wrap items-center gap-4">
          <div>
            <h1 className="text-base font-semibold tracking-tight text-zinc-900">
              {board.title}
            </h1>
            <p className="text-xs text-zinc-500">
              {userEmail} ·{" "}
              <span className="font-medium text-zinc-700">
                {board.currentUserRole}
              </span>
            </p>
          </div>

          {workspaces.length > 0 && (
            <select
              aria-label="Switch board"
              value={board.id}
              onChange={(e) => onSelectBoard(Number(e.target.value))}
              className="rounded-md border border-zinc-200 bg-zinc-50 px-2.5 py-1 text-xs font-medium text-zinc-700 transition hover:border-zinc-300 focus:border-zinc-900 focus:outline-none"
            >
              {workspaces.flatMap((ws) =>
                ws.boards.map((b) => (
                  <option key={b.id} value={b.id}>
                    {ws.name} — {b.title} ({ws.role})
                  </option>
                ))
              )}
            </select>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {isReadOnly && (
            <span className="mr-1 rounded-md bg-zinc-100 px-2 py-1 text-xs font-medium text-zinc-500">
              Read-only
            </span>
          )}

          {!isReadOnly && (
            <button
              type="button"
              onClick={handleUndoClick}
              disabled={isUndoing || connectionStatus !== "online"}
              title="Undo your last action (Ctrl+Z)"
              className="rounded-md px-2.5 py-1.5 text-xs font-medium text-zinc-600 transition hover:bg-zinc-100 hover:text-zinc-900 disabled:cursor-not-allowed disabled:opacity-40"
            >
              {isUndoing ? "Undoing..." : "Undo"}
            </button>
          )}

          <button
            type="button"
            onClick={() => setIsMembersOpen(true)}
            className="rounded-md px-2.5 py-1.5 text-xs font-medium text-zinc-600 transition hover:bg-zinc-100 hover:text-zinc-900"
          >
            Members ({board.members.length})
          </button>

          <button
            type="button"
            onClick={() => {
              setHistoryCardId(null);
              setIsActivityOpen((prev) => !prev);
            }}
            className={`rounded-md px-2.5 py-1.5 text-xs font-medium transition ${
              isActivityOpen
                ? "bg-zinc-100 text-zinc-900"
                : "text-zinc-600 hover:bg-zinc-100 hover:text-zinc-900"
            }`}
          >
            Activity
          </button>

          <NotificationBell />

          <div className="mx-1 h-4 w-px bg-zinc-200" />

          <ConnectionStatusPill
            status={connectionStatus}
            queuedCount={queuedCount}
          />

          <button
            type="button"
            onClick={onSignOut}
            className="rounded-md px-2.5 py-1.5 text-xs font-medium text-zinc-500 transition hover:bg-zinc-100 hover:text-zinc-900"
          >
            Sign out
          </button>
        </div>
      </header>

      <BoardFilterBar
        filters={filters}
        members={board.members}
        availableLabels={availableLabels}
        totalCards={totalCards}
        visibleCards={visibleCards}
        onChange={setFilters}
        onClear={() => setFilters(DEFAULT_FILTERS)}
        hasActiveFilters={hasActiveFilters}
      />

      <ConnectionBanner status={connectionStatus} queuedCount={queuedCount} />

      {conflictNotices.map((notice) => (
        <div
          key={notice}
          role="alert"
          className="mx-6 mt-3 flex items-center justify-between gap-4 rounded-md border border-amber-200 bg-amber-50 px-3.5 py-2 text-xs text-amber-900"
        >
          <span>{notice}</span>
          <button
            type="button"
            onClick={() =>
              setConflictNotices((prev) =>
                prev.filter((item) => item !== notice)
              )
            }
            className="rounded px-2 py-0.5 text-xs font-medium text-amber-800 hover:bg-amber-100"
          >
            Dismiss
          </button>
        </div>
      ))}

      <div className="flex flex-1 overflow-hidden">
        <main className="kanban-scroll flex flex-1 items-start gap-4 overflow-x-auto p-6">
          <DragDropContext onDragEnd={onDragEnd}>
            {filteredLists.map((list) => (
              <ListColumn
                key={list.id}
                list={list}
                isReadOnly={isReadOnly}
                isDragBlocked={isReadOnly || hasActiveFilters}
                pendingCardIds={pendingCardIds}
                queuedCardIds={queuedCardIds}
                onAddCard={handleAddCard}
                onSelectCard={(card) => setSelectedCardId(card.id)}
                onOpenHistory={(cardId) => {
                  setHistoryCardId(cardId);
                  setIsActivityOpen(true);
                }}
              />
            ))}
          </DragDropContext>

          {!isReadOnly && (
            <div className="w-72 shrink-0">
              {addingList ? (
                <form
                  onSubmit={(e) => void handleAddList(e)}
                  className="rounded-lg border border-zinc-200 bg-white p-3"
                >
                  <input
                    type="text"
                    value={newListTitle}
                    onChange={(e) => setNewListTitle(e.target.value)}
                    placeholder="Column title..."
                    autoFocus
                    className="w-full rounded-md border border-zinc-200 bg-white px-2.5 py-1.5 text-xs text-zinc-900 placeholder-zinc-400 focus:border-zinc-900 focus:outline-none"
                  />
                  <div className="mt-2 flex items-center gap-1.5">
                    <button
                      type="submit"
                      disabled={!newListTitle.trim()}
                      className="rounded-md bg-zinc-950 px-3 py-1.5 text-xs font-medium text-white hover:bg-zinc-800 disabled:opacity-50"
                    >
                      Add list
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setAddingList(false);
                        setNewListTitle("");
                      }}
                      className="rounded-md px-2.5 py-1.5 text-xs text-zinc-500 hover:bg-zinc-100 hover:text-zinc-800"
                    >
                      Cancel
                    </button>
                  </div>
                </form>
              ) : (
                <button
                  type="button"
                  onClick={() => setAddingList(true)}
                  className="w-full rounded-lg border border-dashed border-zinc-300 bg-white/60 px-3.5 py-2.5 text-left text-xs font-medium text-zinc-500 transition hover:border-zinc-400 hover:bg-white hover:text-zinc-800"
                >
                  + Add list
                </button>
              )}
            </div>
          )}
        </main>

        <ActivitySidebar
          boardId={board.id}
          selectedCardId={historyCardId}
          onClearCardFilter={() => setHistoryCardId(null)}
          isOpen={isActivityOpen}
          onClose={() => setIsActivityOpen(false)}
        />
      </div>

      {selectedCard && (
        <CardModal
          card={selectedCard}
          members={board.members}
          isReadOnly={isReadOnly}
          onClose={() => setSelectedCardId(null)}
          onSave={dispatchCardUpdate}
          onDelete={handleDeleteCard}
        />
      )}

      {isMembersOpen && (
        <WorkspaceMembersModal
          workspaceId={board.workspaceId}
          currentUserRole={board.currentUserRole}
          members={board.members}
          onClose={() => setIsMembersOpen(false)}
          onMembersChanged={(msg) => {
            if (msg) showToast(msg);
            void loadBoard();
          }}
        />
      )}

      {toast && (
        <div
          role="status"
          className="fixed right-5 bottom-5 z-50 rounded-md border border-zinc-200 bg-zinc-950 px-3.5 py-2 text-xs font-medium text-white shadow-lg"
        >
          {toast}
        </div>
      )}
    </div>
  );
}
