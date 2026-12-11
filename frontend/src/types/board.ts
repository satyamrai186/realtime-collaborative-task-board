export type WorkspaceRole = "Owner" | "Admin" | "Member" | "Viewer";

export interface AuthUser {
  id: number;
  email: string;
}

export interface WorkspaceSummary {
  id: number;
  name: string;
  role: WorkspaceRole;
  boards: { id: number; title: string }[];
}

export interface WorkspaceMemberInfo {
  userId: number;
  email: string;
  role: WorkspaceRole;
}

export interface Card {
  id: number;
  title: string;
  description: string | null;
  listId: number;
  position: number;
  version: number;
  assigneeId: number | null;
  assigneeEmail: string | null;
  labels: string[];
  dueDate: string | null;
}

export interface List {
  id: number;
  title: string;
  boardId: number;
  position: number;
  cards: Card[];
}

export interface Board {
  id: number;
  title: string;
  workspaceId: number;
  currentUserRole: WorkspaceRole;
  members: WorkspaceMemberInfo[];
  lists: List[];
}

export interface CardComment {
  id: number;
  cardId: number;
  userId: number;
  userEmail: string;
  body: string;
  createdAt: string;
}

export interface BoardSyncEvent {
  event: "board_sync";
  sourceSid: string | null;
  serverTimestamp: string;
  card: Card;
}

export interface CardUpdateRejectedEvent {
  reason:
    | "version_conflict"
    | "card_not_found"
    | "invalid_list"
    | "invalid_payload"
    | "no_changes"
    | "server_error";
  cardId?: number;
  expectedVersion?: number;
  currentVersion?: number;
  message: string;
  latestCard?: Card | null;
}

export interface UnauthorizedActionEvent {
  reason: string;
  role?: WorkspaceRole | null;
  cardId?: number;
  message: string;
  latestCard?: Card | null;
}

export interface ActivityLogEntry {
  id: number;
  boardId: number;
  cardId: number | null;
  userId: number;
  userEmail: string;
  actionType: string;
  previousState: Partial<Card> | null;
  newState: Partial<Card> | null;
  isUndone: boolean;
  createdAt: string;
}

export interface AppNotification {
  id: number;
  userId: number;
  cardId: number | null;
  type: string;
  message: string;
  isRead: boolean;
  createdAt: string;
}

export type DueDateFilter = "all" | "overdue" | "due_this_week" | "no_due_date";

export interface BoardFilters {
  query: string;
  assigneeId: number | "all" | "unassigned";
  label: string;
  dueFilter: DueDateFilter;
}
