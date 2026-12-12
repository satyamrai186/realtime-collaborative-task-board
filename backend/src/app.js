import http from "node:http";
import bcrypt from "bcryptjs";
import cors from "cors";
import express from "express";
import jwt from "jsonwebtoken";
import mongoose from "mongoose";
import { Server as SocketIOServer } from "socket.io";

import {
  ActivityLog,
  Board,
  Card,
  Comment,
  EDITABLE_ROLES,
  List,
  Meeting,
  MeetingParticipant,
  Notification,
  TaskReaction,
  TimeEntry,
  User,
  WORKSPACE_ROLES,
  Workspace,
  WorkspaceMember,
  deriveAvatarColor,
  deriveDisplayName,
  serializeActivity,
  serializeCard,
  serializeComment,
  serializeNotification,
  serializeUserProfile,
} from "./models.js";
import {
  AIConfigError,
  AIUpstreamError,
  AIValidationError,
  createRateLimiter,
  generateProjectTasks,
  regenerateSingleTask,
  validateGeneratePayload,
  validateRegeneratePayload,
} from "./aiTaskGenerator.js";
import {
  deleteTaskAttachmentsForCard,
  ensureWorkspaceGroupConversation,
  getAttachmentsForSingleCard,
  getAttachmentsMapForCards,
  getReactionsForSingleCard,
  getReactionsMapForCards,
  isDoneListTitle,
  recalculateUserPointsAndBadges,
  syncCardCompletionPoints,
} from "./collaborationService.js";
import { registerAttachmentRoutes } from "./routes/attachmentRoutes.js";
import {
  getActiveMeetingParticipantsDto,
  registerCollaborationRoutes,
} from "./routes/collaborationRoutes.js";
import { registerProductivityRoutes } from "./routes/productivityRoutes.js";
import {
  cancelRemindersForCompletedOrDeletedCard,
  reassignPendingRemindersForCard,
  rescheduleRemindersForCardDueDate,
} from "./productivityService.js";
import { createReminderScheduler } from "./reminderScheduler.js";
import { registerCollaborationSocketHandlers } from "./socket/collaborationSockets.js";

const DEFAULT_ORIGINS = [
  "http://localhost:5173",
  "http://127.0.0.1:5173",
  /^http:\/\/(localhost|127\.0\.0\.1|192\.168\.\d+\.\d+|10\.\d+\.\d+\.\d+|172\.(1[6-9]|2\d|3[0-1])\.\d+\.\d+)(:\d+)?$/,
];
const MENTION_RE = /@([a-zA-Z0-9._-]+)/g;

function getAllowedOrigins() {
  const raw = process.env.ALLOWED_ORIGINS;
  if (!raw) return DEFAULT_ORIGINS;
  if (raw.trim() === "*") return "*";
  return raw
    .split(",")
    .map((o) => o.trim())
    .filter(Boolean);
}

function getJwtSecret() {
  return (
    process.env.JWT_SECRET ||
    process.env.SECRET_KEY ||
    "dev-secret-key-change-in-production-at-least-32-bytes"
  );
}

export function createAccessToken(user) {
  return jwt.sign(
    { sub: String(user._id), email: user.email },
    getJwtSecret(),
    { expiresIn: "24h" }
  );
}

async function decodeAccessToken(token) {
  if (!token || typeof token !== "string") return null;
  try {
    const payload = jwt.verify(token, getJwtSecret());
    const userId = payload?.sub;
    if (!userId || !mongoose.isValidObjectId(userId)) return null;
    return await User.findById(userId);
  } catch {
    return null;
  }
}

async function getWorkspaceRole(userId, workspaceId) {
  if (!mongoose.isValidObjectId(userId) || !mongoose.isValidObjectId(workspaceId)) {
    return null;
  }
  const member = await WorkspaceMember.findOne({ userId, workspaceId }).lean();
  return member ? member.role : null;
}

function classifyCardAction(prevState, updates) {
  if (updates.listId && String(updates.listId) !== String(prevState.listId)) {
    return "moved_card";
  }
  if (updates.position !== undefined && updates.position !== prevState.position) {
    return "reordered_card";
  }
  if ("isCompleted" in updates && updates.isCompleted !== prevState.isCompleted) {
    return updates.isCompleted ? "completed_card" : "reopened_card";
  }
  if ("assigneeId" in updates && String(updates.assigneeId ?? "") !== String(prevState.assigneeId ?? "")) {
    return "assigned_card";
  }
  if ("priority" in updates && (updates.priority ?? null) !== (prevState.priority ?? null)) {
    return "changed_priority";
  }
  if ("description" in updates) {
    return "edited_description";
  }
  return "edited_card";
}

function buildCardActionDetails(actionType, prevState, newState) {
  const title = newState?.title || prevState?.title || "Task";
  switch (actionType) {
    case "moved_card":
      return `Moved "${title}" to another list`;
    case "reordered_card":
      return `Reordered "${title}"`;
    case "completed_card":
      return `Completed task "${title}"`;
    case "reopened_card":
      return `Reopened task "${title}"`;
    case "assigned_card":
      return newState?.assigneeEmail
        ? `Assigned "${title}" to ${newState.assigneeEmail}`
        : `Unassigned "${title}"`;
    case "changed_priority":
      return `Changed priority on "${title}" to ${newState?.priority || "None"}`;
    case "edited_description":
      return `Updated description on "${title}"`;
    default:
      return `Updated "${title}"`;
  }
}

export function createApp({
  aiRateLimitMax = 10,
  aiRateLimitWindowMs = 60_000,
  chatRateLimitMax = 30,
  chatRateLimitWindowMs = 30_000,
  reactionRateLimitMax = 30,
  reactionRateLimitWindowMs = 30_000,
  uploadRateLimitMax = 20,
  uploadRateLimitWindowMs = 60_000,
  startReminderScheduler = false,
  reminderPollIntervalMs = Number(process.env.REMINDER_POLL_INTERVAL_MS || 15000),
  onReminderDeliveryHook = null,
} = {}) {
  const allowedOrigins = getAllowedOrigins();
  const app = express();
  const httpServer = http.createServer(app);
  const checkAIRateLimit = createRateLimiter({
    maxRequests: aiRateLimitMax,
    windowMs: aiRateLimitWindowMs,
  });
  const checkChatRateLimit = createRateLimiter({
    maxRequests: chatRateLimitMax,
    windowMs: chatRateLimitWindowMs,
  });
  const checkReactionRateLimit = createRateLimiter({
    maxRequests: reactionRateLimitMax,
    windowMs: reactionRateLimitWindowMs,
  });
  const checkUploadRateLimit = createRateLimiter({
    maxRequests: uploadRateLimitMax,
    windowMs: uploadRateLimitWindowMs,
  });

  const io = new SocketIOServer(httpServer, {
    cors: {
      origin: allowedOrigins,
      methods: ["GET", "POST", "PATCH", "DELETE"],
    },
  });

  // Track active socket IDs per userId for immediate access revocation
  const activeUserSockets = new Map();

  app.use(cors({ origin: allowedOrigins }));
  app.use(express.json({ limit: "8mb" }));

  async function createAndEmitNotification(userId, cardId, type, message) {
    const notif = await Notification.create({
      userId,
      cardId: cardId ?? null,
      type,
      message: message.slice(0, 255),
    });
    io.to(`user_${String(userId)}`).emit(
      "new_notification",
      serializeNotification(notif)
    );
  }

  async function requireAuth(req, res, next) {
    const header = req.headers.authorization || "";
    const token = header.startsWith("Bearer ") ? header.slice(7).trim() : null;
    const user = await decodeAccessToken(token);
    if (!user) {
      return res.status(401).json({ error: "Invalid or missing token" });
    }
    req.user = user;
    next();
  }

  // -------------------------------------------------------------------------
  // Health & Auth Routes
  // -------------------------------------------------------------------------
  app.get("/health", (_req, res) => {
    res.json({ status: "ok", stack: "MERN" });
  });

  app.post("/api/auth/signup", async (req, res) => {
    const email = String(req.body?.email ?? "").trim().toLowerCase();
    const password = String(req.body?.password ?? "");
    const rawName = String(req.body?.name ?? "").trim();

    if (!email || !email.includes("@") || password.length < 6) {
      return res
        .status(400)
        .json({ error: "Valid email and password (min 6 chars) required" });
    }

    const existing = await User.findOne({ email }).lean();
    if (existing) {
      return res.status(409).json({ error: "Email already registered" });
    }

    const passwordHash = await bcrypt.hash(password, 10);
    const user = await User.create({
      email,
      passwordHash,
      name: rawName || deriveDisplayName(email),
      avatarColor: deriveAvatarColor(email),
    });
    return res.status(201).json({
      token: createAccessToken(user),
      user: serializeUserProfile(user),
    });
  });

  app.post("/api/auth/login", async (req, res) => {
    const email = String(req.body?.email ?? "").trim().toLowerCase();
    const password = String(req.body?.password ?? "");

    const user = await User.findOne({ email });
    if (!user || !(await bcrypt.compare(password, user.passwordHash))) {
      return res.status(401).json({ error: "Invalid email or password" });
    }

    return res.json({
      token: createAccessToken(user),
      user: serializeUserProfile(user),
    });
  });

  app.get("/api/auth/me", requireAuth, async (req, res) => {
    const memberships = await WorkspaceMember.find({ userId: req.user._id }).populate(
      "workspaceId"
    );

    const workspacesPayload = await Promise.all(
      memberships
        .filter((m) => m.workspaceId)
        .map(async (m) => {
          const boards = await Board.find({ workspaceId: m.workspaceId._id }).lean();
          return {
            id: String(m.workspaceId._id),
            name: m.workspaceId.name,
            role: m.role,
            boards: boards.map((b) => ({ id: String(b._id), title: b.title })),
          };
        })
    );

    res.json({
      user: serializeUserProfile(req.user),
      workspaces: workspacesPayload,
    });
  });

  // -------------------------------------------------------------------------
  // Workspace & Member Management (with Immediate Revocation)
  // -------------------------------------------------------------------------
  app.post("/api/workspaces", requireAuth, async (req, res) => {
    const name = String(req.body?.name ?? "New Workspace").trim() || "New Workspace";
    const template = req.body?.template;

    const ws = await Workspace.create({ name });
    await WorkspaceMember.create({
      userId: req.user._id,
      workspaceId: ws._id,
      role: "Owner",
    });
    await ensureWorkspaceGroupConversation(ws._id, req.user._id);

    const board = await Board.create({
      title: `${name} Board`,
      workspaceId: ws._id,
    });

    const [todo, inProg, done] = await List.create([
      { title: "To Do", boardId: board._id, position: 1024 },
      { title: "In Progress", boardId: board._id, position: 2048 },
      { title: "Done", boardId: board._id, position: 3072 },
    ]);

    let cards;
    if (template === "starter") {
      const now = Date.now();
      cards = await Card.create([
        {
          title: "Drag cards across columns",
          description: "Try moving this card to In Progress and watch real-time sync.",
          listId: todo._id,
          position: 1024,
          version: 1,
          assigneeId: req.user._id,
          labels: ["Feature", "Frontend"],
          dueDate: new Date(now + 3 * 24 * 60 * 60 * 1000),
        },
        {
          title: "Invite teammates via Members",
          description: "Add Member or Viewer accounts to test permissions & live revocation.",
          listId: todo._id,
          position: 2048,
          version: 1,
          labels: ["Security", "Urgent"],
          dueDate: new Date(now + 12 * 60 * 60 * 1000),
        },
        {
          title: "Test offline queue & undo",
          description: "Toggle Offline in DevTools Network tab, drag a card, then reconnect.",
          listId: inProg._id,
          position: 1024,
          version: 1,
          assigneeId: req.user._id,
          labels: ["Realtime"],
        },
        {
          title: "Workspace initialized",
          description: "Your collaborative MERN Kanban board is ready.",
          listId: done._id,
          position: 1024,
          version: 1,
          labels: ["Backend"],
          isCompleted: true,
          completedAt: new Date(now),
          completedBy: req.user._id,
        },
      ]);
      await syncCardCompletionPoints({
        card: cards[3],
        workspaceId: ws._id,
        boardId: board._id,
        actorUserId: req.user._id,
        isCompleted: true,
      });
    } else {
      cards = await Card.create(
        [1, 2, 3, 4, 5].map((i) => ({
          title: `Load Card ${i}`,
          listId: todo._id,
          position: i * 1024,
          version: 1,
        }))
      );
    }

    await ActivityLog.create({
      workspaceId: ws._id,
      boardId: board._id,
      cardId: null,
      userId: req.user._id,
      actionType: "member_joined",
      details: `${req.user.email} created workspace "${ws.name}"`,
      isUndone: true,
    });
    io.in(`user_${String(req.user._id)}`).socketsJoin(`workspace_${String(ws._id)}`);

    res.status(201).json({
      workspaceId: String(ws._id),
      boardId: String(board._id),
      cardIds: cards.map((c) => String(c._id)),
    });
  });

  app.get("/api/workspaces/:workspaceId/members", requireAuth, async (req, res) => {
    const { workspaceId } = req.params;
    if (!(await getWorkspaceRole(req.user._id, workspaceId))) {
      return res.status(403).json({ error: "Forbidden" });
    }

    const rows = await WorkspaceMember.find({ workspaceId }).populate(
      "userId",
      "email name avatarColor"
    );
    res.json({
      members: rows
        .filter((r) => r.userId)
        .map((r) => ({
          userId: String(r.userId._id),
          email: r.userId.email,
          name: deriveDisplayName(r.userId),
          avatarColor: r.userId.avatarColor || deriveAvatarColor(r.userId.email),
          role: r.role,
          isOnline: activeUserSockets.has(String(r.userId._id)),
        })),
    });
  });

  app.post("/api/workspaces/:workspaceId/members", requireAuth, async (req, res) => {
    const { workspaceId } = req.params;
    const actorRole = await getWorkspaceRole(req.user._id, workspaceId);
    if (!actorRole || !["Owner", "Admin"].includes(actorRole)) {
      return res.status(403).json({ error: "Only Owners and Admins can manage members" });
    }

    const email = String(req.body?.email ?? "").trim().toLowerCase();
    const targetRole = String(req.body?.role ?? "Member");
    if (!WORKSPACE_ROLES.includes(targetRole)) {
      return res.status(400).json({ error: "Invalid role" });
    }
    if (targetRole === "Owner" && actorRole !== "Owner") {
      return res.status(403).json({ error: "Only Owners can assign Owner role" });
    }

    const targetUser = await User.findOne({ email });
    if (!targetUser) {
      return res.status(404).json({ error: "User not found" });
    }

    const existing = await WorkspaceMember.findOne({
      workspaceId,
      userId: targetUser._id,
    });
    const isNewJoin = !existing;
    if (existing) {
      if (existing.role === "Owner" && actorRole !== "Owner") {
        return res.status(403).json({ error: "Admins cannot modify an Owner" });
      }
      existing.role = targetRole;
      await existing.save();
    } else {
      await WorkspaceMember.create({
        workspaceId,
        userId: targetUser._id,
        role: targetRole,
      });
    }

    io.in(`user_${String(targetUser._id)}`).socketsJoin(`workspace_${workspaceId}`);

    if (isNewJoin) {
      const firstBoard = await Board.findOne({ workspaceId }).lean();
      const logEntry = await ActivityLog.create({
        workspaceId,
        boardId: firstBoard ? firstBoard._id : null,
        cardId: null,
        userId: targetUser._id,
        actionType: "member_joined",
        details: `${targetUser.email} joined workspace as ${targetRole}`,
        metadata: { invitedBy: req.user.email, role: targetRole },
        isUndone: true,
      });
      await logEntry.populate("userId", "email name avatarColor");
      io.to(`workspace_${workspaceId}`).emit("activity_logged", serializeActivity(logEntry));
    }

    res.status(201).json({
      userId: String(targetUser._id),
      email: targetUser.email,
      name: deriveDisplayName(targetUser),
      avatarColor: targetUser.avatarColor || deriveAvatarColor(targetUser.email),
      role: targetRole,
    });
  });

  app.delete(
    "/api/workspaces/:workspaceId/members/:targetUserId",
    requireAuth,
    async (req, res) => {
      const { workspaceId, targetUserId } = req.params;
      const actorRole = await getWorkspaceRole(req.user._id, workspaceId);
      if (!actorRole || !["Owner", "Admin"].includes(actorRole)) {
        return res.status(403).json({ error: "Only Owners and Admins can remove members" });
      }

      const targetRole = await getWorkspaceRole(targetUserId, workspaceId);
      if (!targetRole) {
        return res.status(404).json({ error: "Member not found" });
      }
      if (targetRole === "Owner" && actorRole !== "Owner") {
        return res.status(403).json({ error: "Admins cannot remove an Owner" });
      }

      const targetUser = await User.findById(targetUserId).select("email").lean();
      await WorkspaceMember.deleteOne({ workspaceId, userId: targetUserId });

      // Remove from active meetings in this workspace
      const wsMeetings = await Meeting.find({ workspaceId, status: "active" }).select("_id").lean();
      for (const m of wsMeetings) {
        const resUpdate = await MeetingParticipant.updateMany(
          { meetingId: m._id, userId: targetUserId, status: "joined" },
          { $set: { status: "left", leftAt: new Date() } }
        );
        if (resUpdate.modifiedCount > 0) {
          const parts = await getActiveMeetingParticipantsDto(m._id);
          io.to(`meeting_${String(m._id)}`).emit("meeting_participant_left", {
            meetingId: String(m._id),
            userId: targetUserId,
            participants: parts,
            participantCount: parts.length,
          });
        }
      }

      const firstBoard = await Board.findOne({ workspaceId }).lean();
      const logEntry = await ActivityLog.create({
        workspaceId,
        boardId: firstBoard ? firstBoard._id : null,
        cardId: null,
        userId: req.user._id,
        actionType: "member_left",
        details: `${targetUser?.email || targetUserId} was removed from the workspace`,
        metadata: { removedUserId: targetUserId, removedEmail: targetUser?.email ?? null },
        isUndone: true,
      });
      await logEntry.populate("userId", "email name avatarColor");
      io.to(`workspace_${workspaceId}`).emit("activity_logged", serializeActivity(logEntry));
      io.in(`user_${String(targetUserId)}`).socketsLeave(`workspace_${workspaceId}`);

      // Force-disconnect all active WebSocket connections for the removed user
      const sids = Array.from(activeUserSockets.get(String(targetUserId)) || []);
      for (const sid of sids) {
        const clientSocket = io.sockets.sockets.get(sid);
        if (clientSocket) {
          clientSocket.emit("workspace_access_revoked", {
            workspaceId,
            message: "Your access to this workspace has been revoked.",
          });
          clientSocket.disconnect(true);
        }
      }

      res.json({ removedUserId: targetUserId, workspaceId });
    }
  );

  // -------------------------------------------------------------------------
  // Board, List, Card, Comment, Activity & Notification Routes
  // -------------------------------------------------------------------------
  app.get("/api/boards/:boardId", requireAuth, async (req, res) => {
    const { boardId } = req.params;
    if (!mongoose.isValidObjectId(boardId)) {
      return res.status(404).json({ error: "Board not found" });
    }

    const board = await Board.findById(boardId);
    if (!board) {
      return res.status(404).json({ error: "Board not found" });
    }

    const role = await getWorkspaceRole(req.user._id, board.workspaceId);
    if (!role) {
      return res.status(403).json({ error: "Forbidden: not a workspace member" });
    }

    const [members, lists] = await Promise.all([
      WorkspaceMember.find({ workspaceId: board.workspaceId }).populate(
        "userId",
        "email name avatarColor"
      ),
      List.find({ boardId: board._id }).sort({ position: 1, _id: 1 }).lean(),
    ]);

    const listIds = lists.map((l) => l._id);
    const cards = await Card.find({ listId: { $in: listIds } })
      .sort({ position: 1, _id: 1 })
      .populate("assigneeId", "email name avatarColor");

    const [reactionsMap, attachmentsMap] = await Promise.all([
      getReactionsMapForCards(cards.map((c) => c._id)),
      getAttachmentsMapForCards(cards.map((c) => c._id)),
    ]);

    const cardsByList = new Map();
    for (const c of cards) {
      const key = String(c.listId);
      if (!cardsByList.has(key)) cardsByList.set(key, []);
      cardsByList.get(key).push(
        serializeCard(
          c,
          reactionsMap.get(String(c._id)) || [],
          attachmentsMap.get(String(c._id)) || []
        )
      );
    }

    res.json({
      id: String(board._id),
      title: board.title,
      workspaceId: String(board.workspaceId),
      currentUserRole: role,
      members: members
        .filter((m) => m.userId)
        .map((m) => ({
          userId: String(m.userId._id),
          email: m.userId.email,
          name: deriveDisplayName(m.userId),
          avatarColor: m.userId.avatarColor || deriveAvatarColor(m.userId.email),
          role: m.role,
          isOnline: activeUserSockets.has(String(m.userId._id)),
        })),
      lists: lists.map((lst) => ({
        id: String(lst._id),
        title: lst.title,
        boardId: String(lst.boardId),
        position: lst.position,
        cards: cardsByList.get(String(lst._id)) || [],
      })),
    });
  });

  app.post("/api/boards/:boardId/lists", requireAuth, async (req, res) => {
    const { boardId } = req.params;
    if (!mongoose.isValidObjectId(boardId)) {
      return res.status(404).json({ error: "Board not found" });
    }

    const board = await Board.findById(boardId);
    if (!board) {
      return res.status(404).json({ error: "Board not found" });
    }

    const role = await getWorkspaceRole(req.user._id, board.workspaceId);
    if (!role || !EDITABLE_ROLES.has(role)) {
      return res.status(403).json({ error: "Forbidden: Viewers cannot add lists" });
    }

    const title = String(req.body?.title ?? "").trim();
    if (!title) {
      return res.status(400).json({ error: "List title is required" });
    }

    const lastList = await List.findOne({ boardId: board._id }).sort({ position: -1 });
    const newList = await List.create({
      title,
      boardId: board._id,
      position: (lastList?.position ?? 0) + 1024,
    });

    const listDto = {
      id: String(newList._id),
      title: newList.title,
      boardId: String(newList.boardId),
      position: newList.position,
      cards: [],
    };
    io.emit("list_created", { boardId: String(board._id), list: listDto });
    res.status(201).json({ list: listDto });
  });

  app.post("/api/lists/:listId/cards", requireAuth, async (req, res) => {
    const { listId } = req.params;
    if (!mongoose.isValidObjectId(listId)) {
      return res.status(404).json({ error: "List not found" });
    }

    const taskList = await List.findById(listId);
    if (!taskList) {
      return res.status(404).json({ error: "List not found" });
    }

    const board = await Board.findById(taskList.boardId);
    const role = board ? await getWorkspaceRole(req.user._id, board.workspaceId) : null;
    if (!role || !EDITABLE_ROLES.has(role)) {
      return res.status(403).json({ error: "Forbidden: Viewers cannot create cards" });
    }

    const title = String(req.body?.title ?? "").trim();
    if (!title) {
      return res.status(400).json({ error: "Card title is required" });
    }

    const lastCard = await Card.findOne({ listId: taskList._id }).sort({ position: -1 });
    const completedOnCreate = isDoneListTitle(taskList.title);

    let parsedDue = null;
    if (req.body?.dueDate) {
      const d = new Date(req.body.dueDate);
      if (!Number.isNaN(d.getTime())) parsedDue = d;
    }

    const rawPriority = req.body?.priority;
    const validPriority =
      rawPriority && ["High", "Medium", "Low"].includes(String(rawPriority))
        ? String(rawPriority)
        : null;

    let validatedAssigneeId = null;
    if (req.body?.assigneeId && mongoose.isValidObjectId(String(req.body.assigneeId))) {
      const assigneeRole = await getWorkspaceRole(
        req.body.assigneeId,
        board.workspaceId
      );
      if (assigneeRole) {
        validatedAssigneeId = req.body.assigneeId;
      }
    }

    const card = await Card.create({
      title,
      description: req.body?.description ?? null,
      listId: taskList._id,
      position: (lastCard?.position ?? 0) + 1024,
      version: 1,
      assigneeId: validatedAssigneeId,
      dueDate: parsedDue,
      priority: validPriority,
      estimatedTime: req.body?.estimatedTime ? String(req.body.estimatedTime).trim() : null,
      labels: Array.isArray(req.body?.labels) ? req.body.labels : [],
      isCompleted: completedOnCreate,
      completedAt: completedOnCreate ? new Date() : null,
      completedBy: completedOnCreate ? req.user._id : null,
    });
    if (validatedAssigneeId) {
      await card.populate("assigneeId", "email name avatarColor");
    }

    if (validatedAssigneeId && String(validatedAssigneeId) !== String(req.user._id)) {
      const assigneeDoc = await User.findById(validatedAssigneeId)
        .select("notificationPreferences")
        .lean();
      if (assigneeDoc?.notificationPreferences?.assignments !== false) {
        await createAndEmitNotification(
          validatedAssigneeId,
          card._id,
          "assignment",
          `${req.user.email} assigned you to '${card.title}'.`
        );
      }
    }
    if (parsedDue && !completedOnCreate) {
      const nowMs = Date.now();
      const dueMs = parsedDue.getTime();
      if (dueMs >= nowMs && dueMs <= nowMs + 24 * 60 * 60 * 1000) {
        const targetUid = validatedAssigneeId || req.user._id;
        const targetDoc = await User.findById(targetUid)
          .select("notificationPreferences")
          .lean();
        if (targetDoc?.notificationPreferences?.dueSoon !== false) {
          await createAndEmitNotification(
            targetUid,
            card._id,
            "due_soon",
            `Card '${card.title}' is due within 24 hours.`
          );
        }
      }
    }

    if (completedOnCreate) {
      await syncCardCompletionPoints({
        card,
        workspaceId: board.workspaceId,
        boardId: board._id,
        actorUserId: req.user._id,
        isCompleted: true,
      });
      io.to(`workspace_${String(board.workspaceId)}`).emit("leaderboard_updated", {
        workspaceId: String(board.workspaceId),
      });
    }

    const cardDto = serializeCard(card, []);
    const logEntry = await ActivityLog.create({
      workspaceId: board.workspaceId,
      boardId: board._id,
      cardId: card._id,
      userId: req.user._id,
      actionType: "created_card",
      details: `Created task "${card.title}" in "${taskList.title}"`,
      previousState: null,
      newState: cardDto,
    });
    await logEntry.populate("userId", "email name avatarColor");

    io.emit("board_sync", {
      event: "board_sync",
      sourceSid: null,
      serverTimestamp: new Date().toISOString(),
      card: cardDto,
    });
    io.to(`workspace_${String(board.workspaceId)}`).emit(
      "activity_logged",
      serializeActivity(logEntry)
    );

    res.status(201).json({ card: cardDto });
  });

  app.delete("/api/cards/:cardId", requireAuth, async (req, res) => {
    const { cardId } = req.params;
    if (!mongoose.isValidObjectId(cardId)) {
      return res.status(404).json({ error: "Card not found" });
    }

    const card = await Card.findById(cardId).populate("assigneeId", "email name avatarColor");
    if (!card) {
      return res.status(404).json({ error: "Card not found" });
    }

    const taskList = await List.findById(card.listId);
    const board = taskList ? await Board.findById(taskList.boardId) : null;
    const role = board ? await getWorkspaceRole(req.user._id, board.workspaceId) : null;
    if (!role || !EDITABLE_ROLES.has(role)) {
      return res.status(403).json({ error: "Forbidden: Viewers cannot delete cards" });
    }

    const snapshot = serializeCard(
      card,
      await getReactionsForSingleCard(card._id),
      await getAttachmentsForSingleCard(card._id)
    );
    const syncRes = await syncCardCompletionPoints({
      card,
      workspaceId: board.workspaceId,
      boardId: board._id,
      actorUserId: req.user._id,
      isCompleted: false,
    });
    const activeEntriesOnCard = await TimeEntry.find({
      taskId: card._id,
      status: { $in: ["running", "paused"] },
    });
    const stopNow = new Date();
    for (const te of activeEntriesOnCard) {
      if (te.status === "running" && te.lastResumedAt) {
        te.duration += Math.max(
          0,
          Math.floor((stopNow.getTime() - new Date(te.lastResumedAt).getTime()) / 1000)
        );
      }
      te.lastResumedAt = null;
      te.endTime = stopNow;
      te.status = "stopped";
      te.taskTitleSnapshot = card.title;
      await te.save();
    }

    await Promise.all([
      Card.deleteOne({ _id: card._id }),
      TaskReaction.deleteMany({ cardId: card._id }),
      deleteTaskAttachmentsForCard(card._id),
      cancelRemindersForCompletedOrDeletedCard(card._id),
    ]);

    const logEntry = await ActivityLog.create({
      workspaceId: board.workspaceId,
      boardId: board._id,
      cardId: null,
      userId: req.user._id,
      actionType: "deleted_card",
      details: `Deleted task "${card.title}"`,
      previousState: snapshot,
      newState: null,
      isUndone: true,
    });
    await logEntry.populate("userId", "email name avatarColor");

    io.emit("card_deleted", { boardId: String(board._id), cardId: String(card._id) });
    io.to(`workspace_${String(board.workspaceId)}`).emit(
      "activity_logged",
      serializeActivity(logEntry)
    );
    if (syncRes.changed) {
      io.to(`workspace_${String(board.workspaceId)}`).emit("leaderboard_updated", {
        workspaceId: String(board.workspaceId),
      });
    }

    res.json({ deletedCardId: String(card._id) });
  });

  app.get("/api/cards/:cardId/comments", requireAuth, async (req, res) => {
    const { cardId } = req.params;
    if (!mongoose.isValidObjectId(cardId)) {
      return res.status(404).json({ error: "Card not found" });
    }

    const card = await Card.findById(cardId);
    if (!card) return res.status(404).json({ error: "Card not found" });

    const taskList = await List.findById(card.listId);
    const board = taskList ? await Board.findById(taskList.boardId) : null;
    if (!board || !(await getWorkspaceRole(req.user._id, board.workspaceId))) {
      return res.status(403).json({ error: "Forbidden" });
    }

    const comments = await Comment.find({ cardId: card._id })
      .sort({ createdAt: 1 })
      .populate("userId", "email name avatarColor");

    res.json({ comments: comments.map(serializeComment) });
  });

  app.post("/api/cards/:cardId/comments", requireAuth, async (req, res) => {
    const { cardId } = req.params;
    if (!mongoose.isValidObjectId(cardId)) {
      return res.status(404).json({ error: "Card not found" });
    }

    const card = await Card.findById(cardId).populate("assigneeId", "email name avatarColor");
    if (!card) return res.status(404).json({ error: "Card not found" });

    const taskList = await List.findById(card.listId);
    const board = taskList ? await Board.findById(taskList.boardId) : null;
    const role = board ? await getWorkspaceRole(req.user._id, board.workspaceId) : null;
    if (!role || !EDITABLE_ROLES.has(role)) {
      return res.status(403).json({ error: "Forbidden: Viewers cannot comment" });
    }

    const body = String(req.body?.body ?? "").trim();
    if (!body) {
      return res.status(400).json({ error: "Comment body is required" });
    }

    const comment = await Comment.create({
      cardId: card._id,
      userId: req.user._id,
      body,
    });
    await comment.populate("userId", "email name avatarColor");

    const [cardReactions, cardAttachments] = await Promise.all([
      getReactionsForSingleCard(card._id),
      getAttachmentsForSingleCard(card._id),
    ]);
    const cardSnapshot = serializeCard(card, cardReactions, cardAttachments);
    const logEntry = await ActivityLog.create({
      workspaceId: board.workspaceId,
      boardId: board._id,
      cardId: card._id,
      userId: req.user._id,
      actionType: "commented_card",
      details: `Commented on "${card.title}": ${body.slice(0, 80)}`,
      previousState: cardSnapshot,
      newState: cardSnapshot,
      isUndone: true,
    });
    await logEntry.populate("userId", "email name avatarColor");
    io.to(`workspace_${String(board.workspaceId)}`).emit(
      "activity_logged",
      serializeActivity(logEntry)
    );

    const handles = new Set(
      [...body.matchAll(MENTION_RE)].map((m) => m[1].toLowerCase())
    );
    if (handles.size > 0) {
      const members = await WorkspaceMember.find({
        workspaceId: board.workspaceId,
      }).populate("userId", "email notificationPreferences");

      for (const m of members) {
        if (!m.userId) continue;
        const prefix = m.userId.email.split("@")[0].toLowerCase();
        if (
          handles.has(prefix) &&
          String(m.userId._id) !== String(req.user._id) &&
          m.userId.notificationPreferences?.mentions !== false
        ) {
          await createAndEmitNotification(
            m.userId._id,
            card._id,
            "mention",
            `${req.user.email} mentioned you on '${card.title}': ${body.slice(0, 80)}`
          );
        }
      }
    }

    void recalculateUserPointsAndBadges(req.user._id, board.workspaceId).catch(() => {});

    res.status(201).json({ comment: serializeComment(comment) });
  });

  app.get("/api/boards/:boardId/activity", requireAuth, async (req, res) => {
    const { boardId } = req.params;
    if (!mongoose.isValidObjectId(boardId)) {
      return res.status(404).json({ error: "Board not found" });
    }

    const board = await Board.findById(boardId);
    if (!board) return res.status(404).json({ error: "Board not found" });

    if (!(await getWorkspaceRole(req.user._id, board.workspaceId))) {
      return res.status(403).json({ error: "Forbidden" });
    }

    const conditions = [{ boardId: board._id }];
    if (req.query.cardId && mongoose.isValidObjectId(String(req.query.cardId))) {
      conditions.push({ cardId: new mongoose.Types.ObjectId(String(req.query.cardId)) });
    }
    if (req.query.userId && mongoose.isValidObjectId(String(req.query.userId))) {
      conditions.push({ userId: new mongoose.Types.ObjectId(String(req.query.userId)) });
    }
    if (typeof req.query.actionType === "string" && req.query.actionType.trim() && req.query.actionType !== "all") {
      conditions.push({ actionType: req.query.actionType.trim() });
    }
    if (typeof req.query.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(req.query.date.trim())) {
      const start = new Date(`${req.query.date.trim()}T00:00:00.000Z`);
      const end = new Date(`${req.query.date.trim()}T23:59:59.999Z`);
      conditions.push({ createdAt: { $gte: start, $lte: end } });
    }
    const q = typeof req.query.q === "string" ? req.query.q.trim() : "";
    if (q) {
      const escaped = q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const re = new RegExp(escaped, "i");
      conditions.push({
        $or: [
          { details: re },
          { actionType: re },
          { "newState.title": re },
          { "previousState.title": re },
        ],
      });
    }

    const mongoQuery = conditions.length === 1 ? conditions[0] : { $and: conditions };
    const limit = Math.min(50, Math.max(1, Number(req.query.limit) || 25));
    const page = Math.max(1, Number(req.query.page) || 1);
    const skip = (page - 1) * limit;

    const [logs, total] = await Promise.all([
      ActivityLog.find(mongoQuery)
        .sort({ createdAt: -1, _id: -1 })
        .skip(skip)
        .limit(limit)
        .populate("userId", "email name avatarColor"),
      ActivityLog.countDocuments(mongoQuery),
    ]);

    res.json({
      activities: logs.map(serializeActivity),
      page,
      limit,
      total,
      hasMore: skip + logs.length < total,
    });
  });

  app.get("/api/notifications", requireAuth, async (req, res) => {
    const items = await Notification.find({
      userId: req.user._id,
      isDismissed: { $ne: true },
    })
      .sort({ createdAt: -1, _id: -1 })
      .limit(30);
    res.json({ notifications: items.map(serializeNotification) });
  });

  app.patch("/api/notifications/:notifId/read", requireAuth, async (req, res) => {
    const { notifId } = req.params;
    if (!mongoose.isValidObjectId(notifId)) {
      return res.status(404).json({ error: "Not found" });
    }

    const notif = await Notification.findOneAndUpdate(
      { _id: notifId, userId: req.user._id },
      { $set: { isRead: true } },
      { new: true }
    );
    if (!notif) return res.status(404).json({ error: "Not found" });

    res.json(serializeNotification(notif));
  });

  app.patch("/api/notifications/:notifId/dismiss", requireAuth, async (req, res) => {
    const { notifId } = req.params;
    if (!mongoose.isValidObjectId(notifId)) {
      return res.status(404).json({ error: "Not found" });
    }

    const notif = await Notification.findOneAndUpdate(
      { _id: notifId, userId: req.user._id },
      { $set: { isDismissed: true, isRead: true } },
      { new: true }
    );
    if (!notif) return res.status(404).json({ error: "Not found" });

    res.json(serializeNotification(notif));
  });

  app.patch("/api/notifications/read-all", requireAuth, async (req, res) => {
    await Notification.updateMany(
      { userId: req.user._id, isRead: false },
      { $set: { isRead: true } }
    );
    res.json({ ok: true });
  });

  // -------------------------------------------------------------------------
  // AI Task Generator Routes (Protected, Rate-Limited, Validated)
  // -------------------------------------------------------------------------
  async function resolveEditableBoard(boardId, userId) {
    if (!mongoose.isValidObjectId(boardId)) {
      return { status: 404, error: "Board not found" };
    }
    const board = await Board.findById(boardId);
    if (!board) {
      return { status: 404, error: "Board not found" };
    }
    const role = await getWorkspaceRole(userId, board.workspaceId);
    if (!role || !EDITABLE_ROLES.has(role)) {
      return { status: 403, error: "Forbidden: Viewers and non-members cannot generate or add tasks" };
    }
    return { board, role };
  }

  async function getBoardContextForAI(board) {
    const [lists, members] = await Promise.all([
      List.find({ boardId: board._id }).sort({ position: 1, _id: 1 }).lean(),
      WorkspaceMember.find({ workspaceId: board.workspaceId }).populate("userId", "email"),
    ]);
    return {
      lists,
      members: members.filter((m) => m.userId),
      listNames: lists.map((l) => l.title),
      memberEmails: members.filter((m) => m.userId).map((m) => m.userId.email),
    };
  }

  function sendAIError(res, err) {
    if (err instanceof AIValidationError || err instanceof AIConfigError || err instanceof AIUpstreamError) {
      return res.status(err.statusCode).json({ error: err.message, code: err.code });
    }
    console.error("[AI Generator] Unexpected error:", err);
    return res.status(500).json({ error: "Unexpected error while generating tasks." });
  }

  app.post("/api/boards/:boardId/ai/generate-tasks", requireAuth, async (req, res) => {
    const resolved = await resolveEditableBoard(req.params.boardId, req.user._id);
    if (resolved.error) {
      return res.status(resolved.status).json({ error: resolved.error });
    }

    const rate = checkAIRateLimit(req.user._id);
    if (!rate.allowed) {
      res.setHeader("Retry-After", String(rate.retryAfterSeconds));
      return res.status(429).json({
        error: `Rate limit exceeded. Try again in ${rate.retryAfterSeconds}s.`,
        code: "RATE_LIMITED",
      });
    }

    try {
      const input = validateGeneratePayload(req.body);
      const ctx = await getBoardContextForAI(resolved.board);
      const tasks = await generateProjectTasks(input, ctx);
      return res.json({ tasks });
    } catch (err) {
      return sendAIError(res, err);
    }
  });

  app.post("/api/boards/:boardId/ai/regenerate-task", requireAuth, async (req, res) => {
    const resolved = await resolveEditableBoard(req.params.boardId, req.user._id);
    if (resolved.error) {
      return res.status(resolved.status).json({ error: resolved.error });
    }

    const rate = checkAIRateLimit(req.user._id);
    if (!rate.allowed) {
      res.setHeader("Retry-After", String(rate.retryAfterSeconds));
      return res.status(429).json({
        error: `Rate limit exceeded. Try again in ${rate.retryAfterSeconds}s.`,
        code: "RATE_LIMITED",
      });
    }

    try {
      const input = validateRegeneratePayload(req.body);
      const ctx = await getBoardContextForAI(resolved.board);
      const task = await regenerateSingleTask(input, ctx);
      return res.json({ task });
    } catch (err) {
      return sendAIError(res, err);
    }
  });

  app.post("/api/boards/:boardId/ai/commit-tasks", requireAuth, async (req, res) => {
    const resolved = await resolveEditableBoard(req.params.boardId, req.user._id);
    if (resolved.error) {
      return res.status(resolved.status).json({ error: resolved.error });
    }

    const rawTasks = req.body?.tasks;
    if (!Array.isArray(rawTasks) || rawTasks.length === 0 || rawTasks.length > 50) {
      return res.status(400).json({ error: "Provide between 1 and 50 tasks to save." });
    }

    const { board } = resolved;
    const { lists, members } = await getBoardContextForAI(board);
    if (lists.length === 0) {
      return res.status(400).json({ error: "Target board has no lists." });
    }

    const listById = new Map(lists.map((l) => [String(l._id), l]));
    const listByName = new Map(lists.map((l) => [l.title.trim().toLowerCase(), l]));
    const fallbackList = lists[0];

    const memberById = new Map(members.map((m) => [String(m.userId._id), m.userId]));
    const memberByEmail = new Map(
      members.map((m) => [m.userId.email.toLowerCase(), m.userId])
    );
    const memberByHandle = new Map(
      members.map((m) => [m.userId.email.split("@")[0].toLowerCase(), m.userId])
    );

    // Track running tail position per list so sequential dependencies preserve exact order
    const listTailPos = new Map();
    const listIds = lists.map((l) => l._id);
    const existingCards = await Card.find({ listId: { $in: listIds } })
      .select("listId position")
      .lean();
    for (const c of existingCards) {
      const k = String(c.listId);
      const prevMax = listTailPos.get(k) ?? 0;
      if (c.position > prevMax) listTailPos.set(k, c.position);
    }

    const docsToCreate = [];
    for (let i = 0; i < rawTasks.length; i += 1) {
      const item = rawTasks[i];
      if (!item || typeof item !== "object") {
        return res.status(400).json({ error: `Task at index ${i} must be an object.` });
      }
      const title = String(item.title ?? "").trim();
      if (!title) {
        return res.status(400).json({ error: `Task at index ${i} is missing a title.` });
      }

      let targetList = null;
      if (item.listId && listById.has(String(item.listId))) {
        targetList = listById.get(String(item.listId));
      } else if (item.targetListName) {
        targetList = listByName.get(String(item.targetListName).trim().toLowerCase()) || null;
      }
      if (!targetList) targetList = fallbackList;

      const listKey = String(targetList._id);
      const nextPosition = (listTailPos.get(listKey) ?? 0) + 1024;
      listTailPos.set(listKey, nextPosition);

      const priority = ["High", "Medium", "Low"].includes(item.priority)
        ? item.priority
        : "Medium";

      const category = item.category ? String(item.category).trim().slice(0, 60) : null;
      const estimatedTime = item.estimatedTime
        ? String(item.estimatedTime).trim().slice(0, 60)
        : null;
      const requiredSkills = Array.isArray(item.requiredSkills)
        ? item.requiredSkills.map((s) => String(s).trim()).filter(Boolean).slice(0, 8)
        : [];
      const dependencies = Array.isArray(item.dependencies)
        ? item.dependencies.map((d) => String(d).trim()).filter(Boolean).slice(0, 8)
        : [];

      let assigneeId = null;
      if (item.assigneeId && memberById.has(String(item.assigneeId))) {
        assigneeId = memberById.get(String(item.assigneeId))._id;
      } else if (item.suggestedAssignee) {
        const hint = String(item.suggestedAssignee).trim().toLowerCase();
        const matched = memberByEmail.get(hint) || memberByHandle.get(hint);
        if (matched) assigneeId = matched._id;
      }

      let dueDate = null;
      if (item.suggestedDeadline) {
        const dt = new Date(item.suggestedDeadline);
        if (!Number.isNaN(dt.getTime())) dueDate = dt;
      }

      const rawLabels = Array.isArray(item.labels) ? item.labels : [];
      const labels = Array.from(
        new Set(
          [
            ...(category ? [category] : []),
            ...rawLabels.map((l) => String(l).trim()),
          ].filter(Boolean)
        )
      ).slice(0, 6);

      const isDoneOnCommit = isDoneListTitle(targetList.title);
      docsToCreate.push({
        title: title.slice(0, 200),
        description: item.description ? String(item.description).trim() : null,
        listId: targetList._id,
        position: nextPosition,
        version: 1,
        assigneeId,
        labels,
        dueDate,
        priority,
        estimatedTime,
        category,
        requiredSkills,
        dependencies,
        isCompleted: isDoneOnCommit,
        completedAt: isDoneOnCommit ? new Date() : null,
        completedBy: isDoneOnCommit ? req.user._id : null,
      });
    }

    const createdDocs = await Card.insertMany(docsToCreate);
    const populatedCards = await Card.find({
      _id: { $in: createdDocs.map((d) => d._id) },
    })
      .sort({ _id: 1 })
      .populate("assigneeId", "email name avatarColor");

    let leaderboardChanged = false;
    for (const createdDoc of populatedCards) {
      if (createdDoc.isCompleted) {
        const resSync = await syncCardCompletionPoints({
          card: createdDoc,
          workspaceId: board.workspaceId,
          boardId: board._id,
          actorUserId: req.user._id,
          isCompleted: true,
        });
        if (resSync.changed) leaderboardChanged = true;
      }
    }

    const serializedCards = populatedCards.map((c) => serializeCard(c, []));

    const logDocs = await ActivityLog.insertMany(
      serializedCards.map((c) => ({
        workspaceId: board.workspaceId,
        boardId: board._id,
        cardId: c.id,
        userId: req.user._id,
        actionType: "created_card",
        details: `Created task "${c.title}" via AI Task Generator`,
        previousState: null,
        newState: c,
      }))
    );

    const populatedLogs = await ActivityLog.find({
      _id: { $in: logDocs.map((l) => l._id) },
    }).populate("userId", "email name avatarColor");

    for (const cardDto of serializedCards) {
      io.emit("board_sync", {
        event: "board_sync",
        sourceSid: null,
        serverTimestamp: new Date().toISOString(),
        card: cardDto,
      });

      if (cardDto.assigneeId && cardDto.assigneeId !== String(req.user._id)) {
        const assigneeDoc = await User.findById(cardDto.assigneeId)
          .select("notificationPreferences")
          .lean();
        if (assigneeDoc?.notificationPreferences?.assignments !== false) {
          await createAndEmitNotification(
            cardDto.assigneeId,
            cardDto.id,
            "assignment",
            `${req.user.email} assigned you to '${cardDto.title}'.`
          );
        }
      }
      if (cardDto.dueDate) {
        const nowMs = Date.now();
        const dueMs = new Date(cardDto.dueDate).getTime();
        if (dueMs >= nowMs && dueMs <= nowMs + 24 * 60 * 60 * 1000) {
          const targetUid = cardDto.assigneeId || req.user._id;
          const targetDoc = await User.findById(targetUid)
            .select("notificationPreferences")
            .lean();
          if (targetDoc?.notificationPreferences?.dueSoon !== false) {
            await createAndEmitNotification(
              targetUid,
              cardDto.id,
              "due_soon",
              `Card '${cardDto.title}' is due within 24 hours.`
            );
          }
        }
      }
    }

    for (const logDoc of populatedLogs) {
      io.to(`workspace_${String(board.workspaceId)}`).emit(
        "activity_logged",
        serializeActivity(logDoc)
      );
    }
    if (leaderboardChanged) {
      io.to(`workspace_${String(board.workspaceId)}`).emit("leaderboard_updated", {
        workspaceId: String(board.workspaceId),
      });
    }

    return res.status(201).json({
      count: serializedCards.length,
      cards: serializedCards,
    });
  });

  // -------------------------------------------------------------------------
  // Collaboration Features Routes (Chat, Meetings, Activity Feed, Leaderboard, Reactions)
  // -------------------------------------------------------------------------
  registerCollaborationRoutes({
    app,
    io,
    activeUserSockets,
    decodeAccessToken,
    getWorkspaceRole,
    createAndEmitNotification,
    requireAuth,
    checkChatRateLimit,
    checkReactionRateLimit,
  });

  registerAttachmentRoutes({
    app,
    io,
    decodeAccessToken,
    getWorkspaceRole,
    requireAuth,
    checkUploadRateLimit,
  });

  const reminderScheduler = createReminderScheduler({
    io,
    intervalMs: reminderPollIntervalMs,
    onDeliveryHook: onReminderDeliveryHook,
  });
  if (startReminderScheduler) {
    reminderScheduler.start();
  }

  registerProductivityRoutes({
    app,
    io,
    getWorkspaceRole,
    requireAuth,
    createAndEmitNotification,
    reminderScheduler,
  });

  // -------------------------------------------------------------------------
  // Socket.IO JWT Auth Middleware & Custom Sync Protocol
  // -------------------------------------------------------------------------
  io.use(async (socket, next) => {
    const token = socket.handshake.auth?.token;
    const user = await decodeAccessToken(token);
    if (!user) {
      return next(new Error("Unauthorized: invalid or missing JWT"));
    }
    socket.data.user = user;
    next();
  });

  io.on("connection", (socket) => {
    const socketUser = socket.data.user;
    const uid = String(socketUser._id);

    if (!activeUserSockets.has(uid)) {
      activeUserSockets.set(uid, new Set());
    }
    activeUserSockets.get(uid).add(socket.id);
    socket.join(`user_${uid}`);

    socket.on("disconnect", () => {
      const sids = activeUserSockets.get(uid);
      if (sids) {
        sids.delete(socket.id);
        if (sids.size === 0) activeUserSockets.delete(uid);
      }
    });

    registerCollaborationSocketHandlers({
      io,
      socket,
      socketUser,
      activeUserSockets,
      getWorkspaceRole,
      createAndEmitNotification,
      checkChatRateLimit,
      checkReactionRateLimit,
    });

    socket.on("card_update", async (data) => {
      if (!data || typeof data !== "object") {
        socket.emit("card_update_rejected", {
          reason: "invalid_payload",
          message: "Payload must be an object.",
        });
        return;
      }

      const { cardId, version: incomingVersion } = data;
      if (!cardId || !mongoose.isValidObjectId(String(cardId))) {
        socket.emit("card_update_rejected", {
          reason: "invalid_payload",
          message: "Valid 'cardId' is required.",
        });
        return;
      }

      if (typeof incomingVersion !== "number" || !Number.isInteger(incomingVersion)) {
        socket.emit("card_update_rejected", {
          reason: "invalid_payload",
          cardId: String(cardId),
          message: "Valid integer 'version' is required.",
        });
        return;
      }

      const existingCard = await Card.findById(cardId).populate(
        "assigneeId",
        "email name avatarColor"
      );
      if (!existingCard) {
        socket.emit("card_update_rejected", {
          reason: "card_not_found",
          cardId: String(cardId),
          message: "Card not found.",
          latestCard: null,
        });
        return;
      }

      const sourceList = await List.findById(existingCard.listId);
      const sourceBoard = sourceList ? await Board.findById(sourceList.boardId) : null;
      if (!sourceBoard) {
        socket.emit("card_update_rejected", {
          reason: "card_not_found",
          cardId: String(cardId),
          message: "Board not found.",
          latestCard: null,
        });
        return;
      }

      const currentUser = await User.findById(uid);
      const role = currentUser
        ? await getWorkspaceRole(currentUser._id, sourceBoard.workspaceId)
        : null;

      if (!role || !EDITABLE_ROLES.has(role)) {
        socket.emit("unauthorized_action", {
          reason: "insufficient_role",
          role: role ?? null,
          cardId: String(cardId),
          message: "Viewers and non-members cannot modify cards.",
          latestCard: serializeCard(existingCard, await getReactionsForSingleCard(existingCard._id)),
        });
        return;
      }

      const updates = {};
      let resolvedTargetList = sourceList;

      if ("title" in data) {
        if (typeof data.title !== "string" || !data.title.trim()) {
          socket.emit("card_update_rejected", {
            reason: "invalid_payload",
            cardId: String(cardId),
            message: "Card title cannot be empty.",
          });
          return;
        }
        updates.title = data.title.trim();
      }

      if ("description" in data) {
        if (data.description !== null && typeof data.description !== "string") {
          socket.emit("card_update_rejected", {
            reason: "invalid_payload",
            cardId: String(cardId),
            message: "Description must be text or null.",
          });
          return;
        }
        updates.description = data.description;
      }

      if ("listId" in data) {
        if (!mongoose.isValidObjectId(String(data.listId))) {
          socket.emit("card_update_rejected", {
            reason: "invalid_list",
            cardId: String(cardId),
            message: "Target list does not exist.",
          });
          return;
        }
        const targetList = await List.findById(data.listId);
        if (!targetList) {
          socket.emit("card_update_rejected", {
            reason: "invalid_list",
            cardId: String(cardId),
            message: `Target list ${data.listId} does not exist.`,
          });
          return;
        }
        if (String(targetList.boardId) !== String(sourceBoard._id)) {
          socket.emit("unauthorized_action", {
            reason: "cross_board_denied",
            cardId: String(cardId),
            message: "Cannot move card to a different board.",
            latestCard: serializeCard(existingCard, await getReactionsForSingleCard(existingCard._id)),
          });
          return;
        }
        updates.listId = targetList._id;
        resolvedTargetList = targetList;
      }

      if ("position" in data) {
        if (typeof data.position !== "number" || !Number.isFinite(data.position)) {
          socket.emit("card_update_rejected", {
            reason: "invalid_payload",
            cardId: String(cardId),
            message: "Position must be a finite number.",
          });
          return;
        }
        updates.position = data.position;
      }

      if ("assigneeId" in data) {
        if (data.assigneeId === null || data.assigneeId === "") {
          updates.assigneeId = null;
        } else {
          if (
            !mongoose.isValidObjectId(String(data.assigneeId)) ||
            !(await getWorkspaceRole(data.assigneeId, sourceBoard.workspaceId))
          ) {
            socket.emit("card_update_rejected", {
              reason: "invalid_payload",
              cardId: String(cardId),
              message: "Assignee is not in this workspace.",
            });
            return;
          }
          updates.assigneeId = data.assigneeId;
        }
      }

      if ("labels" in data) {
        if (!Array.isArray(data.labels) || !data.labels.every((x) => typeof x === "string")) {
          socket.emit("card_update_rejected", {
            reason: "invalid_payload",
            cardId: String(cardId),
            message: "Labels must be a list of strings.",
          });
          return;
        }
        updates.labels = data.labels.map((x) => x.trim()).filter(Boolean);
      }

      if ("dueDate" in data) {
        if (data.dueDate === null || data.dueDate === "") {
          updates.dueDate = null;
        } else {
          const dt = new Date(data.dueDate);
          if (Number.isNaN(dt.getTime())) {
            socket.emit("card_update_rejected", {
              reason: "invalid_payload",
              cardId: String(cardId),
              message: "Invalid ISO dueDate.",
            });
            return;
          }
          updates.dueDate = dt;
        }
      }

      if ("priority" in data) {
        if (data.priority === null || data.priority === "") {
          updates.priority = null;
        } else if (["High", "Medium", "Low"].includes(data.priority)) {
          updates.priority = data.priority;
        } else {
          socket.emit("card_update_rejected", {
            reason: "invalid_payload",
            cardId: String(cardId),
            message: "Priority must be High, Medium, or Low.",
          });
          return;
        }
      }

      if ("estimatedTime" in data) {
        updates.estimatedTime = data.estimatedTime
          ? String(data.estimatedTime).trim().slice(0, 60)
          : null;
      }

      if ("category" in data) {
        updates.category = data.category
          ? String(data.category).trim().slice(0, 60)
          : null;
      }

      if ("requiredSkills" in data) {
        if (!Array.isArray(data.requiredSkills)) {
          socket.emit("card_update_rejected", {
            reason: "invalid_payload",
            cardId: String(cardId),
            message: "requiredSkills must be an array.",
          });
          return;
        }
        updates.requiredSkills = data.requiredSkills.map((s) => String(s).trim()).filter(Boolean);
      }

      if ("dependencies" in data) {
        if (!Array.isArray(data.dependencies)) {
          socket.emit("card_update_rejected", {
            reason: "invalid_payload",
            cardId: String(cardId),
            message: "dependencies must be an array.",
          });
          return;
        }
        updates.dependencies = data.dependencies.map((d) => String(d).trim()).filter(Boolean);
      }

      if ("isCompleted" in data) {
        if (typeof data.isCompleted !== "boolean") {
          socket.emit("card_update_rejected", {
            reason: "invalid_payload",
            cardId: String(cardId),
            message: "isCompleted must be boolean.",
          });
          return;
        }
        if (data.isCompleted !== existingCard.isCompleted) {
          updates.isCompleted = data.isCompleted;
          updates.completedAt = data.isCompleted ? new Date() : null;
          updates.completedBy = data.isCompleted ? currentUser._id : null;
        }
      } else if (
        updates.listId &&
        String(updates.listId) !== String(existingCard.listId)
      ) {
        if (isDoneListTitle(resolvedTargetList.title) && !existingCard.isCompleted) {
          updates.isCompleted = true;
          updates.completedAt = new Date();
          updates.completedBy = currentUser._id;
        } else if (
          isDoneListTitle(sourceList.title) &&
          !isDoneListTitle(resolvedTargetList.title) &&
          existingCard.isCompleted
        ) {
          updates.isCompleted = false;
          updates.completedAt = null;
          updates.completedBy = null;
        }
      }

      if (Object.keys(updates).length === 0) {
        socket.emit("card_update_rejected", {
          reason: "no_changes",
          cardId: String(cardId),
          message: "No updatable fields were provided.",
        });
        return;
      }

      try {
        const [cardReactions, cardAttachments] = await Promise.all([
          getReactionsForSingleCard(existingCard._id),
          getAttachmentsForSingleCard(existingCard._id),
        ]);
        const prevSnapshot = serializeCard(existingCard, cardReactions, cardAttachments);

        // Atomic optimistic-concurrency check in MongoDB
        const updatedCard = await Card.findOneAndUpdate(
          { _id: cardId, version: incomingVersion },
          { $set: updates, $inc: { version: 1 } },
          { new: true }
        ).populate("assigneeId", "email name avatarColor");

        if (!updatedCard) {
          const latest = await Card.findById(cardId).populate(
            "assigneeId",
            "email name avatarColor"
          );
          if (!latest) {
            socket.emit("card_update_rejected", {
              reason: "card_not_found",
              cardId: String(cardId),
              message: "Card no longer exists.",
              latestCard: null,
            });
            return;
          }

          socket.emit("card_update_rejected", {
            reason: "version_conflict",
            cardId: String(cardId),
            expectedVersion: incomingVersion,
            currentVersion: latest.version,
            message: "Card was modified by another collaborator.",
            latestCard: serializeCard(
              latest,
              await getReactionsForSingleCard(latest._id),
              await getAttachmentsForSingleCard(latest._id)
            ),
          });
          return;
        }

        const completionChanged =
          "isCompleted" in updates && updates.isCompleted !== prevSnapshot.isCompleted;
        let leaderboardChanged = false;
        if (completionChanged) {
          const syncRes = await syncCardCompletionPoints({
            card: updatedCard,
            workspaceId: sourceBoard.workspaceId,
            boardId: sourceBoard._id,
            actorUserId: currentUser._id,
            isCompleted: Boolean(updatedCard.isCompleted),
          });
          leaderboardChanged = syncRes.changed;
        }

        const newSnapshot = serializeCard(updatedCard, cardReactions, cardAttachments);
        const primaryActionType = classifyCardAction(prevSnapshot, updates);
        const primaryDetails = buildCardActionDetails(primaryActionType, prevSnapshot, newSnapshot);

        const logEntry = await ActivityLog.create({
          workspaceId: sourceBoard.workspaceId,
          boardId: sourceBoard._id,
          cardId: updatedCard._id,
          userId: currentUser._id,
          actionType: primaryActionType,
          details: primaryDetails,
          previousState: prevSnapshot,
          newState: newSnapshot,
        });
        await logEntry.populate("userId", "email name avatarColor");

        io.emit("board_sync", {
          event: "board_sync",
          sourceSid: socket.id,
          serverTimestamp: new Date().toISOString(),
          card: newSnapshot,
        });
        io.to(`workspace_${String(sourceBoard.workspaceId)}`).emit(
          "activity_logged",
          serializeActivity(logEntry)
        );

        // Record supplemental audit events if multiple distinct transitions happened at once
        const extraAudits = [];
        if (
          completionChanged &&
          primaryActionType !== "completed_card" &&
          primaryActionType !== "reopened_card"
        ) {
          const compAction = updatedCard.isCompleted ? "completed_card" : "reopened_card";
          extraAudits.push({
            actionType: compAction,
            details: buildCardActionDetails(compAction, prevSnapshot, newSnapshot),
          });
        }
        if (
          "assigneeId" in updates &&
          newSnapshot.assigneeId !== prevSnapshot.assigneeId &&
          primaryActionType !== "assigned_card"
        ) {
          extraAudits.push({
            actionType: "assigned_card",
            details: buildCardActionDetails("assigned_card", prevSnapshot, newSnapshot),
          });
        }
        if (
          "priority" in updates &&
          (updates.priority ?? null) !== (prevSnapshot.priority ?? null) &&
          primaryActionType !== "changed_priority"
        ) {
          extraAudits.push({
            actionType: "changed_priority",
            details: buildCardActionDetails("changed_priority", prevSnapshot, newSnapshot),
          });
        }

        for (const ex of extraAudits) {
          const extraLog = await ActivityLog.create({
            workspaceId: sourceBoard.workspaceId,
            boardId: sourceBoard._id,
            cardId: updatedCard._id,
            userId: currentUser._id,
            actionType: ex.actionType,
            details: ex.details,
            previousState: prevSnapshot,
            newState: newSnapshot,
            isUndone: true,
          });
          await extraLog.populate("userId", "email name avatarColor");
          io.to(`workspace_${String(sourceBoard.workspaceId)}`).emit(
            "activity_logged",
            serializeActivity(extraLog)
          );
        }

        if (leaderboardChanged) {
          io.to(`workspace_${String(sourceBoard.workspaceId)}`).emit("leaderboard_updated", {
            workspaceId: String(sourceBoard.workspaceId),
          });
        }

        if (
          "assigneeId" in updates &&
          newSnapshot.assigneeId &&
          newSnapshot.assigneeId !== prevSnapshot.assigneeId &&
          newSnapshot.assigneeId !== uid
        ) {
          const assigneeDoc = await User.findById(newSnapshot.assigneeId)
            .select("notificationPreferences")
            .lean();
          if (assigneeDoc?.notificationPreferences?.assignments !== false) {
            await createAndEmitNotification(
              newSnapshot.assigneeId,
              updatedCard._id,
              "assignment",
              `${currentUser.email} assigned you to '${newSnapshot.title}'.`
            );
          }
        }

        if ("dueDate" in updates && updates.dueDate instanceof Date) {
          const nowMs = Date.now();
          const dueMs = updates.dueDate.getTime();
          if (dueMs >= nowMs && dueMs <= nowMs + 24 * 60 * 60 * 1000 && !updatedCard.isCompleted) {
            const targetUid = newSnapshot.assigneeId || uid;
            const targetDoc = await User.findById(targetUid)
              .select("notificationPreferences")
              .lean();
            if (targetDoc?.notificationPreferences?.dueSoon !== false) {
              await createAndEmitNotification(
                targetUid,
                updatedCard._id,
                "due_soon",
                `Card '${newSnapshot.title}' is due within 24 hours.`
              );
            }
          }
        }

        if (updatedCard.isCompleted) {
          await cancelRemindersForCompletedOrDeletedCard(updatedCard._id);
          io.to(`workspace_${String(sourceBoard.workspaceId)}`).emit("reminders_updated", {
            workspaceId: String(sourceBoard.workspaceId),
            taskId: String(updatedCard._id),
          });
        } else {
          if ("assigneeId" in updates && updatedCard.assigneeId) {
            await reassignPendingRemindersForCard({
              cardId: updatedCard._id,
              newAssigneeId: updatedCard.assigneeId,
            });
          }
          if ("dueDate" in updates) {
            await rescheduleRemindersForCardDueDate({ card: updatedCard });
            io.to(`workspace_${String(sourceBoard.workspaceId)}`).emit("reminders_updated", {
              workspaceId: String(sourceBoard.workspaceId),
              taskId: String(updatedCard._id),
            });
          }
        }

        if (completionChanged) {
          io.to(`user_${String(currentUser._id)}`).emit("productivity_updated", {
            scope: "goals",
          });
        }
      } catch (err) {
        console.error(`[SocketIO] Failed to update card ${cardId}:`, err);
        socket.emit("card_update_rejected", {
          reason: "server_error",
          cardId: String(cardId),
          message: "Server error while updating card.",
        });
      }
    });

    socket.on("undo_last_action", async (data) => {
      const boardId = data?.boardId;
      if (!boardId || !mongoose.isValidObjectId(String(boardId))) {
        socket.emit("undo_rejected", { message: "Valid 'boardId' is required." });
        return;
      }

      const board = await Board.findById(boardId);
      if (!board) {
        socket.emit("undo_rejected", { message: "Board not found." });
        return;
      }

      const role = await getWorkspaceRole(uid, board.workspaceId);
      if (!role || !EDITABLE_ROLES.has(role)) {
        socket.emit("unauthorized_action", {
          reason: "insufficient_role",
          message: "Viewers cannot undo changes.",
        });
        return;
      }

      const lastLog = await ActivityLog.findOne({
        boardId: board._id,
        userId: uid,
        isUndone: false,
      }).sort({ createdAt: -1, _id: -1 });

      if (!lastLog || !lastLog.cardId || !lastLog.previousState || !lastLog.newState) {
        socket.emit("undo_rejected", {
          message: "No undoable action found on this board.",
        });
        return;
      }

      const card = await Card.findById(lastLog.cardId).populate(
        "assigneeId",
        "email name avatarColor"
      );
      if (!card) {
        socket.emit("undo_rejected", {
          message: "Cannot undo: card no longer exists.",
        });
        return;
      }

      const expectedVersion = lastLog.newState.version;
      const prev = lastLog.previousState;
      const [cardReactions, cardAttachments] = await Promise.all([
        getReactionsForSingleCard(card._id),
        getAttachmentsForSingleCard(card._id),
      ]);

      if (card.version !== expectedVersion) {
        socket.emit("undo_rejected", {
          reason: "version_conflict",
          cardId: String(card._id),
          message: "Cannot undo: item has been modified by someone else.",
          latestCard: serializeCard(card, cardReactions, cardAttachments),
        });
        return;
      }

      try {
        const currentSnapshot = serializeCard(card, cardReactions, cardAttachments);
        const restoredCompleted = Boolean(prev.isCompleted);
        const restoredCard = await Card.findOneAndUpdate(
          { _id: card._id, version: expectedVersion },
          {
            $set: {
              title: prev.title,
              description: prev.description ?? null,
              listId: prev.listId,
              position: prev.position,
              assigneeId: prev.assigneeId ?? null,
              labels: Array.isArray(prev.labels) ? prev.labels : [],
              dueDate: prev.dueDate ? new Date(prev.dueDate) : null,
              priority: prev.priority ?? null,
              estimatedTime: prev.estimatedTime ?? null,
              category: prev.category ?? null,
              requiredSkills: Array.isArray(prev.requiredSkills) ? prev.requiredSkills : [],
              dependencies: Array.isArray(prev.dependencies) ? prev.dependencies : [],
              isCompleted: restoredCompleted,
              completedAt: prev.completedAt ? new Date(prev.completedAt) : null,
              completedBy: prev.completedBy ?? null,
            },
            $inc: { version: 1 },
          },
          { new: true }
        ).populate("assigneeId", "email name avatarColor");

        if (!restoredCard) {
          const latest = await Card.findById(card._id).populate(
            "assigneeId",
            "email name avatarColor"
          );
          socket.emit("undo_rejected", {
            reason: "version_conflict",
            cardId: String(card._id),
            message: "Cannot undo: item has been modified by someone else.",
            latestCard: latest ? serializeCard(latest, cardReactions, cardAttachments) : null,
          });
          return;
        }

        lastLog.isUndone = true;
        await lastLog.save();

        if (restoredCompleted !== currentSnapshot.isCompleted) {
          const syncRes = await syncCardCompletionPoints({
            card: restoredCard,
            workspaceId: board.workspaceId,
            boardId: board._id,
            actorUserId: uid,
            isCompleted: restoredCompleted,
          });
          if (syncRes.changed) {
            io.to(`workspace_${String(board.workspaceId)}`).emit("leaderboard_updated", {
              workspaceId: String(board.workspaceId),
            });
          }
        }

        const restoredSnapshot = serializeCard(restoredCard, cardReactions, cardAttachments);
        const undoAudit = await ActivityLog.create({
          workspaceId: board.workspaceId,
          boardId: board._id,
          cardId: restoredCard._id,
          userId: uid,
          actionType: "undid_action",
          details: `Undid last change on "${restoredSnapshot.title}"`,
          previousState: currentSnapshot,
          newState: restoredSnapshot,
          isUndone: true,
        });
        await undoAudit.populate("userId", "email name avatarColor");

        io.emit("board_sync", {
          event: "board_sync",
          sourceSid: socket.id,
          serverTimestamp: new Date().toISOString(),
          card: restoredSnapshot,
        });
        io.to(`workspace_${String(board.workspaceId)}`).emit(
          "activity_logged",
          serializeActivity(undoAudit)
        );
        socket.emit("undo_succeeded", {
          cardId: String(restoredCard._id),
          card: restoredSnapshot,
        });
      } catch (err) {
        console.error("[SocketIO] Undo failed:", err);
        socket.emit("undo_rejected", {
          message: "Server error while attempting undo.",
        });
      }
    });
  });

  return { app, httpServer, io, activeUserSockets, reminderScheduler };
}
