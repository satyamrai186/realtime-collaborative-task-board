import mongoose from "mongoose";

const { Schema } = mongoose;

export const WORKSPACE_ROLES = ["Owner", "Admin", "Member", "Viewer"];
export const EDITABLE_ROLES = new Set(["Owner", "Admin", "Member"]);

const userSchema = new Schema(
  {
    email: { type: String, required: true, unique: true, lowercase: true, trim: true },
    passwordHash: { type: String, required: true },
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
    boardId: { type: Schema.Types.ObjectId, ref: "Board", required: true, index: true },
    cardId: { type: Schema.Types.ObjectId, ref: "Card", default: null, index: true },
    userId: { type: Schema.Types.ObjectId, ref: "User", required: true, index: true },
    actionType: { type: String, required: true },
    previousState: { type: Schema.Types.Mixed, default: null },
    newState: { type: Schema.Types.Mixed, default: null },
    isUndone: { type: Boolean, default: false, index: true },
    createdAt: { type: Date, default: () => new Date(), index: true },
  },
  { versionKey: false }
);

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

export function serializeCard(card) {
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
    labels: Array.isArray(card.labels) ? [...card.labels] : [],
    dueDate: card.dueDate ? new Date(card.dueDate).toISOString() : null,
    priority: card.priority ?? null,
    estimatedTime: card.estimatedTime ?? null,
    category: card.category ?? null,
    requiredSkills: Array.isArray(card.requiredSkills) ? [...card.requiredSkills] : [],
    dependencies: Array.isArray(card.dependencies) ? [...card.dependencies] : [],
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
    body: comment.body,
    createdAt: new Date(comment.createdAt).toISOString(),
  };
}

export function serializeActivity(entry) {
  const populatedUser =
    entry.userId && typeof entry.userId === "object" && "email" in entry.userId
      ? entry.userId
      : null;

  return {
    id: String(entry._id),
    boardId: String(entry.boardId),
    cardId: entry.cardId ? String(entry.cardId) : null,
    userId: populatedUser ? String(populatedUser._id) : String(entry.userId),
    userEmail: populatedUser ? populatedUser.email : "Unknown",
    actionType: entry.actionType,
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
