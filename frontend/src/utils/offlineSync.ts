import type { Socket } from "socket.io-client";
import type {
  BoardSyncEvent,
  Card,
  CardUpdateRejectedEvent,
  UnauthorizedActionEvent,
} from "../types/board";

const STORAGE_KEY = "taskboard_offline_queue_v1";

export interface OfflineCardUpdateAction {
  queueId: string;
  cardId: string;
  listId: string;
  position: number;
  version: number;
  title?: string;
  description?: string | null;
  assigneeId?: string | null;
  labels?: string[];
  dueDate?: string | null;
  priority?: "High" | "Medium" | "Low" | null;
  estimatedTime?: string | null;
  category?: string | null;
  requiredSkills?: string[];
  dependencies?: string[];
  isCompleted?: boolean;
  createdAt: string;
}

export type NewOfflineAction = Omit<
  OfflineCardUpdateAction,
  "queueId" | "createdAt"
>;

export type SyncActionResult =
  | { status: "synced"; card: Card }
  | { status: "conflict"; event: CardUpdateRejectedEvent }
  | { status: "rejected"; event: CardUpdateRejectedEvent | UnauthorizedActionEvent };

function generateQueueId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export function getOfflineQueue(): OfflineCardUpdateAction[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function saveOfflineQueue(queue: OfflineCardUpdateAction[]): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(queue));
  } catch (err) {
    console.error("[OfflineSync] Failed to persist queue:", err);
  }
}

export function clearOfflineQueue(): void {
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch {
    // Ignore storage access errors
  }
}

export function enqueueOfflineAction(
  action: NewOfflineAction
): OfflineCardUpdateAction[] {
  const queue = getOfflineQueue();
  const existingIndex = queue.findIndex(
    (item) => item.cardId === action.cardId
  );

  if (existingIndex !== -1) {
    const existing = queue[existingIndex];
    const merged: OfflineCardUpdateAction = {
      ...existing,
      listId: action.listId,
      position: action.position,
      ...(action.title !== undefined ? { title: action.title } : {}),
      ...(action.description !== undefined ? { description: action.description } : {}),
      ...(action.assigneeId !== undefined ? { assigneeId: action.assigneeId } : {}),
      ...(action.labels !== undefined ? { labels: action.labels } : {}),
      ...(action.dueDate !== undefined ? { dueDate: action.dueDate } : {}),
      ...(action.priority !== undefined ? { priority: action.priority } : {}),
      ...(action.estimatedTime !== undefined
        ? { estimatedTime: action.estimatedTime }
        : {}),
      ...(action.category !== undefined ? { category: action.category } : {}),
      ...(action.requiredSkills !== undefined
        ? { requiredSkills: action.requiredSkills }
        : {}),
      ...(action.dependencies !== undefined
        ? { dependencies: action.dependencies }
        : {}),
      ...(action.isCompleted !== undefined
        ? { isCompleted: action.isCompleted }
        : {}),
      createdAt: new Date().toISOString(),
    };

    const nextQueue = [
      ...queue.slice(0, existingIndex),
      ...queue.slice(existingIndex + 1),
      merged,
    ];
    saveOfflineQueue(nextQueue);
    return nextQueue;
  }

  const nextItem: OfflineCardUpdateAction = {
    ...action,
    queueId: generateQueueId(),
    createdAt: new Date().toISOString(),
  };

  const nextQueue = [...queue, nextItem];
  saveOfflineQueue(nextQueue);
  return nextQueue;
}

export function removeOfflineAction(
  queueId: string
): OfflineCardUpdateAction[] {
  const nextQueue = getOfflineQueue().filter((item) => item.queueId !== queueId);
  saveOfflineQueue(nextQueue);
  return nextQueue;
}

export function buildCardUpdatePayload(action: NewOfflineAction) {
  return {
    cardId: action.cardId,
    listId: action.listId,
    position: action.position,
    version: action.version,
    ...(action.title !== undefined ? { title: action.title } : {}),
    ...(action.description !== undefined ? { description: action.description } : {}),
    ...(action.assigneeId !== undefined ? { assigneeId: action.assigneeId } : {}),
    ...(action.labels !== undefined ? { labels: action.labels } : {}),
    ...(action.dueDate !== undefined ? { dueDate: action.dueDate } : {}),
    ...(action.priority !== undefined ? { priority: action.priority } : {}),
    ...(action.estimatedTime !== undefined
      ? { estimatedTime: action.estimatedTime }
      : {}),
    ...(action.category !== undefined ? { category: action.category } : {}),
    ...(action.requiredSkills !== undefined
      ? { requiredSkills: action.requiredSkills }
      : {}),
    ...(action.dependencies !== undefined
      ? { dependencies: action.dependencies }
      : {}),
    ...(action.isCompleted !== undefined
      ? { isCompleted: action.isCompleted }
      : {}),
  };
}

export function emitAndAwaitCardUpdate(
  socket: Socket,
  action: OfflineCardUpdateAction,
  timeoutMs = 8000
): Promise<SyncActionResult> {
  return new Promise((resolve, reject) => {
    if (!socket.connected) {
      reject(new Error("Socket is disconnected."));
      return;
    }

    const cleanup = () => {
      window.clearTimeout(timer);
      socket.off("board_sync", handleBoardSync);
      socket.off("card_update_rejected", handleRejected);
      socket.off("unauthorized_action", handleUnauthorized);
      socket.off("disconnect", handleDisconnect);
    };

    const handleBoardSync = (data: BoardSyncEvent) => {
      if (data.card.id === action.cardId && data.sourceSid === socket.id) {
        cleanup();
        resolve({ status: "synced", card: data.card });
      }
    };

    const handleRejected = (data: CardUpdateRejectedEvent) => {
      if (data.cardId === action.cardId) {
        cleanup();
        if (data.reason === "version_conflict") {
          resolve({ status: "conflict", event: data });
        } else {
          resolve({ status: "rejected", event: data });
        }
      }
    };

    const handleUnauthorized = (data: UnauthorizedActionEvent) => {
      if (data.cardId === action.cardId || data.cardId === undefined) {
        cleanup();
        resolve({ status: "rejected", event: data });
      }
    };

    const handleDisconnect = () => {
      cleanup();
      reject(new Error("Disconnected while waiting for server confirmation."));
    };

    const timer = window.setTimeout(() => {
      cleanup();
      reject(new Error(`Timed out syncing card ${action.cardId}.`));
    }, timeoutMs);

    socket.on("board_sync", handleBoardSync);
    socket.on("card_update_rejected", handleRejected);
    socket.on("unauthorized_action", handleUnauthorized);
    socket.on("disconnect", handleDisconnect);

    socket.emit("card_update", buildCardUpdatePayload(action));
  });
}

export async function flushOfflineQueue(
  socket: Socket,
  onProgress?: (remainingCount: number) => void
): Promise<{ syncedCount: number; conflictCount: number; aborted: boolean }> {
  const snapshot = getOfflineQueue();
  let syncedCount = 0;
  let conflictCount = 0;

  for (const action of snapshot) {
    if (!socket.connected || !navigator.onLine) {
      return { syncedCount, conflictCount, aborted: true };
    }

    try {
      const result = await emitAndAwaitCardUpdate(socket, action);
      const remaining = removeOfflineAction(action.queueId);
      onProgress?.(remaining.length);

      if (result.status === "synced") {
        syncedCount += 1;
      } else {
        conflictCount += 1;
      }
    } catch (err) {
      console.warn("[OfflineSync] Replay paused:", err);
      return { syncedCount, conflictCount, aborted: true };
    }
  }

  return { syncedCount, conflictCount, aborted: false };
}
