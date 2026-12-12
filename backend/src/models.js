import mongoose from "mongoose";

const { Schema } = mongoose;

export const WORKSPACE_ROLES = ["Owner", "Admin", "Member", "Viewer"];
export const EDITABLE_ROLES = new Set(["Owner", "Admin", "Member"]);
export const ALLOWED_REACTIONS = ["👍", "❤️", "🔥", "😂", "👏", "🚀", "🎉"];

const AVATAR_PALETTE = [
  "#4f46e5",
  "#0284c7",
  "#059669",
  "#d97706",
  "#dc2626",
  "#7c3aed",
  "#db2777",
  "#0d9488",
];

export function deriveAvatarColor(email = "") {
  let hash = 0;
  for (let i = 0; i < email.length; i += 1) {
    hash = (hash * 31 + email.charCodeAt(i)) >>> 0;
  }
  return AVATAR_PALETTE[hash % AVATAR_PALETTE.length];
}

export function deriveDisplayName(userOrEmail) {
  if (!userOrEmail) return "User";
  if (typeof userOrEmail === "string") {
    return userOrEmail.split("@")[0] || userOrEmail;
  }
  if (userOrEmail.name && String(userOrEmail.name).trim()) {
    return String(userOrEmail.name).trim();
  }
  if (userOrEmail.email) {
    return String(userOrEmail.email).split("@")[0] || String(userOrEmail.email);
  }
  return "User";
}

const userSchema = new Schema(
  {
    email: { type: String, required: true, unique: true, lowercase: true, trim: true },
    passwordHash: { type: String, required: true },
    name: { type: String, trim: true, default: null },
    avatarColor: { type: String, default: null },
    notificationPreferences: {
      reactions: { type: Boolean, default: true },
      mentions: { type: Boolean, default: true },
      assignments: { type: Boolean, default: true },
      dueSoon: { type: Boolean, default: true },
    },
    pomodoroSettings: {
      workMinutes: { type: Number, default: 25, min: 1, max: 120 },
      shortBreakMinutes: { type: Number, default: 5, min: 1, max: 60 },
      longBreakMinutes: { type: Number, default: 15, min: 1, max: 90 },
      autoSwitch: { type: Boolean, default: true },
      muted: { type: Boolean, default: false },
      workCyclesCompleted: { type: Number, default: 0, min: 0 },
    },
  },
  { versionKey: false }
);

const workspaceSchema = new Schema(
  {
    name: { type: String, required: true, trim: true },
  },
  { versionKey: false }
);

const workspaceMemberSchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, ref: "User", required: true, index: true },
    workspaceId: { type: Schema.Types.ObjectId, ref: "Workspace", required: true, index: true },
    role: { type: String, enum: WORKSPACE_ROLES, required: true, default: "Member" },
    joinedAt: { type: Date, default: () => new Date() },
  },
  { versionKey: false }
);
workspaceMemberSchema.index({ workspaceId: 1, userId: 1 }, { unique: true });

const boardSchema = new Schema(
  {
    title: { type: String, required: true, trim: true },
    workspaceId: { type: Schema.Types.ObjectId, ref: "Workspace", required: true, index: true },
  },
  { versionKey: false }
);

const listSchema = new Schema(
  {
    title: { type: String, required: true, trim: true },
    boardId: { type: Schema.Types.ObjectId, ref: "Board", required: true, index: true },
    position: { type: Number, required: true, default: 0 },
  },
  { versionKey: false }
);

const attachmentSubSchema = new Schema(
  {
    fileId: { type: Schema.Types.ObjectId, ref: "UploadedFile", required: true },
    fileName: { type: String, required: true },
    mimeType: { type: String, required: true },
    size: { type: Number, required: true },
    uploadedBy: { type: Schema.Types.ObjectId, ref: "User", required: true },
    uploadedByEmail: { type: String, default: null },
    uploadedAt: { type: Date, default: () => new Date() },
  },
  { _id: false }
);

const taskAttachmentSchema = new Schema(
  {
    taskId: { type: Schema.Types.ObjectId, ref: "Card", required: true, index: true },
    workspaceId: { type: Schema.Types.ObjectId, ref: "Workspace", required: true, index: true },
    boardId: { type: Schema.Types.ObjectId, ref: "Board", required: true, index: true },
    uploadedBy: { type: Schema.Types.ObjectId, ref: "User", required: true, index: true },
    originalFileName: { type: String, required: true, trim: true },
    storedFileName: { type: String, required: true, unique: true },
    fileType: {
      type: String,
      enum: ["pdf", "image", "doc", "text", "excel", "powerpoint"],
      required: true,
    },
    mimeType: { type: String, required: true },
    fileSize: { type: Number, required: true },
    storagePath: { type: String, required: true },
  },
  { versionKey: false, timestamps: true }
);
taskAttachmentSchema.index({ taskId: 1, createdAt: 1 });
taskAttachmentSchema.index({ workspaceId: 1, createdAt: -1 });

const cardSchema = new Schema(
  {
    title: { type: String, required: true, trim: true },
    description: { type: String, default: null },
    listId: { type: Schema.Types.ObjectId, ref: "List", required: true, index: true },
    position: { type: Number, required: true, default: 0 },
    version: { type: Number, required: true, default: 1 },
    assigneeId: { type: Schema.Types.ObjectId, ref: "User", default: null, index: true },
    labels: { type: [String], default: [] },
    dueDate: { type: Date, default: null, index: true },
    priority: { type: String, enum: ["High", "Medium", "Low", null], default: null },
    estimatedTime: { type: String, default: null },
    category: { type: String, default: null },
    requiredSkills: { type: [String], default: [] },
    dependencies: { type: [String], default: [] },
    isCompleted: { type: Boolean, default: false, index: true },
    completedAt: { type: Date, default: null },
    completedBy: { type: Schema.Types.ObjectId, ref: "User", default: null },
    attachments: { type: [attachmentSubSchema], default: [] },
  },
  { versionKey: false }
);

const commentSchema = new Schema(
  {
    cardId: { type: Schema.Types.ObjectId, ref: "Card", required: true, index: true },
    userId: { type: Schema.Types.ObjectId, ref: "User", required: true, index: true },
    body: { type: String, required: true },
    createdAt: { type: Date, default: () => new Date(), index: true },
  },
  { versionKey: false }
);

const activityLogSchema = new Schema(
  {
    workspaceId: { type: Schema.Types.ObjectId, ref: "Workspace", default: null, index: true },
    boardId: { type: Schema.Types.ObjectId, ref: "Board", default: null, index: true },
    cardId: { type: Schema.Types.ObjectId, ref: "Card", default: null, index: true },
    userId: { type: Schema.Types.ObjectId, ref: "User", required: true, index: true },
    actionType: { type: String, required: true, index: true },
    details: { type: String, default: null },
    metadata: { type: Schema.Types.Mixed, default: null },
    previousState: { type: Schema.Types.Mixed, default: null },
    newState: { type: Schema.Types.Mixed, default: null },
    isUndone: { type: Boolean, default: false, index: true },
    createdAt: { type: Date, default: () => new Date(), index: true },
  },
  { versionKey: false }
);
activityLogSchema.index({ workspaceId: 1, createdAt: -1 });
activityLogSchema.index({ boardId: 1, createdAt: -1 });

const notificationSchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, ref: "User", required: true, index: true },
    workspaceId: { type: Schema.Types.ObjectId, ref: "Workspace", default: null, index: true },
    cardId: { type: Schema.Types.ObjectId, ref: "Card", default: null },
    reminderId: { type: Schema.Types.ObjectId, ref: "Reminder", default: null, index: true },
    type: { type: String, required: true },
    message: { type: String, required: true },
    isRead: { type: Boolean, default: false },
    isDismissed: { type: Boolean, default: false, index: true },
    createdAt: { type: Date, default: () => new Date(), index: true },
  },
  { versionKey: false }
);

const uploadedFileSchema = new Schema(
  {
    workspaceId: { type: Schema.Types.ObjectId, ref: "Workspace", required: true, index: true },
    uploadedBy: { type: Schema.Types.ObjectId, ref: "User", required: true },
    originalName: { type: String, required: true, trim: true },
    mimeType: { type: String, required: true },
    size: { type: Number, required: true },
    data: { type: Buffer, required: true },
    createdAt: { type: Date, default: () => new Date(), index: true },
  },
  { versionKey: false }
);

const readCursorSubSchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, ref: "User", required: true },
    lastReadAt: { type: Date, required: true, default: () => new Date() },
  },
  { _id: false }
);

const conversationSchema = new Schema(
  {
    workspaceId: { type: Schema.Types.ObjectId, ref: "Workspace", required: true, index: true },
    type: { type: String, enum: ["group", "direct"], required: true },
    name: { type: String, trim: true, default: null },
    participants: [{ type: Schema.Types.ObjectId, ref: "User", index: true }],
    directKey: { type: String, default: null },
    createdBy: { type: Schema.Types.ObjectId, ref: "User", default: null },
    readCursors: { type: [readCursorSubSchema], default: [] },
    lastMessageAt: { type: Date, default: () => new Date(), index: true },
    createdAt: { type: Date, default: () => new Date() },
  },
  { versionKey: false }
);
conversationSchema.index(
  { directKey: 1 },
  { unique: true, partialFilterExpression: { directKey: { $type: "string" } } }
);
conversationSchema.index(
  { workspaceId: 1, type: 1 },
  { partialFilterExpression: { type: "group" } }
);

const chatAttachmentSubSchema = new Schema(
  {
    fileId: { type: Schema.Types.ObjectId, ref: "UploadedFile", required: true },
    fileName: { type: String, required: true },
    mimeType: { type: String, required: true },
    size: { type: Number, required: true },
  },
  { _id: false }
);

const chatMessageSchema = new Schema(
  {
    conversationId: { type: Schema.Types.ObjectId, ref: "Conversation", required: true, index: true },
    workspaceId: { type: Schema.Types.ObjectId, ref: "Workspace", required: true, index: true },
    senderId: { type: Schema.Types.ObjectId, ref: "User", required: true, index: true },
    clientMessageId: { type: String, default: null },
    body: { type: String, default: "" },
    attachments: { type: [chatAttachmentSubSchema], default: [] },
    isEdited: { type: Boolean, default: false },
    editedAt: { type: Date, default: null },
    isDeleted: { type: Boolean, default: false },
    deletedAt: { type: Date, default: null },
    createdAt: { type: Date, default: () => new Date(), index: true },
  },
  { versionKey: false }
);
chatMessageSchema.index({ conversationId: 1, createdAt: -1 });
chatMessageSchema.index(
  { conversationId: 1, senderId: 1, clientMessageId: 1 },
  {
    unique: true,
    partialFilterExpression: { clientMessageId: { $type: "string" } },
  }
);

const meetingSchema = new Schema(
  {
    workspaceId: { type: Schema.Types.ObjectId, ref: "Workspace", required: true, index: true },
    boardId: { type: Schema.Types.ObjectId, ref: "Board", default: null },
    title: { type: String, required: true, trim: true },
    inviteCode: { type: String, required: true, unique: true, index: true },
    createdBy: { type: Schema.Types.ObjectId, ref: "User", required: true },
    status: { type: String, enum: ["active", "ended"], default: "active", index: true },
    startedAt: { type: Date, default: () => new Date() },
    endedAt: { type: Date, default: null },
  },
  { versionKey: false }
);

const meetingParticipantSchema = new Schema(
  {
    meetingId: { type: Schema.Types.ObjectId, ref: "Meeting", required: true, index: true },
    userId: { type: Schema.Types.ObjectId, ref: "User", required: true, index: true },
    socketId: { type: String, default: null },
    isAudioOn: { type: Boolean, default: true },
    isVideoOn: { type: Boolean, default: true },
    isScreenSharing: { type: Boolean, default: false },
    status: { type: String, enum: ["joined", "left"], default: "joined", index: true },
    joinedAt: { type: Date, default: () => new Date() },
    leftAt: { type: Date, default: null },
  },
  { versionKey: false }
);
meetingParticipantSchema.index(
  { meetingId: 1, socketId: 1 },
  { unique: true, partialFilterExpression: { socketId: { $type: "string" } } }
);
meetingParticipantSchema.index({ meetingId: 1, userId: 1 });

const taskCompletionSchema = new Schema(
  {
    cardId: { type: Schema.Types.ObjectId, ref: "Card", required: true, unique: true, index: true },
    workspaceId: { type: Schema.Types.ObjectId, ref: "Workspace", required: true, index: true },
    boardId: { type: Schema.Types.ObjectId, ref: "Board", required: true, index: true },
    userId: { type: Schema.Types.ObjectId, ref: "User", required: true, index: true },
    completedBy: { type: Schema.Types.ObjectId, ref: "User", required: true },
    basePoints: { type: Number, required: true, default: 0 },
    bonusPoints: { type: Number, required: true, default: 0 },
    totalPoints: { type: Number, required: true, default: 0 },
    onTime: { type: Boolean, default: false },
    isActive: { type: Boolean, default: true, index: true },
    completedAt: { type: Date, required: true, default: () => new Date(), index: true },
    reopenedAt: { type: Date, default: null },
  },
  { versionKey: false }
);
taskCompletionSchema.index({ workspaceId: 1, userId: 1, isActive: 1 });

const userPointsSchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, ref: "User", required: true, index: true },
    workspaceId: { type: Schema.Types.ObjectId, ref: "Workspace", required: true, index: true },
    totalCompleted: { type: Number, default: 0 },
    weeklyCompleted: { type: Number, default: 0 },
    monthlyCompleted: { type: Number, default: 0 },
    onTimeCompleted: { type: Number, default: 0 },
    score: { type: Number, default: 0, index: true },
    weeklyScore: { type: Number, default: 0 },
    monthlyScore: { type: Number, default: 0 },
    updatedAt: { type: Date, default: () => new Date() },
  },
  { versionKey: false }
);
userPointsSchema.index({ workspaceId: 1, userId: 1 }, { unique: true });

const achievementSchema = new Schema(
  {
    code: { type: String, required: true, unique: true, index: true },
    name: { type: String, required: true },
    description: { type: String, required: true },
    icon: { type: String, required: true },
    criteria: { type: String, required: true },
  },
  { versionKey: false }
);

const userAchievementSchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, ref: "User", required: true, index: true },
    workspaceId: { type: Schema.Types.ObjectId, ref: "Workspace", required: true, index: true },
    achievementId: { type: Schema.Types.ObjectId, ref: "Achievement", required: true, index: true },
    code: { type: String, required: true },
    unlockedAt: { type: Date, default: () => new Date() },
  },
  { versionKey: false }
);
userAchievementSchema.index(
  { workspaceId: 1, userId: 1, achievementId: 1 },
  { unique: true }
);

const taskReactionSchema = new Schema(
  {
    workspaceId: { type: Schema.Types.ObjectId, ref: "Workspace", required: true, index: true },
    boardId: { type: Schema.Types.ObjectId, ref: "Board", required: true, index: true },
    cardId: { type: Schema.Types.ObjectId, ref: "Card", required: true, index: true },
    userId: { type: Schema.Types.ObjectId, ref: "User", required: true, index: true },
    emoji: { type: String, enum: ALLOWED_REACTIONS, required: true },
    createdAt: { type: Date, default: () => new Date() },
  },
  { versionKey: false }
);
taskReactionSchema.index({ cardId: 1, userId: 1, emoji: 1 }, { unique: true });

export const REMINDER_TYPES = [
  "before_24h",
  "before_12h",
  "before_1h",
  "before_15m",
  "custom",
];

const timeEntrySchema = new Schema(
  {
    taskId: { type: Schema.Types.ObjectId, ref: "Card", required: true, index: true },
    taskTitleSnapshot: { type: String, trim: true, default: "" },
    boardId: { type: Schema.Types.ObjectId, ref: "Board", required: true, index: true },
    workspaceId: { type: Schema.Types.ObjectId, ref: "Workspace", required: true, index: true },
    userId: { type: Schema.Types.ObjectId, ref: "User", required: true },
    startTime: { type: Date, required: true, default: () => new Date() },
    lastResumedAt: { type: Date, default: null },
    endTime: { type: Date, default: null },
    duration: { type: Number, required: true, default: 0, min: 0 }, // accumulated seconds
    status: {
      type: String,
      enum: ["running", "paused", "stopped"],
      required: true,
      default: "running",
      index: true,
    },
    createdAt: { type: Date, default: () => new Date(), index: true },
  },
  { versionKey: false }
);
timeEntrySchema.index(
  { userId: 1 },
  {
    name: "uniq_active_time_entry_user",
    unique: true,
    partialFilterExpression: { status: { $in: ["running", "paused"] } },
  }
);
timeEntrySchema.index({ workspaceId: 1, startTime: -1 });
timeEntrySchema.index({ taskId: 1, startTime: -1 });
timeEntrySchema.index({ userId: 1, startTime: -1 });

const pomodoroSessionSchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, ref: "User", required: true },
    workspaceId: { type: Schema.Types.ObjectId, ref: "Workspace", default: null, index: true },
    taskId: { type: Schema.Types.ObjectId, ref: "Card", default: null, index: true },
    taskTitleSnapshot: { type: String, trim: true, default: null },
    sessionType: {
      type: String,
      enum: ["work", "short_break", "long_break"],
      required: true,
      default: "work",
    },
    plannedDuration: { type: Number, required: true, min: 1 }, // target seconds
    duration: { type: Number, required: true, default: 0, min: 0 }, // elapsed/completed seconds
    startedAt: { type: Date, required: true, default: () => new Date() },
    pausedAt: { type: Date, default: null },
    elapsedBeforePause: { type: Number, default: 0, min: 0 },
    endsAt: { type: Date, default: null },
    completedAt: { type: Date, default: null, index: true },
    status: {
      type: String,
      enum: ["running", "paused", "completed", "cancelled"],
      required: true,
      default: "running",
      index: true,
    },
  },
  { versionKey: false }
);
pomodoroSessionSchema.index(
  { userId: 1 },
  {
    name: "uniq_active_pomodoro_user",
    unique: true,
    partialFilterExpression: { status: { $in: ["running", "paused"] } },
  }
);
pomodoroSessionSchema.index({ userId: 1, completedAt: -1 });
pomodoroSessionSchema.index({ userId: 1, startedAt: -1 });

const dailyGoalSchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, ref: "User", required: true, index: true },
    date: { type: String, required: true, index: true }, // YYYY-MM-DD in user's local calendar date
    taskTarget: { type: Number, required: true, default: 5, min: 1, max: 100 },
    focusTimeTarget: { type: Number, required: true, default: 240, min: 10, max: 1440 }, // minutes
    pomodoroTarget: { type: Number, required: true, default: 8, min: 1, max: 60 },
    shareWithTeam: { type: Boolean, default: false },
  },
  { versionKey: false, timestamps: true }
);
dailyGoalSchema.index({ userId: 1, date: 1 }, { unique: true });

const reminderSchema = new Schema(
  {
    taskId: { type: Schema.Types.ObjectId, ref: "Card", required: true, index: true },
    boardId: { type: Schema.Types.ObjectId, ref: "Board", required: true, index: true },
    workspaceId: { type: Schema.Types.ObjectId, ref: "Workspace", required: true, index: true },
    userId: { type: Schema.Types.ObjectId, ref: "User", required: true, index: true },
    createdBy: { type: Schema.Types.ObjectId, ref: "User", required: true },
    reminderTime: { type: Date, required: true, index: true },
    offsetMinutes: { type: Number, default: null },
    notificationType: {
      type: String,
      enum: REMINDER_TYPES,
      required: true,
    },
    status: {
      type: String,
      enum: ["pending", "processing", "delivered", "cancelled", "failed"],
      required: true,
      default: "pending",
      index: true,
    },
    attempts: { type: Number, default: 0 },
    lastError: { type: String, default: null },
    nextRetryAt: { type: Date, default: null, index: true },
    deliveredAt: { type: Date, default: null },
    createdAt: { type: Date, default: () => new Date() },
  },
  { versionKey: false }
);
reminderSchema.index({ status: 1, reminderTime: 1, nextRetryAt: 1 });
reminderSchema.index({ workspaceId: 1, status: 1, reminderTime: 1 });
reminderSchema.index(
  { taskId: 1, userId: 1, notificationType: 1, reminderTime: 1 },
  {
    unique: true,
    partialFilterExpression: {
      status: { $in: ["pending", "processing", "delivered", "failed"] },
    },
  }
);

export const User = mongoose.models.User || mongoose.model("User", userSchema);
export const Workspace = mongoose.models.Workspace || mongoose.model("Workspace", workspaceSchema);
export const WorkspaceMember =
  mongoose.models.WorkspaceMember || mongoose.model("WorkspaceMember", workspaceMemberSchema);
export const Board = mongoose.models.Board || mongoose.model("Board", boardSchema);
export const List = mongoose.models.List || mongoose.model("List", listSchema);
export const Card = mongoose.models.Card || mongoose.model("Card", cardSchema);
export const Comment = mongoose.models.Comment || mongoose.model("Comment", commentSchema);
export const ActivityLog =
  mongoose.models.ActivityLog || mongoose.model("ActivityLog", activityLogSchema);
export const Notification =
  mongoose.models.Notification || mongoose.model("Notification", notificationSchema);
export const UploadedFile =
  mongoose.models.UploadedFile || mongoose.model("UploadedFile", uploadedFileSchema);
export const Conversation =
  mongoose.models.Conversation || mongoose.model("Conversation", conversationSchema);
export const ChatMessage =
  mongoose.models.ChatMessage || mongoose.model("ChatMessage", chatMessageSchema);
export const Meeting = mongoose.models.Meeting || mongoose.model("Meeting", meetingSchema);
export const MeetingParticipant =
  mongoose.models.MeetingParticipant ||
  mongoose.model("MeetingParticipant", meetingParticipantSchema);
export const TaskCompletion =
  mongoose.models.TaskCompletion || mongoose.model("TaskCompletion", taskCompletionSchema);
export const UserPoints =
  mongoose.models.UserPoints || mongoose.model("UserPoints", userPointsSchema);
export const Achievement =
  mongoose.models.Achievement || mongoose.model("Achievement", achievementSchema);
export const UserAchievement =
  mongoose.models.UserAchievement || mongoose.model("UserAchievement", userAchievementSchema);
export const TaskReaction =
  mongoose.models.TaskReaction || mongoose.model("TaskReaction", taskReactionSchema);
export const TaskAttachment =
  mongoose.models.TaskAttachment || mongoose.model("TaskAttachment", taskAttachmentSchema);
export const TimeEntry =
  mongoose.models.TimeEntry || mongoose.model("TimeEntry", timeEntrySchema);
export const PomodoroSession =
  mongoose.models.PomodoroSession || mongoose.model("PomodoroSession", pomodoroSessionSchema);
export const DailyGoal =
  mongoose.models.DailyGoal || mongoose.model("DailyGoal", dailyGoalSchema);
export const Reminder =
  mongoose.models.Reminder || mongoose.model("Reminder", reminderSchema);

export function serializeTaskAttachment(att) {
  const populatedUser =
    att.uploadedBy && typeof att.uploadedBy === "object" && "email" in att.uploadedBy
      ? att.uploadedBy
      : null;

  const email = populatedUser ? populatedUser.email : "Unknown";
  const fileType = att.fileType;
  return {
    id: String(att._id),
    taskId: String(att.taskId),
    workspaceId: String(att.workspaceId),
    boardId: String(att.boardId),
    uploadedBy: populatedUser ? String(populatedUser._id) : String(att.uploadedBy),
    uploadedByEmail: email,
    uploadedByName: populatedUser ? deriveDisplayName(populatedUser) : "User",
    uploadedByAvatarColor: populatedUser
      ? populatedUser.avatarColor || deriveAvatarColor(email)
      : "#64748b",
    originalFileName: att.originalFileName,
    fileType,
    mimeType: att.mimeType,
    fileSize: att.fileSize,
    previewSupported: fileType === "image" || fileType === "pdf" || fileType === "text",
    createdAt: new Date(att.createdAt).toISOString(),
    updatedAt: new Date(att.updatedAt || att.createdAt).toISOString(),
  };
}

export function serializePomodoroSettings(user) {
  const s = user?.pomodoroSettings || {};
  return {
    workMinutes: Number(s.workMinutes) > 0 ? Number(s.workMinutes) : 25,
    shortBreakMinutes: Number(s.shortBreakMinutes) > 0 ? Number(s.shortBreakMinutes) : 5,
    longBreakMinutes: Number(s.longBreakMinutes) > 0 ? Number(s.longBreakMinutes) : 15,
    autoSwitch: s.autoSwitch !== false,
    muted: Boolean(s.muted),
    workCyclesCompleted: Number(s.workCyclesCompleted) || 0,
  };
}

export function serializeUserProfile(user) {
  if (!user) return null;
  const email = user.email || "";
  return {
    id: String(user._id),
    email,
    name: deriveDisplayName(user),
    avatarColor: user.avatarColor || deriveAvatarColor(email),
    notificationPreferences: {
      reactions: user.notificationPreferences?.reactions !== false,
      mentions: user.notificationPreferences?.mentions !== false,
      assignments: user.notificationPreferences?.assignments !== false,
      dueSoon: user.notificationPreferences?.dueSoon !== false,
    },
    pomodoroSettings: serializePomodoroSettings(user),
  };
}

export function serializeCard(card, reactions = [], attachments = null) {
  const populatedAssignee =
    card.assigneeId && typeof card.assigneeId === "object" && "email" in card.assigneeId
      ? card.assigneeId
      : null;

  return {
    id: String(card._id),
    title: card.title,
    description: card.description ?? null,
    listId: String(card.listId),
    position: card.position,
    version: card.version,
    assigneeId: populatedAssignee
      ? String(populatedAssignee._id)
      : card.assigneeId
        ? String(card.assigneeId)
        : null,
    assigneeEmail: populatedAssignee ? populatedAssignee.email : null,
    assigneeName: populatedAssignee ? deriveDisplayName(populatedAssignee) : null,
    labels: Array.isArray(card.labels) ? [...card.labels] : [],
    dueDate: card.dueDate ? new Date(card.dueDate).toISOString() : null,
    priority: card.priority ?? null,
    estimatedTime: card.estimatedTime ?? null,
    category: card.category ?? null,
    requiredSkills: Array.isArray(card.requiredSkills) ? [...card.requiredSkills] : [],
    dependencies: Array.isArray(card.dependencies) ? [...card.dependencies] : [],
    isCompleted: Boolean(card.isCompleted),
    completedAt: card.completedAt ? new Date(card.completedAt).toISOString() : null,
    completedBy: card.completedBy ? String(card.completedBy) : null,
    attachments: Array.isArray(attachments) ? attachments : [],
    reactions,
  };
}

export function serializeComment(comment) {
  const populatedUser =
    comment.userId && typeof comment.userId === "object" && "email" in comment.userId
      ? comment.userId
      : null;

  return {
    id: String(comment._id),
    cardId: String(comment.cardId),
    userId: populatedUser ? String(populatedUser._id) : String(comment.userId),
    userEmail: populatedUser ? populatedUser.email : "Unknown",
    userName: populatedUser ? deriveDisplayName(populatedUser) : "User",
    userAvatarColor: populatedUser
      ? populatedUser.avatarColor || deriveAvatarColor(populatedUser.email)
      : "#64748b",
    body: comment.body,
    createdAt: new Date(comment.createdAt).toISOString(),
  };
}

export function serializeActivity(entry) {
  const populatedUser =
    entry.userId && typeof entry.userId === "object" && "email" in entry.userId
      ? entry.userId
      : null;

  const email = populatedUser ? populatedUser.email : "Unknown";
  return {
    id: String(entry._id),
    workspaceId: entry.workspaceId ? String(entry.workspaceId) : null,
    boardId: entry.boardId ? String(entry.boardId) : null,
    cardId: entry.cardId ? String(entry.cardId) : null,
    userId: populatedUser ? String(populatedUser._id) : String(entry.userId),
    userEmail: email,
    userName: populatedUser ? deriveDisplayName(populatedUser) : "User",
    userAvatarColor: populatedUser
      ? populatedUser.avatarColor || deriveAvatarColor(email)
      : "#64748b",
    actionType: entry.actionType,
    details: entry.details ?? null,
    metadata: entry.metadata ?? null,
    previousState: entry.previousState ?? null,
    newState: entry.newState ?? null,
    isUndone: Boolean(entry.isUndone),
    createdAt: new Date(entry.createdAt).toISOString(),
  };
}

export function serializeNotification(notif) {
  return {
    id: String(notif._id),
    userId: String(notif.userId),
    workspaceId: notif.workspaceId ? String(notif.workspaceId) : null,
    cardId: notif.cardId ? String(notif.cardId) : null,
    reminderId: notif.reminderId ? String(notif.reminderId) : null,
    type: notif.type,
    message: notif.message,
    isRead: Boolean(notif.isRead),
    isDismissed: Boolean(notif.isDismissed),
    createdAt: new Date(notif.createdAt).toISOString(),
  };
}

export function computeLiveTimeEntryDuration(entry, nowMs = Date.now()) {
  const base = Number(entry.duration) || 0;
  if (entry.status === "running" && entry.lastResumedAt) {
    const activeMs = Math.max(0, nowMs - new Date(entry.lastResumedAt).getTime());
    return base + Math.floor(activeMs / 1000);
  }
  return base;
}

export function serializeTimeEntry(entry, nowMs = Date.now()) {
  const populatedUser =
    entry.userId && typeof entry.userId === "object" && "email" in entry.userId
      ? entry.userId
      : null;
  const populatedTask =
    entry.taskId && typeof entry.taskId === "object" && "title" in entry.taskId
      ? entry.taskId
      : null;

  const email = populatedUser ? populatedUser.email : "";
  const taskId = populatedTask ? String(populatedTask._id) : String(entry.taskId);
  const taskTitle = populatedTask
    ? populatedTask.title
    : entry.taskTitleSnapshot || "Deleted Task";

  return {
    id: String(entry._id),
    taskId,
    taskTitle,
    boardId: String(entry.boardId),
    workspaceId: String(entry.workspaceId),
    userId: populatedUser ? String(populatedUser._id) : String(entry.userId),
    memberEmail: email,
    memberName: populatedUser ? deriveDisplayName(populatedUser) : "User",
    memberAvatarColor: populatedUser
      ? populatedUser.avatarColor || deriveAvatarColor(email)
      : "#64748b",
    startTime: new Date(entry.startTime).toISOString(),
    lastResumedAt: entry.lastResumedAt ? new Date(entry.lastResumedAt).toISOString() : null,
    endTime: entry.endTime ? new Date(entry.endTime).toISOString() : null,
    duration: computeLiveTimeEntryDuration(entry, nowMs),
    accumulatedDuration: Number(entry.duration) || 0,
    status: entry.status,
    createdAt: new Date(entry.createdAt).toISOString(),
  };
}

export function serializePomodoroSession(session, nowMs = Date.now()) {
  const populatedTask =
    session.taskId && typeof session.taskId === "object" && "title" in session.taskId
      ? session.taskId
      : null;

  let remainingSeconds = 0;
  if (session.status === "running" && session.endsAt) {
    remainingSeconds = Math.max(
      0,
      Math.ceil((new Date(session.endsAt).getTime() - nowMs) / 1000)
    );
  } else if (session.status === "paused") {
    remainingSeconds = Math.max(
      0,
      Number(session.plannedDuration) - (Number(session.elapsedBeforePause) || 0)
    );
  }

  return {
    id: String(session._id),
    userId: String(session.userId),
    workspaceId: session.workspaceId ? String(session.workspaceId) : null,
    taskId: populatedTask
      ? String(populatedTask._id)
      : session.taskId
        ? String(session.taskId)
        : null,
    taskTitle: populatedTask
      ? populatedTask.title
      : session.taskTitleSnapshot || null,
    sessionType: session.sessionType,
    plannedDuration: Number(session.plannedDuration),
    duration: Number(session.duration) || 0,
    remainingSeconds,
    elapsedBeforePause: Number(session.elapsedBeforePause) || 0,
    startedAt: new Date(session.startedAt).toISOString(),
    pausedAt: session.pausedAt ? new Date(session.pausedAt).toISOString() : null,
    endsAt: session.endsAt ? new Date(session.endsAt).toISOString() : null,
    completedAt: session.completedAt ? new Date(session.completedAt).toISOString() : null,
    status: session.status,
  };
}

export function serializeDailyGoal(goal) {
  const populatedUser =
    goal.userId && typeof goal.userId === "object" && "email" in goal.userId
      ? goal.userId
      : null;
  const email = populatedUser ? populatedUser.email : "";
  return {
    id: String(goal._id),
    userId: populatedUser ? String(populatedUser._id) : String(goal.userId),
    memberName: populatedUser ? deriveDisplayName(populatedUser) : undefined,
    memberEmail: populatedUser ? email : undefined,
    memberAvatarColor: populatedUser
      ? populatedUser.avatarColor || deriveAvatarColor(email)
      : undefined,
    date: goal.date,
    taskTarget: Number(goal.taskTarget) || 5,
    focusTimeTarget: Number(goal.focusTimeTarget) || 240,
    pomodoroTarget: Number(goal.pomodoroTarget) || 8,
    shareWithTeam: Boolean(goal.shareWithTeam),
    createdAt: new Date(goal.createdAt || Date.now()).toISOString(),
    updatedAt: new Date(goal.updatedAt || Date.now()).toISOString(),
  };
}

export function serializeReminder(rem) {
  const populatedUser =
    rem.userId && typeof rem.userId === "object" && "email" in rem.userId
      ? rem.userId
      : null;
  const populatedTask =
    rem.taskId && typeof rem.taskId === "object" && "title" in rem.taskId
      ? rem.taskId
      : null;
  const email = populatedUser ? populatedUser.email : "";

  return {
    id: String(rem._id),
    taskId: populatedTask ? String(populatedTask._id) : String(rem.taskId),
    taskTitle: populatedTask ? populatedTask.title : undefined,
    taskDueDate:
      populatedTask && populatedTask.dueDate
        ? new Date(populatedTask.dueDate).toISOString()
        : undefined,
    taskCompleted: populatedTask ? Boolean(populatedTask.isCompleted) : undefined,
    boardId: String(rem.boardId),
    workspaceId: String(rem.workspaceId),
    userId: populatedUser ? String(populatedUser._id) : String(rem.userId),
    recipientName: populatedUser ? deriveDisplayName(populatedUser) : undefined,
    recipientEmail: populatedUser ? email : undefined,
    createdBy: String(rem.createdBy),
    reminderTime: new Date(rem.reminderTime).toISOString(),
    offsetMinutes: rem.offsetMinutes ?? null,
    notificationType: rem.notificationType,
    status: rem.status,
    attempts: Number(rem.attempts) || 0,
    lastError: rem.lastError ?? null,
    deliveredAt: rem.deliveredAt ? new Date(rem.deliveredAt).toISOString() : null,
    createdAt: new Date(rem.createdAt || Date.now()).toISOString(),
  };
}

export function serializeChatMessage(msg) {
  const populatedSender =
    msg.senderId && typeof msg.senderId === "object" && "email" in msg.senderId
      ? msg.senderId
      : null;
  const email = populatedSender ? populatedSender.email : "Unknown";

  return {
    id: String(msg._id),
    conversationId: String(msg.conversationId),
    workspaceId: String(msg.workspaceId),
    senderId: populatedSender ? String(populatedSender._id) : String(msg.senderId),
    senderEmail: email,
    senderName: populatedSender ? deriveDisplayName(populatedSender) : "User",
    senderAvatarColor: populatedSender
      ? populatedSender.avatarColor || deriveAvatarColor(email)
      : "#64748b",
    clientMessageId: msg.clientMessageId ?? null,
    body: msg.isDeleted ? "" : msg.body,
    attachments: msg.isDeleted
      ? []
      : Array.isArray(msg.attachments)
        ? msg.attachments.map((att) => ({
            fileId: String(att.fileId),
            fileName: att.fileName,
            mimeType: att.mimeType,
            size: att.size,
          }))
        : [],
    isEdited: Boolean(msg.isEdited),
    editedAt: msg.editedAt ? new Date(msg.editedAt).toISOString() : null,
    isDeleted: Boolean(msg.isDeleted),
    deletedAt: msg.deletedAt ? new Date(msg.deletedAt).toISOString() : null,
    createdAt: new Date(msg.createdAt).toISOString(),
  };
}
