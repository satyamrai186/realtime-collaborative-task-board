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
    cardId: { type: Schema.Types.ObjectId, ref: "Card", default: null },
    type: { type: String, required: true },
    message: { type: String, required: true },
    isRead: { type: Boolean, default: false },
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
meetingParticipantSchema.index({ meetingId: 1, userId: 1 }, { unique: true });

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
  };
}

export function serializeCard(card, reactions = []) {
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
    attachments: Array.isArray(card.attachments)
      ? card.attachments.map((att) => ({
          fileId: String(att.fileId),
          fileName: att.fileName,
          mimeType: att.mimeType,
          size: att.size,
          uploadedBy: String(att.uploadedBy),
          uploadedByEmail: att.uploadedByEmail ?? null,
          uploadedAt: att.uploadedAt ? new Date(att.uploadedAt).toISOString() : new Date().toISOString(),
        }))
      : [],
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
    cardId: notif.cardId ? String(notif.cardId) : null,
    type: notif.type,
    message: notif.message,
    isRead: Boolean(notif.isRead),
    createdAt: new Date(notif.createdAt).toISOString(),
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
