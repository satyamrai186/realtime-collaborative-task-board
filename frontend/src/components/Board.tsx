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
import { AITaskGeneratorModal } from "./AITaskGeneratorModal";
import { BoardFilterBar } from "./BoardFilterBar";
import { CardModal } from "./CardModal";
import { ChatDrawer } from "./ChatDrawer";
import { ConnectionBanner, ConnectionStatusPill } from "./ConnectionBanner";
import { LeaderboardModal } from "./LeaderboardModal";
import { ListColumn } from "./ListColumn";
import { MeetingModal } from "./MeetingModal";
import { NotificationBell } from "./NotificationBell";
import { WorkspaceMembersModal } from "./WorkspaceMembersModal";
import type {
  Board as BoardType,
  BoardFilters,
  BoardSyncEvent,
  Card,
  CardUpdateRejectedEvent,
  List,
  TaskReactionGroup,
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

function parsePrefixedId(rawId: string, prefix: string): string {
  return rawId.startsWith(prefix) ? rawId.slice(prefix.length) : rawId;
}

function sortCards(cards: Card[]): Card[] {
  return [...cards].sort(
    (a, b) => a.position - b.position || a.id.localeCompare(b.id)
  );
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

function removeCardFromBoard(board: BoardType, cardId: string): BoardType {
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
    filters.assigneeId !== "all" &&
    filters.assigneeId !== "unassigned" &&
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
  boardId: string;
  userId: string;
  userEmail: string;
  userName?: string;
  workspaces: WorkspaceSummary[];
  initialMeetingInviteCode?: string | null;
  onConsumeMeetingInvite?: () => void;
  onSelectBoard: (boardId: string) => void;
  onAccessRevoked: (reason: string) => void;
  onSignOut: () => void;
}

export function Board({
  boardId,
  userId,
  userEmail,
  userName,
  workspaces,
  initialMeetingInviteCode,
  onConsumeMeetingInvite,
  onSelectBoard,
  onAccessRevoked,
  onSignOut,
}: BoardProps) {
  const [board, setBoard] = useState<BoardType | null>(null);
  const [pendingCardIds, setPendingCardIds] = useState<Set<string>>(new Set());
  const [conflictNotices, setConflictNotices] = useState<string[]>([]);
  const [toast, setToast] = useState<string | null>(null);
  const [filters, setFilters] = useState<BoardFilters>(DEFAULT_FILTERS);
  const [isActivityOpen, setIsActivityOpen] = useState(false);
  const [historyCardId, setHistoryCardId] = useState<string | null>(null);
  const [selectedCardId, setSelectedCardId] = useState<string | null>(null);
  const [isMembersOpen, setIsMembersOpen] = useState(false);
  const [isAIGeneratorOpen, setIsAIGeneratorOpen] = useState(false);
  const [isChatOpen, setIsChatOpen] = useState(false);
  const [unreadChatCount, setUnreadChatCount] = useState(0);
  const [isMeetingOpen, setIsMeetingOpen] = useState(Boolean(initialMeetingInviteCode));
  const [isLeaderboardOpen, setIsLeaderboardOpen] = useState(false);
  const [isUndoing, setIsUndoing] = useState(false);
  const [addingList, setAddingList] = useState(false);
  const [newListTitle, setNewListTitle] = useState("");

  const rollbackSnapshotsRef = useRef<Map<string, Card>>(new Map());
  const inFlightActionsRef = useRef<Map<string, NewOfflineAction>>(new Map());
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
          .sort((a, b) => a.position - b.position || a.id.localeCompare(b.id))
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
              ...(queued.isCompleted !== undefined
                ? { isCompleted: queued.isCompleted }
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

    const handleCardDeleted = (data: { boardId: string; cardId: string }) => {
      if (data.boardId !== boardId) return;
      setBoard((prev) =>
        prev ? removeCardFromBoard(prev, data.cardId) : prev
      );
      setSelectedCardId((prev) => (prev === data.cardId ? null : prev));
    };

    const handleListCreated = (data: { boardId: string; list: List }) => {
      if (data.boardId !== boardId) return;
      setBoard((prev) => {
        if (!prev) return prev;
        if (prev.lists.some((l) => l.id === data.list.id)) return prev;
        return {
          ...prev,
          lists: [...prev.lists, data.list].sort(
            (a, b) => a.position - b.position || a.id.localeCompare(b.id)
          ),
        };
      });
    };

    const handleReactionsUpdated = (data: {
      boardId: string;
      cardId: string;
      reactions: TaskReactionGroup[];
    }) => {
      if (data.boardId !== boardId) return;
      setBoard((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          lists: prev.lists.map((lst) => ({
            ...lst,
            cards: lst.cards.map((c) =>
              c.id === data.cardId ? { ...c, reactions: data.reactions } : c
            ),
          })),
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
    socket.on("card_reactions_updated", handleReactionsUpdated);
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
      socket.off("card_reactions_updated", handleReactionsUpdated);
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
        | "priority"
        | "estimatedTime"
        | "category"
        | "requiredSkills"
        | "dependencies"
        | "isCompleted"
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
      ...(patch.priority !== undefined ? { priority: patch.priority } : {}),
      ...(patch.estimatedTime !== undefined
        ? { estimatedTime: patch.estimatedTime }
        : {}),
      ...(patch.category !== undefined ? { category: patch.category } : {}),
      ...(patch.requiredSkills !== undefined
        ? { requiredSkills: patch.requiredSkills }
        : {}),
      ...(patch.dependencies !== undefined
        ? { dependencies: patch.dependencies }
        : {}),
      ...(patch.isCompleted !== undefined
        ? { isCompleted: patch.isCompleted }
        : {}),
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

  const handleAddCard = async (listId: string, title: string) => {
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

  const handleDeleteCard = async (cardId: string) => {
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
      showToast(`Added list "${data.list.title}".`);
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

  const updateCardReactions = useCallback(
    (cardId: string, reactions: TaskReactionGroup[]) => {
      setBoard((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          lists: prev.lists.map((lst) => ({
            ...lst,
            cards: lst.cards.map((c) =>
              c.id === cardId ? { ...c, reactions } : c
            ),
          })),
        };
      });
    },
    []
  );

  useEffect(() => {
    if (initialMeetingInviteCode) {
      setIsMeetingOpen(true);
    }
  }, [initialMeetingInviteCode]);

  if (!board) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-gradient-to-br from-indigo-600 via-purple-600 to-pink-500 text-sm font-medium text-white">
        Loading workspace board...
      </div>
    );
  }

  return (
    <div className="flex min-h-screen flex-col bg-gradient-to-br from-indigo-600 via-purple-600 to-pink-500 text-white">
      <header className="relative z-30 flex flex-wrap items-center justify-between gap-4 border-b border-white/15 bg-black/20 px-5 py-3 backdrop-blur-sm">
        <div className="flex flex-wrap items-center gap-3.5">
          <div>
            <h1 className="text-lg font-bold tracking-tight text-white">
              {board.title}
            </h1>
            <p className="text-[11px] text-white/80">
              {userEmail} · <span className="font-semibold text-white">{board.currentUserRole}</span>
            </p>
          </div>

          {workspaces.length > 0 && (
            <select
              aria-label="Switch board"
              value={board.id}
              onChange={(e) => onSelectBoard(e.target.value)}
              className="rounded-md border border-white/25 bg-white/15 px-2.5 py-1 text-xs font-medium text-white transition hover:bg-white/25 focus:outline-none [&>option]:text-slate-900"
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
            <span className="rounded-md bg-white/20 px-2.5 py-1 text-xs font-medium text-white">
              Viewer (Read-only)
            </span>
          )}

          {!isReadOnly && (
            <button
              type="button"
              onClick={() => setIsAIGeneratorOpen(true)}
              className="flex items-center gap-1.5 rounded-md bg-white/20 px-3 py-1.5 text-xs font-semibold text-white shadow-xs transition hover:bg-white/30"
            >
              <svg
                className="h-3.5 w-3.5 text-amber-200"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth={2}
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="m12 3-1.912 5.813a2 2 0 0 1-1.275 1.275L3 12l5.813 1.912a2 2 0 0 1 1.275 1.275L12 21l1.912-5.813a2 2 0 0 1 1.275-1.275L21 12l-5.813-1.912a2 2 0 0 1-1.275-1.275L12 3Z" />
              </svg>
              <span>AI Task Generator</span>
            </button>
          )}

          {!isReadOnly && (
            <button
              type="button"
              onClick={handleUndoClick}
              disabled={isUndoing || connectionStatus !== "online"}
              title="Undo your last action (Ctrl+Z)"
              className="rounded-md px-2.5 py-1.5 text-xs font-medium text-white transition hover:bg-white/20 disabled:cursor-not-allowed disabled:opacity-45"
            >
              {isUndoing ? "Undoing..." : "Undo"}
            </button>
          )}

          <button
            type="button"
            onClick={() => setIsChatOpen(true)}
            className={`relative flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium text-white transition ${
              isChatOpen ? "bg-white/25" : "hover:bg-white/20"
            }`}
          >
            <span>💬 Team Chat</span>
            {unreadChatCount > 0 && (
              <span className="rounded-full bg-rose-500 px-1.5 py-0.5 text-[10px] font-bold leading-none text-white">
                {unreadChatCount}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={() => setIsMeetingOpen(true)}
            className={`flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-semibold text-white transition ${
              isMeetingOpen ? "bg-emerald-500/40" : "bg-emerald-500/25 hover:bg-emerald-500/40"
            }`}
          >
            <span>📹 Start Meeting</span>
          </button>

          <button
            type="button"
            onClick={() => setIsLeaderboardOpen(true)}
            className={`rounded-md px-2.5 py-1.5 text-xs font-medium text-white transition ${
              isLeaderboardOpen ? "bg-white/25" : "hover:bg-white/20"
            }`}
          >
            🏆 Leaderboard
          </button>

          <button
            type="button"
            onClick={() => setIsMembersOpen(true)}
            className="rounded-md px-2.5 py-1.5 text-xs font-medium text-white transition hover:bg-white/20"
          >
            Members ({board.members.length})
          </button>

          <button
            type="button"
            onClick={() => {
              setHistoryCardId(null);
              setIsActivityOpen((prev) => !prev);
            }}
            className={`rounded-md px-2.5 py-1.5 text-xs font-medium text-white transition ${
              isActivityOpen ? "bg-white/25" : "hover:bg-white/20"
            }`}
          >
            Activity
          </button>

          <NotificationBell />

          <div className="mx-1 h-4 w-px bg-white/25" />

          <ConnectionStatusPill
            status={connectionStatus}
            queuedCount={queuedCount}
          />

          <button
            type="button"
            onClick={onSignOut}
            className="rounded-md px-2.5 py-1.5 text-xs font-medium text-white/90 transition hover:bg-white/20 hover:text-white"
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
          className="mx-6 mt-3 flex items-center justify-between gap-4 rounded-lg border border-amber-300/50 bg-amber-950/60 px-4 py-2 text-xs text-amber-100 backdrop-blur-sm"
        >
          <span>{notice}</span>
          <button
            type="button"
            onClick={() =>
              setConflictNotices((prev) =>
                prev.filter((item) => item !== notice)
              )
            }
            className="rounded px-2 py-0.5 text-xs font-semibold text-amber-200 hover:bg-white/15"
          >
            Dismiss
          </button>
        </div>
      ))}

      <div className="flex flex-1 overflow-hidden">
        <main className="kanban-scroll flex flex-1 items-start gap-4 overflow-x-auto p-5">
          <DragDropContext onDragEnd={onDragEnd}>
            {filteredLists.map((list) => (
              <ListColumn
                key={list.id}
                list={list}
                currentUserId={userId}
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
                onReactionsChanged={updateCardReactions}
              />
            ))}
          </DragDropContext>

          {!isReadOnly && (
            <div className="w-72 shrink-0">
              {addingList ? (
                <form
                  onSubmit={(e) => void handleAddList(e)}
                  className="rounded-xl bg-[#f1f2f4] p-2.5 shadow-sm"
                >
                  <input
                    type="text"
                    value={newListTitle}
                    onChange={(e) => setNewListTitle(e.target.value)}
                    placeholder="Enter list title..."
                    autoFocus
                    className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm text-slate-800 placeholder-slate-400 focus:border-indigo-500 focus:outline-none"
                  />
                  <div className="mt-2 flex items-center gap-1.5">
                    <button
                      type="submit"
                      disabled={!newListTitle.trim()}
                      className="rounded-md bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
                    >
                      Add list
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setAddingList(false);
                        setNewListTitle("");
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
                  onClick={() => setAddingList(true)}
                  className="w-full rounded-xl bg-white/25 px-4 py-3 text-left text-sm font-medium text-white backdrop-blur-xs transition hover:bg-white/35"
                >
                  + Add another list
                </button>
              )}
            </div>
          )}
        </main>

        <ActivitySidebar
          workspaceId={board.workspaceId}
          boardId={board.id}
          members={board.members}
          selectedCardId={historyCardId}
          onClearCardFilter={() => setHistoryCardId(null)}
          isOpen={isActivityOpen}
          onClose={() => setIsActivityOpen(false)}
          onSelectCardId={(cid) => setSelectedCardId(cid)}
        />
      </div>

      {selectedCard && (
        <CardModal
          card={selectedCard}
          currentUserId={userId}
          members={board.members}
          isReadOnly={isReadOnly}
          onClose={() => setSelectedCardId(null)}
          onSave={dispatchCardUpdate}
          onCardSynced={(updated) =>
            setBoard((prev) =>
              prev ? applyCardToBoard(prev, updated, false) : prev
            )
          }
          onReactionsChanged={updateCardReactions}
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

      {isAIGeneratorOpen && (
        <AITaskGeneratorModal
          currentBoard={board}
          workspaces={workspaces}
          onClose={() => setIsAIGeneratorOpen(false)}
          onTasksCommitted={(committedBoardId, createdCards) => {
            if (committedBoardId === board.id) {
              setBoard((prev) => {
                if (!prev) return prev;
                let next = prev;
                for (const c of createdCards) {
                  next = applyCardToBoard(next, c, true);
                }
                return next;
              });
            } else {
              onSelectBoard(committedBoardId);
            }
            showToast(
              `Added ${createdCards.length} AI-generated ${
                createdCards.length === 1 ? "task" : "tasks"
              } to board!`
            );
          }}
        />
      )}

      <ChatDrawer
        isOpen={isChatOpen}
        workspaceId={board.workspaceId}
        currentUserId={userId}
        onClose={() => setIsChatOpen(false)}
        onUnreadCountChange={setUnreadChatCount}
      />

      <MeetingModal
        isOpen={isMeetingOpen}
        workspaceId={board.workspaceId}
        boardId={board.id}
        currentUserId={userId}
        currentUserEmail={userEmail}
        currentUserName={userName}
        initialInviteCode={initialMeetingInviteCode}
        onConsumeInitialInvite={onConsumeMeetingInvite}
        onClose={() => setIsMeetingOpen(false)}
      />

      {isLeaderboardOpen && (
        <LeaderboardModal
          currentWorkspaceId={board.workspaceId}
          currentUserId={userId}
          workspaces={workspaces}
          onClose={() => setIsLeaderboardOpen(false)}
        />
      )}

      {toast && (
        <div
          role="status"
          className="fixed right-5 bottom-5 z-50 rounded-lg bg-slate-900/95 px-4 py-2.5 text-xs font-medium text-white shadow-xl"
        >
          {toast}
        </div>
      )}
    </div>
  );
}
