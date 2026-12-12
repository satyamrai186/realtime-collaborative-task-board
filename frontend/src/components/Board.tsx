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
import { BoardFilterBar, type TaskWorkspaceSubView } from "./BoardFilterBar";
import {
  IntegrationsModal,
  PriorityLabelsModal,
  ProjectsModal,
  QuickAddTaskModal,
  SettingsModal,
  SupportModal,
} from "./BoardModals";
import { CalendarView } from "./CalendarView";
import { CardModal } from "./CardModal";
import { ChatDrawer } from "./ChatDrawer";
import { ConnectionBanner, ConnectionStatusPill } from "./ConnectionBanner";
import { LeaderboardModal } from "./LeaderboardModal";
import { ListColumn } from "./ListColumn";
import { MeetingModal } from "./MeetingModal";
import { NotificationBell } from "./NotificationBell";
import { ProductivityHub } from "./ProductivityHub";
import { SidebarNav, type SidebarNavKey } from "./SidebarNav";
import { TableView } from "./TableView";
import { WorkspaceMembersModal } from "./WorkspaceMembersModal";
import { getAvatarColor, getDisplayName, getInitials } from "../utils/avatar";
import {
  completePomodoroSession,
  computeLiveEntrySeconds,
  computePomodoroRemainingSeconds,
  fetchProductivityDashboard,
  formatDurationHMS,
  formatDurationHuman,
  formatDurationMMSS,
  playPomodoroChime,
  startPomodoroSession,
} from "../utils/productivityApi";
import type {
  Board as BoardType,
  BoardFilters,
  BoardSyncEvent,
  Card,
  CardAttachment,
  CardUpdateRejectedEvent,
  List,
  PomodoroSessionDTO,
  ProductivityDashboardResponse,
  TaskReactionGroup,
  TimeEntryDTO,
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
  const [activeView, setActiveView] = useState<
    "board" | "table" | "calendar" | "productivity"
  >("board");
  const [productivityTab, setProductivityTab] = useState<"overview" | "pomodoro" | "time">("overview");
  const [activeTimer, setActiveTimer] = useState<TimeEntryDTO | null>(null);
  const [timerOffsetMs, setTimerOffsetMs] = useState(0);
  const [activePomodoro, setActivePomodoro] = useState<PomodoroSessionDTO | null>(null);
  const [pomodoroOffsetMs, setPomodoroOffsetMs] = useState(0);
  const [dashSummary, setDashSummary] = useState<ProductivityDashboardResponse | null>(null);
  const [headerTick, setHeaderTick] = useState(() => Date.now());
  const [sidebarMobileOpen, setSidebarMobileOpen] = useState(false);
  const [profileMenuOpen, setProfileMenuOpen] = useState(false);
  const [isQuickAddOpen, setIsQuickAddOpen] = useState(false);
  const [isProjectsOpen, setIsProjectsOpen] = useState(false);
  const [isIntegrationsOpen, setIsIntegrationsOpen] = useState(false);
  const [isPriorityLabelsOpen, setIsPriorityLabelsOpen] = useState(false);
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [isSupportOpen, setIsSupportOpen] = useState(false);
  const [commentCounts, setCommentCounts] = useState<Record<string, number>>({});
  const globalPomodoroCompletingRef = useRef<string | null>(null);
  const profileMenuRef = useRef<HTMLDivElement>(null);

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
    const handleReconnect = () => {
      void loadBoard();
    };
    socket.on("connect", handleReconnect);
    return () => {
      socket.off("connect", handleReconnect);
    };
  }, [loadBoard]);

  const refreshProductivitySummary = useCallback(async () => {
    try {
      const summary = await fetchProductivityDashboard(boardId);
      const offset = new Date(summary.serverNow).getTime() - Date.now();
      setDashSummary(summary);
      setActiveTimer(summary.activeTimer);
      setTimerOffsetMs(offset);
      setActivePomodoro(summary.pomodoroStats.activeSession);
      setPomodoroOffsetMs(offset);
    } catch {
      // Ignore transient dashboard summary fetch errors
    }
  }, [boardId]);

  useEffect(() => {
    void refreshProductivitySummary();
  }, [refreshProductivitySummary]);

  useEffect(() => {
    const syncSummary = () => void refreshProductivitySummary();
    const handleReminderTriggered = (payload: {
      notification?: { message?: string };
    }) => {
      if (payload?.notification?.message) {
        showToast(`🔔 ${payload.notification.message}`);
      }
      void refreshProductivitySummary();
    };
    socket.on("time_entry_updated", syncSummary);
    socket.on("pomodoro_updated", syncSummary);
    socket.on("productivity_updated", syncSummary);
    socket.on("reminders_updated", syncSummary);
    socket.on("reminder_triggered", handleReminderTriggered);
    const handleCommentActivity = (entry: {
      actionType?: string;
      cardId?: string | null;
    }) => {
      if (entry.actionType === "commented_card" && entry.cardId) {
        const cid = entry.cardId;
        setCommentCounts((prev) => ({
          ...prev,
          [cid]: (prev[cid] ?? 0) + 1,
        }));
      }
    };
    socket.on("activity_logged", handleCommentActivity);
    return () => {
      socket.off("time_entry_updated", syncSummary);
      socket.off("pomodoro_updated", syncSummary);
      socket.off("productivity_updated", syncSummary);
      socket.off("reminders_updated", syncSummary);
      socket.off("reminder_triggered", handleReminderTriggered);
      socket.off("activity_logged", handleCommentActivity);
    };
  }, [refreshProductivitySummary, showToast]);

  useEffect(() => {
    if (
      activeTimer?.status !== "running" &&
      activePomodoro?.status !== "running"
    ) {
      return;
    }
    const id = window.setInterval(() => setHeaderTick(Date.now()), 500);
    return () => window.clearInterval(id);
  }, [activePomodoro?.status, activeTimer?.status]);

  void headerTick;

  const headerPomodoroRemaining = activePomodoro
    ? computePomodoroRemainingSeconds(activePomodoro, pomodoroOffsetMs)
    : 0;

  useEffect(() => {
    if (
      activeView === "productivity" &&
      productivityTab === "pomodoro"
    ) {
      return;
    }
    if (
      !activePomodoro ||
      activePomodoro.status !== "running" ||
      headerPomodoroRemaining > 0
    ) {
      return;
    }
    if (globalPomodoroCompletingRef.current === activePomodoro.id) return;
    globalPomodoroCompletingRef.current = activePomodoro.id;

    completePomodoroSession(activePomodoro.id)
      .then(async (res) => {
        if (!res.settings.muted) playPomodoroChime();
        if (res.settings.autoSwitch) {
          await startPomodoroSession({
            sessionType: res.nextSessionType,
            taskId: res.completedSession.taskId || null,
            workspaceId: board?.workspaceId || null,
          });
          showToast(
            `🍅 Pomodoro complete! Switched to ${res.nextSessionType.replace("_", " ")}.`
          );
        } else {
          showToast("🍅 Pomodoro session complete!");
        }
        await refreshProductivitySummary();
      })
      .catch(() => {})
      .finally(() => {
        globalPomodoroCompletingRef.current = null;
      });
  }, [
    activePomodoro,
    activeView,
    board?.workspaceId,
    headerPomodoroRemaining,
    productivityTab,
    refreshProductivitySummary,
    showToast,
  ]);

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

    const handleAttachmentUploaded = (data: {
      boardId: string;
      cardId: string;
      attachments?: CardAttachment[];
      addedAttachments?: CardAttachment[];
      uploadedBy?: string;
      uploadedByName?: string;
    }) => {
      if (data.boardId !== boardId) return;
      setBoard((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          lists: prev.lists.map((lst) => ({
            ...lst,
            cards: lst.cards.map((c) => {
              if (c.id !== data.cardId) return c;
              const incoming = data.attachments ?? data.addedAttachments ?? [];
              const seen = new Set<string>();
              const deduped: CardAttachment[] = [];
              for (const item of incoming) {
                if (!seen.has(item.id)) {
                  seen.add(item.id);
                  deduped.push(item);
                }
              }
              return { ...c, attachments: deduped };
            }),
          })),
        };
      });

      if (data.uploadedBy && data.uploadedBy !== userId) {
        const count = data.addedAttachments?.length ?? 1;
        const firstFile = data.addedAttachments?.[0]?.originalFileName;
        showToast(
          count === 1 && firstFile
            ? `${data.uploadedByName || "Teammate"} uploaded "${firstFile}"`
            : `${data.uploadedByName || "Teammate"} uploaded ${count} files`
        );
      }
    };

    const handleAttachmentDeleted = (data: {
      boardId: string;
      cardId: string;
      attachmentId: string;
      originalFileName?: string;
      deletedBy?: string;
      deletedByName?: string;
      attachments?: CardAttachment[];
    }) => {
      if (data.boardId !== boardId) return;
      setBoard((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          lists: prev.lists.map((lst) => ({
            ...lst,
            cards: lst.cards.map((c) => {
              if (c.id !== data.cardId) return c;
              const nextAttachments = Array.isArray(data.attachments)
                ? data.attachments
                : (c.attachments ?? []).filter((a) => a.id !== data.attachmentId);
              return { ...c, attachments: nextAttachments };
            }),
          })),
        };
      });

      if (data.deletedBy && data.deletedBy !== userId && data.originalFileName) {
        showToast(
          `${data.deletedByName || "Teammate"} deleted "${data.originalFileName}"`
        );
      }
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
    socket.on("attachment_uploaded", handleAttachmentUploaded);
    socket.on("attachment_deleted", handleAttachmentDeleted);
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
      socket.off("attachment_uploaded", handleAttachmentUploaded);
      socket.off("attachment_deleted", handleAttachmentDeleted);
      socket.off("card_update_rejected", handleCardRejected);
      socket.off("unauthorized_action", handleUnauthorized);
      socket.off("workspace_access_revoked", handleAccessRevoked);
      socket.off("undo_succeeded", handleUndoSucceeded);
      socket.off("undo_rejected", handleUndoRejected);
      socket.off("disconnect", rescueInFlightOnDisconnect);
      window.removeEventListener("offline", rescueInFlightOnDisconnect);
    };
  }, [boardId, onAccessRevoked, refreshQueueCount, showToast, userId]);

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
    if (!profileMenuOpen) return;
    const handleOutside = (e: MouseEvent) => {
      if (
        profileMenuRef.current &&
        !profileMenuRef.current.contains(e.target as Node)
      ) {
        setProfileMenuOpen(false);
      }
    };
    document.addEventListener("mousedown", handleOutside);
    return () => document.removeEventListener("mousedown", handleOutside);
  }, [profileMenuOpen]);

  useEffect(() => {
    if (initialMeetingInviteCode) {
      setIsMeetingOpen(true);
    }
  }, [initialMeetingInviteCode]);

  const activeSidebarKey: SidebarNavKey = isSettingsOpen
    ? "settings"
    : isSupportOpen
      ? "support"
      : isPriorityLabelsOpen
        ? "priority_labels"
        : isIntegrationsOpen
          ? "integrations"
          : isProjectsOpen
            ? "projects"
            : isChatOpen
              ? "messages"
              : activeView === "calendar"
                ? "calendar"
                : activeView === "productivity"
                  ? "dashboard"
                  : "tasks";

  const handleSelectSidebarNav = (key: SidebarNavKey) => {
    switch (key) {
      case "dashboard":
        setProductivityTab("overview");
        setActiveView("productivity");
        break;
      case "projects":
        setIsProjectsOpen(true);
        break;
      case "tasks":
        if (activeView !== "table") setActiveView("board");
        break;
      case "messages":
        setIsChatOpen(true);
        break;
      case "calendar":
        setActiveView("calendar");
        break;
      case "integrations":
        setIsIntegrationsOpen(true);
        break;
      case "priority_labels":
        setIsPriorityLabelsOpen(true);
        break;
      case "support":
        setIsSupportOpen(true);
        break;
      case "settings":
        setIsSettingsOpen(true);
        break;
    }
  };

  if (!board) {
    return (
      <div className="pastel-mesh-canvas flex min-h-screen items-center justify-center text-sm font-semibold text-slate-600">
        Loading workspace board...
      </div>
    );
  }

  const displayName = getDisplayName(userName, userEmail);
  const avatarInitials = getInitials(userName, userEmail);
  const avatarBg = getAvatarColor(null, userEmail);
  const topHeading =
    activeView === "productivity"
      ? "Dashboard"
      : activeView === "calendar"
        ? "Calendar"
        : "Tasks";
  const currentTaskSubView: TaskWorkspaceSubView =
    activeView === "table"
      ? "table"
      : activeView === "calendar"
        ? "calendar"
        : "kanban";

  return (
    <div className="pastel-mesh-canvas min-h-screen p-2 sm:p-4 lg:p-5 text-slate-800">
      <div className="mx-auto flex min-h-[calc(100vh-1rem)] max-w-[1600px] overflow-hidden rounded-[28px] border border-white/75 bg-white/55 shadow-[0_24px_70px_-15px_rgba(99,102,241,0.18)] backdrop-blur-2xl sm:min-h-[calc(100vh-2rem)] lg:min-h-[calc(100vh-2.5rem)]">
        {/* Left Frosted Sidebar Navigation */}
        <SidebarNav
          activeNav={activeSidebarKey}
          boardTitle={board.title}
          currentUserRole={board.currentUserRole}
          unreadChatCount={unreadChatCount}
          isOpenMobile={sidebarMobileOpen}
          onCloseMobile={() => setSidebarMobileOpen(false)}
          onSelectNav={handleSelectSidebarNav}
        />

        {/* Main Frosted Content Workspace */}
        <div className="flex min-w-0 flex-1 flex-col">
          {/* Top Navigation Bar */}
          <header className="relative z-30 flex flex-wrap items-center justify-between gap-3 border-b border-white/60 bg-white/50 px-4 py-3 backdrop-blur-xl sm:px-6">
            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={() => setSidebarMobileOpen(true)}
                className="rounded-xl border border-white/80 bg-white/75 p-2 text-slate-700 shadow-xs hover:bg-white lg:hidden"
                aria-label="Open menu"
              >
                <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}>
                  <path d="M4 6h16M4 12h16M4 18h16" />
                </svg>
              </button>

              <div>
                <div className="flex items-center gap-2">
                  <h1 className="text-lg font-bold tracking-tight text-slate-900 sm:text-xl">
                    {topHeading}
                  </h1>
                  <span className="hidden rounded-full bg-violet-100/80 px-2.5 py-0.5 text-[11px] font-semibold text-violet-700 sm:inline-block">
                    {board.title}
                  </span>
                </div>
                <p className="text-[11px] text-slate-500">
                  {displayName} · <span className="font-semibold text-slate-700">{board.currentUserRole}</span>
                </p>
              </div>
            </div>

            {/* Search + Quick Actions + Notifications + User Profile */}
            <div className="flex flex-wrap items-center gap-2 sm:gap-2.5">
              <div className="relative hidden md:block">
                <svg
                  className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-slate-400"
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
                  onChange={(e) => {
                    setFilters((prev) => ({ ...prev, query: e.target.value }));
                    if (activeView === "productivity") setActiveView("board");
                  }}
                  placeholder="Search tasks..."
                  className="h-9 w-52 rounded-xl border border-white/85 bg-white/80 pr-3 pl-8 text-xs text-slate-800 placeholder-slate-400 shadow-xs transition focus:w-64 focus:border-violet-400 focus:bg-white focus:outline-none"
                />
              </div>

              {activeTimer && (
                <button
                  type="button"
                  onClick={() => setSelectedCardId(activeTimer.taskId)}
                  title={`Active timer on ${activeTimer.taskTitle}`}
                  className="flex items-center gap-1 rounded-xl border border-emerald-200 bg-emerald-50/90 px-2.5 py-1.5 font-mono text-[11px] font-bold text-emerald-700 shadow-xs hover:bg-emerald-100"
                >
                  <span>⏱ {formatDurationHMS(computeLiveEntrySeconds(activeTimer, timerOffsetMs))}</span>
                </button>
              )}

              {activePomodoro && (
                <button
                  type="button"
                  onClick={() => {
                    setProductivityTab("pomodoro");
                    setActiveView("productivity");
                  }}
                  title="Open Pomodoro Timer"
                  className="flex items-center gap-1 rounded-xl border border-rose-200 bg-rose-50/90 px-2.5 py-1.5 font-mono text-[11px] font-bold text-rose-700 shadow-xs hover:bg-rose-100"
                >
                  <span>🍅 {formatDurationMMSS(headerPomodoroRemaining)}</span>
                </button>
              )}

              {!isReadOnly && (
                <button
                  type="button"
                  onClick={handleUndoClick}
                  disabled={isUndoing || connectionStatus !== "online"}
                  title="Undo last action (Ctrl+Z)"
                  className="hidden rounded-xl border border-white/80 bg-white/75 px-2.5 py-2 text-xs font-semibold text-slate-700 shadow-xs transition hover:bg-white disabled:opacity-45 sm:inline-flex"
                >
                  {isUndoing ? "Undoing..." : "↩ Undo"}
                </button>
              )}

              {!isReadOnly && (
                <button
                  type="button"
                  onClick={() => setIsQuickAddOpen(true)}
                  className="flex items-center gap-1.5 rounded-xl bg-gradient-to-r from-violet-600 via-purple-600 to-fuchsia-600 px-3.5 py-2 text-xs font-semibold text-white shadow-md shadow-violet-500/25 transition hover:brightness-105"
                >
                  <span>+ Add Task</span>
                </button>
              )}

              <NotificationBell onOpenCard={(cid) => setSelectedCardId(cid)} />

              <ConnectionStatusPill
                status={connectionStatus}
                queuedCount={queuedCount}
              />

              {/* User Profile Dropdown */}
              <div ref={profileMenuRef} className="relative">
                <button
                  type="button"
                  onClick={() => setProfileMenuOpen((prev) => !prev)}
                  className="flex items-center gap-2 rounded-xl border border-white/85 bg-white/80 py-1 pr-2.5 pl-1.5 text-left shadow-xs transition hover:bg-white"
                  aria-label="User profile menu"
                  aria-expanded={profileMenuOpen}
                >
                  <span
                    className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-[11px] font-bold text-white"
                    style={{ backgroundColor: avatarBg }}
                  >
                    {avatarInitials}
                  </span>
                  <span className="hidden text-xs font-semibold text-slate-800 sm:inline">
                    {displayName}
                  </span>
                  <svg
                    className="h-3 w-3 text-slate-400"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth={2}
                  >
                    <path d="m6 9 6 6 6-6" />
                  </svg>
                </button>

                {profileMenuOpen && (
                  <div className="absolute right-0 z-50 mt-2 w-56 rounded-2xl border border-slate-200/80 bg-white p-1.5 text-xs text-slate-700 shadow-2xl">
                    <div className="border-b border-slate-100 px-3 py-2">
                      <p className="font-bold text-slate-900">{displayName}</p>
                      <p className="truncate text-[11px] text-slate-400">
                        {userEmail} · {board.currentUserRole}
                      </p>
                    </div>
                    <div className="py-1">
                      {!isReadOnly && (
                        <button
                          type="button"
                          onClick={() => {
                            setProfileMenuOpen(false);
                            setIsAIGeneratorOpen(true);
                          }}
                          className="block w-full rounded-lg px-3 py-1.5 text-left font-medium hover:bg-violet-50 hover:text-violet-700"
                        >
                          ✨ AI Task Generator
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => {
                          setProfileMenuOpen(false);
                          setIsMeetingOpen(true);
                        }}
                        className="block w-full rounded-lg px-3 py-1.5 text-left font-medium hover:bg-violet-50 hover:text-violet-700"
                      >
                        📹 Start Video Meeting
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setProfileMenuOpen(false);
                          setIsLeaderboardOpen(true);
                        }}
                        className="block w-full rounded-lg px-3 py-1.5 text-left font-medium hover:bg-violet-50 hover:text-violet-700"
                      >
                        🏆 Team Leaderboard
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setProfileMenuOpen(false);
                          setIsMembersOpen(true);
                        }}
                        className="block w-full rounded-lg px-3 py-1.5 text-left font-medium hover:bg-violet-50 hover:text-violet-700"
                      >
                        👥 Members ({board.members.length})
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setProfileMenuOpen(false);
                          setHistoryCardId(null);
                          setIsActivityOpen((prev) => !prev);
                        }}
                        className="block w-full rounded-lg px-3 py-1.5 text-left font-medium hover:bg-violet-50 hover:text-violet-700"
                      >
                        📋 Activity Feed
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setProfileMenuOpen(false);
                          setIsSettingsOpen(true);
                        }}
                        className="block w-full rounded-lg px-3 py-1.5 text-left font-medium hover:bg-violet-50 hover:text-violet-700"
                      >
                        ⚙ Settings
                      </button>
                    </div>
                    <div className="border-t border-slate-100 pt-1">
                      <button
                        type="button"
                        onClick={() => {
                          setProfileMenuOpen(false);
                          onSignOut();
                        }}
                        className="block w-full rounded-lg px-3 py-1.5 text-left font-semibold text-rose-600 hover:bg-rose-50"
                      >
                        Sign out
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </div>
          </header>

          {/* Mobile Search Input + Task View / Project Filter Strip */}
          {(activeView === "board" ||
            activeView === "table" ||
            activeView === "calendar") && (
            <>
              <div className="border-b border-white/50 bg-white/35 px-4 py-2 md:hidden">
                <input
                  type="search"
                  value={filters.query}
                  onChange={(e) =>
                    setFilters((prev) => ({ ...prev, query: e.target.value }))
                  }
                  placeholder="Search tasks..."
                  className="h-9 w-full rounded-xl border border-white/80 bg-white/85 px-3 text-xs text-slate-800 placeholder-slate-400 focus:border-violet-400 focus:outline-none"
                />
              </div>
              <BoardFilterBar
                filters={filters}
                members={board.members}
                availableLabels={availableLabels}
                totalCards={totalCards}
                visibleCards={visibleCards}
                hasActiveFilters={hasActiveFilters}
                workspaces={workspaces}
                currentBoardId={board.id}
                taskSubView={currentTaskSubView}
                onSelectBoard={onSelectBoard}
                onSelectTaskSubView={(v) => {
                  if (v === "table") setActiveView("table");
                  else if (v === "calendar") setActiveView("calendar");
                  else setActiveView("board");
                }}
                onChange={setFilters}
                onClear={() => setFilters(DEFAULT_FILTERS)}
              />
            </>
          )}

          {/* Compact Real-DB Productivity Bar */}
          {activeView === "board" && dashSummary && (
            <div className="mx-4 mt-3 flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-white/75 bg-white/60 px-4 py-2 text-[11px] text-slate-700 shadow-xs backdrop-blur-md sm:mx-6">
              <div className="flex flex-wrap items-center gap-3.5">
                <button
                  type="button"
                  onClick={() => setActiveView("calendar")}
                  className="font-medium hover:text-violet-700 hover:underline"
                >
                  📅 Today:{" "}
                  <strong className="text-slate-900">
                    {dashSummary.todaysTasks.length}
                  </strong>
                </button>
                <button
                  type="button"
                  onClick={() => setActiveView("calendar")}
                  className="font-medium hover:text-violet-700 hover:underline"
                >
                  ⏳ Upcoming:{" "}
                  <strong className="text-slate-900">
                    {dashSummary.upcomingDeadlines.length}
                  </strong>
                </button>
                <button
                  type="button"
                  onClick={() => setActiveView("calendar")}
                  className={
                    dashSummary.overdueTasks.length > 0
                      ? "font-semibold text-rose-600 hover:underline"
                      : "font-medium hover:text-violet-700 hover:underline"
                  }
                >
                  ⚠ Overdue:{" "}
                  <strong>{dashSummary.overdueTasks.length}</strong>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setProductivityTab("time");
                    setActiveView("productivity");
                  }}
                  className="font-medium hover:text-violet-700 hover:underline"
                >
                  ⏱ Focus:{" "}
                  <strong className="text-slate-900">
                    {formatDurationHuman(dashSummary.focusStats.todayFocusSeconds)}
                  </strong>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setProductivityTab("pomodoro");
                    setActiveView("productivity");
                  }}
                  className="font-medium hover:text-violet-700 hover:underline"
                >
                  🍅 Pomodoros:{" "}
                  <strong className="text-slate-900">
                    {dashSummary.pomodoroStats.todayCompletedSessions}
                  </strong>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setProductivityTab("overview");
                    setActiveView("productivity");
                  }}
                  className="font-medium hover:text-violet-700 hover:underline"
                >
                  🎯 Goal:{" "}
                  <strong className="text-violet-700">
                    {dashSummary.dailyGoal.progress.overallPct}%
                  </strong>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setProductivityTab("overview");
                    setActiveView("productivity");
                  }}
                  className="font-medium hover:text-violet-700 hover:underline"
                >
                  🔔 Reminders:{" "}
                  <strong className="text-slate-900">
                    {dashSummary.upcomingReminders.length}
                  </strong>
                </button>
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setProductivityTab("pomodoro");
                    setActiveView("productivity");
                  }}
                  className="rounded-lg bg-white/90 px-2.5 py-1 text-[11px] font-semibold text-rose-700 shadow-xs hover:bg-white"
                >
                  Pomodoro
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setProductivityTab("time");
                    setActiveView("productivity");
                  }}
                  className="rounded-lg bg-white/90 px-2.5 py-1 text-[11px] font-semibold text-violet-700 shadow-xs hover:bg-white"
                >
                  Time Reports
                </button>
              </div>
            </div>
          )}

          <ConnectionBanner status={connectionStatus} queuedCount={queuedCount} />

          {conflictNotices.map((notice) => (
            <div
              key={notice}
              role="alert"
              className="mx-6 mt-3 flex items-center justify-between gap-4 rounded-xl border border-amber-200 bg-amber-50/90 px-4 py-2 text-xs text-amber-900 shadow-xs"
            >
              <span>{notice}</span>
              <button
                type="button"
                onClick={() =>
                  setConflictNotices((prev) =>
                    prev.filter((item) => item !== notice)
                  )
                }
                className="rounded px-2 py-0.5 text-xs font-semibold text-amber-700 hover:bg-amber-100"
              >
                Dismiss
              </button>
            </div>
          ))}

          <div className="flex flex-1 overflow-hidden">
            {activeView === "board" ? (
              <main className="kanban-scroll flex flex-1 items-start gap-4 overflow-x-auto p-4 sm:p-6">
                <DragDropContext onDragEnd={onDragEnd}>
                  {filteredLists.map((list) => (
                    <ListColumn
                      key={list.id}
                      list={list}
                      boardTitle={board.title}
                      commentCounts={commentCounts}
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
                      onToggleComplete={(card) =>
                        dispatchCardUpdate(card, {
                          isCompleted: !card.isCompleted,
                        })
                      }
                      onDeleteCard={(cardId) => void handleDeleteCard(cardId)}
                    />
                  ))}
                </DragDropContext>

                {!isReadOnly && (
                  <div className="w-72 shrink-0">
                    {addingList ? (
                      <form
                        onSubmit={(e) => void handleAddList(e)}
                        className="rounded-3xl border border-white/80 bg-white/80 p-3 shadow-sm backdrop-blur-md"
                      >
                        <input
                          type="text"
                          value={newListTitle}
                          onChange={(e) => setNewListTitle(e.target.value)}
                          placeholder="Enter column title..."
                          autoFocus
                          className="w-full rounded-xl border border-violet-200 bg-white px-3 py-2 text-sm text-slate-800 placeholder-slate-400 focus:border-violet-500 focus:outline-none"
                        />
                        <div className="mt-2 flex items-center gap-1.5">
                          <button
                            type="submit"
                            disabled={!newListTitle.trim()}
                            className="rounded-lg bg-gradient-to-r from-violet-600 to-fuchsia-600 px-3 py-1.5 text-xs font-semibold text-white hover:brightness-105 disabled:opacity-50"
                          >
                            Add column
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setAddingList(false);
                              setNewListTitle("");
                            }}
                            className="rounded-lg px-2 py-1.5 text-xs font-medium text-slate-500 hover:bg-white/70"
                          >
                            ✕
                          </button>
                        </div>
                      </form>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setAddingList(true)}
                        className="w-full rounded-3xl border border-dashed border-white/85 bg-white/40 px-4 py-3.5 text-left text-xs font-bold text-slate-700 backdrop-blur-md transition hover:border-violet-300 hover:bg-white/70 hover:text-violet-800"
                      >
                        + Add another column
                      </button>
                    )}
                  </div>
                )}
              </main>
            ) : activeView === "table" ? (
              <div className="kanban-scroll flex flex-1 overflow-y-auto">
                <TableView
                  boardTitle={board.title}
                  lists={filteredLists}
                  commentCounts={commentCounts}
                  isReadOnly={isReadOnly}
                  onSelectCard={(card) => setSelectedCardId(card.id)}
                  onToggleComplete={(card) =>
                    dispatchCardUpdate(card, { isCompleted: !card.isCompleted })
                  }
                  onDeleteCard={(cardId) => void handleDeleteCard(cardId)}
                />
              </div>
            ) : activeView === "calendar" ? (
              <div className="kanban-scroll flex flex-1 overflow-y-auto">
                <CalendarView
                  board={board}
                  currentUserId={userId}
                  isReadOnly={isReadOnly}
                  onSelectCard={(cid) => setSelectedCardId(cid)}
                  onCardUpdated={(updated) =>
                    setBoard((prev) =>
                      prev ? applyCardToBoard(prev, updated, false) : prev
                    )
                  }
                  onShowToast={showToast}
                />
              </div>
            ) : (
              <div className="kanban-scroll flex flex-1 overflow-y-auto">
                <ProductivityHub
                  board={board}
                  isReadOnly={isReadOnly}
                  initialTab={productivityTab}
                  onSelectCard={(cid) => setSelectedCardId(cid)}
                  onActiveTimerChange={(entry, offset) => {
                    setActiveTimer(entry);
                    setTimerOffsetMs(offset);
                  }}
                />
              </div>
            )}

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
        </div>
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
          onActiveTimerChange={(entry, offset) => {
            setActiveTimer(entry);
            setTimerOffsetMs(offset);
          }}
          onCommentsCountChange={(cid, cnt) =>
            setCommentCounts((prev) =>
              prev[cid] === cnt ? prev : { ...prev, [cid]: cnt }
            )
          }
          onDelete={handleDeleteCard}
        />
      )}

      {isQuickAddOpen && (
        <QuickAddTaskModal
          lists={board.lists}
          members={board.members}
          onClose={() => setIsQuickAddOpen(false)}
          onTaskCreated={(card) =>
            setBoard((prev) =>
              prev ? applyCardToBoard(prev, card, false) : prev
            )
          }
          onShowToast={showToast}
        />
      )}

      {isProjectsOpen && (
        <ProjectsModal
          workspaces={workspaces}
          currentBoardId={board.id}
          isReadOnly={isReadOnly}
          onSelectBoard={onSelectBoard}
          onOpenAIGenerator={() => setIsAIGeneratorOpen(true)}
          onClose={() => setIsProjectsOpen(false)}
        />
      )}

      {isIntegrationsOpen && (
        <IntegrationsModal
          isReadOnly={isReadOnly}
          onClose={() => setIsIntegrationsOpen(false)}
          onOpenAIGenerator={() => setIsAIGeneratorOpen(true)}
          onOpenMeetings={() => setIsMeetingOpen(true)}
          onOpenLeaderboard={() => setIsLeaderboardOpen(true)}
          onOpenActivity={() => {
            setHistoryCardId(null);
            setIsActivityOpen(true);
          }}
          onOpenPomodoro={() => {
            setProductivityTab("pomodoro");
            setActiveView("productivity");
          }}
          onOpenTimeReports={() => {
            setProductivityTab("time");
            setActiveView("productivity");
          }}
        />
      )}

      {isPriorityLabelsOpen && (
        <PriorityLabelsModal
          availableLabels={availableLabels}
          filters={filters}
          onApplyLabel={(label) => {
            setFilters((prev) => ({ ...prev, label }));
            if (activeView === "productivity") setActiveView("board");
          }}
          onApplyDueFilter={(dueFilter) => {
            setFilters((prev) => ({ ...prev, dueFilter }));
            if (activeView === "productivity") setActiveView("board");
          }}
          onClear={() => setFilters(DEFAULT_FILTERS)}
          onClose={() => setIsPriorityLabelsOpen(false)}
        />
      )}

      {isSettingsOpen && (
        <SettingsModal
          userEmail={userEmail}
          currentRole={board.currentUserRole}
          onClose={() => setIsSettingsOpen(false)}
          onOpenMembers={() => setIsMembersOpen(true)}
          onOpenDailyGoals={() => {
            setProductivityTab("overview");
            setActiveView("productivity");
          }}
        />
      )}

      {isSupportOpen && <SupportModal onClose={() => setIsSupportOpen(false)} />}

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
          className="fixed right-5 bottom-5 z-50 rounded-2xl border border-white/25 bg-slate-900/95 px-4 py-2.5 text-xs font-medium text-white shadow-xl backdrop-blur-md"
        >
          {toast}
        </div>
      )}
    </div>
  );
}
