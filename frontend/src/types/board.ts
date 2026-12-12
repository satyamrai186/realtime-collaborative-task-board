export type WorkspaceRole = "Owner" | "Admin" | "Member" | "Viewer";

export const REACTION_EMOJIS = [
  "👍",
  "❤️",
  "🔥",
  "😂",
  "👏",
  "🚀",
  "🎉",
] as const;

export type ReactionEmoji = (typeof REACTION_EMOJIS)[number];

export interface NotificationPreferences {
  reactions: boolean;
  mentions: boolean;
  assignments: boolean;
  dueSoon: boolean;
}

export interface AuthUser {
  id: string;
  email: string;
  name?: string;
  avatarColor?: string;
  notificationPreferences?: NotificationPreferences;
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
  name?: string;
  avatarColor?: string;
  role: WorkspaceRole;
  isOnline?: boolean;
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

export interface ReactionUser {
  userId: string;
  email: string;
  name: string;
  avatarColor: string;
}

export interface TaskReactionGroup {
  emoji: ReactionEmoji;
  count: number;
  users: ReactionUser[];
}

export interface CardAttachment {
  fileId: string;
  fileName: string;
  mimeType: string;
  size: number;
  uploadedBy: string;
  uploadedByEmail?: string | null;
  uploadedAt: string;
}

export interface Card {
  id: string;
  title: string;
  description: string | null;
  listId: string;
  position: number;
  version: number;
  assigneeId: string | null;
  assigneeEmail: string | null;
  assigneeName?: string | null;
  labels: string[];
  dueDate: string | null;
  priority?: TaskPriority | null;
  estimatedTime?: string | null;
  category?: string | null;
  requiredSkills?: string[];
  dependencies?: string[];
  isCompleted?: boolean;
  completedAt?: string | null;
  completedBy?: string | null;
  attachments?: CardAttachment[];
  reactions?: TaskReactionGroup[];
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
  userName?: string;
  userAvatarColor?: string;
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
  workspaceId?: string | null;
  boardId: string | null;
  cardId: string | null;
  userId: string;
  userEmail: string;
  userName?: string;
  userAvatarColor?: string;
  actionType: string;
  details?: string | null;
  metadata?: Record<string, unknown> | null;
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

// Chat Types
export interface ChatAttachment {
  fileId: string;
  fileName: string;
  mimeType: string;
  size: number;
}

export interface ChatParticipant {
  userId: string;
  email: string;
  name: string;
  avatarColor: string;
  isOnline: boolean;
}

export interface ChatMessage {
  id: string;
  conversationId: string;
  workspaceId: string;
  senderId: string;
  senderEmail: string;
  senderName: string;
  senderAvatarColor: string;
  clientMessageId: string | null;
  body: string;
  attachments: ChatAttachment[];
  isEdited: boolean;
  editedAt: string | null;
  isDeleted: boolean;
  deletedAt: string | null;
  createdAt: string;
}

export interface ChatConversation {
  id: string;
  workspaceId: string;
  type: "group" | "direct";
  name: string;
  participants: ChatParticipant[];
  unreadCount: number;
  lastMessageAt: string;
  lastMessage: ChatMessage | null;
}

// Meeting Types
export interface MeetingParticipantInfo {
  userId: string;
  email: string;
  name: string;
  avatarColor: string;
  socketId?: string | null;
  isAudioOn: boolean;
  isVideoOn: boolean;
  isScreenSharing: boolean;
  joinedAt?: string;
}

export interface WorkspaceMeeting {
  id: string;
  workspaceId: string;
  boardId: string | null;
  title: string;
  inviteCode: string;
  createdBy: string;
  createdByEmail: string | null;
  createdByName: string | null;
  status: "active" | "ended";
  startedAt: string;
  endedAt: string | null;
  participants: MeetingParticipantInfo[];
  participantCount: number;
}

export interface IceServerConfig {
  urls: string | string[];
  username?: string;
  credential?: string;
}

// Leaderboard Types
export type LeaderboardPeriod = "all" | "weekly" | "monthly";

export interface AchievementBadge {
  code: string;
  name: string;
  description: string;
  icon: string;
  criteria: string;
  unlockedAt?: string;
}

export interface LeaderboardEntry {
  userId: string;
  email: string;
  name: string;
  avatarColor: string;
  role: WorkspaceRole;
  rank: number;
  totalCompleted: number;
  weeklyCompleted: number;
  monthlyCompleted: number;
  onTimeCompleted: number;
  score: number;
  weeklyScore: number;
  monthlyScore: number;
  achievements: AchievementBadge[];
}
