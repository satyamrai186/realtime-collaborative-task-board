export type WorkspaceRole = "Owner" | "Admin" | "Member" | "Viewer";

export interface AuthUser {
  id: string;
  email: string;
}

export interface WorkspaceSummary {
  id: string;
  name: string;
  role: WorkspaceRole;
  boards: { id: string; title: string }[];
}

export interface WorkspaceMemberInfo {
  userId: string;
  email: string;
  role: WorkspaceRole;
}

export type TaskPriority = "High" | "Medium" | "Low";

export type ProjectType =
  | "Web Development"
  | "Mobile App"
  | "Marketing"
  | "Research"
  | "College Project"
  | "Business"
  | "Other";

export interface Card {
  id: string;
  title: string;
  description: string | null;
  listId: string;
  position: number;
  version: number;
  assigneeId: string | null;
  assigneeEmail: string | null;
  labels: string[];
  dueDate: string | null;
  priority?: TaskPriority | null;
  estimatedTime?: string | null;
  category?: string | null;
  requiredSkills?: string[];
  dependencies?: string[];
}

export interface AITaskDraft {
  tempId: string;
  selected: boolean;
  title: string;
  description: string;
  priority: TaskPriority;
  estimatedTime: string;
  suggestedAssignee: string | null;
  assigneeId: string | null;
  category: string;
  suggestedDeadline: string | null;
  requiredSkills: string[];
  dependencies: string[];
  targetListName: string;
  listId: string;
}

export interface AITaskGeneratorInput {
  projectName: string;
  projectDescription: string;
  projectType: ProjectType;
  teamSize: string;
  projectDuration: string;
}

export interface List {
  id: string;
  title: string;
  boardId: string;
  position: number;
  cards: Card[];
}

export interface Board {
  id: string;
  title: string;
  workspaceId: string;
  currentUserRole: WorkspaceRole;
  members: WorkspaceMemberInfo[];
  lists: List[];
}

export interface CardComment {
  id: string;
  cardId: string;
  userId: string;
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
  cardId?: string;
  expectedVersion?: number;
  currentVersion?: number;
  message: string;
  latestCard?: Card | null;
}

export interface UnauthorizedActionEvent {
  reason: string;
  role?: WorkspaceRole | null;
  cardId?: string;
  message: string;
  latestCard?: Card | null;
}

export interface ActivityLogEntry {
  id: string;
  boardId: string;
  cardId: string | null;
  userId: string;
  userEmail: string;
  actionType: string;
  previousState: Partial<Card> | null;
  newState: Partial<Card> | null;
  isUndone: boolean;
  createdAt: string;
}

export interface AppNotification {
  id: string;
  userId: string;
  cardId: string | null;
  type: string;
  message: string;
  isRead: boolean;
  createdAt: string;
}

export type DueDateFilter = "all" | "overdue" | "due_this_week" | "no_due_date";

export interface BoardFilters {
  query: string;
  assigneeId: string; // "all" | "unassigned" | <userId>
  label: string;
  dueFilter: DueDateFilter;
}
