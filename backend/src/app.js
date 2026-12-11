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
  Notification,
  User,
  WORKSPACE_ROLES,
  Workspace,
  WorkspaceMember,
  serializeActivity,
  serializeCard,
  serializeComment,
  serializeNotification,
} from "./models.js";

const DEFAULT_ORIGINS = ["http://localhost:5173", "http://127.0.0.1:5173"];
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
  if ("description" in updates) {
    return "edited_description";
  }
  return "edited_card";
}

export function createApp() {
  const allowedOrigins = getAllowedOrigins();
  const app = express();
  const httpServer = http.createServer(app);

  const io = new SocketIOServer(httpServer, {
    cors: {
      origin: allowedOrigins,
      methods: ["GET", "POST", "PATCH", "DELETE"],
    },
  });

  // Track active socket IDs per userId for immediate access revocation
  const activeUserSockets = new Map();

  app.use(cors({ origin: allowedOrigins }));
  app.use(express.json());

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
    const user = await User.create({ email, passwordHash });
    return res.status(201).json({
      token: createAccessToken(user),
      user: { id: String(user._id), email: user.email },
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
      user: { id: String(user._id), email: user.email },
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
      user: { id: String(req.user._id), email: req.user.email },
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
        },
      ]);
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

    const rows = await WorkspaceMember.find({ workspaceId }).populate("userId", "email");
    res.json({
      members: rows
        .filter((r) => r.userId)
        .map((r) => ({
          userId: String(r.userId._id),
          email: r.userId.email,
          role: r.role,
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

    res.status(201).json({
      userId: String(targetUser._id),
      email: targetUser.email,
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

      await WorkspaceMember.deleteOne({ workspaceId, userId: targetUserId });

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
      WorkspaceMember.find({ workspaceId: board.workspaceId }).populate("userId", "email"),
      List.find({ boardId: board._id }).sort({ position: 1, _id: 1 }).lean(),
    ]);

    const listIds = lists.map((l) => l._id);
    const cards = await Card.find({ listId: { $in: listIds } })
      .sort({ position: 1, _id: 1 })
      .populate("assigneeId", "email");

    const cardsByList = new Map();
    for (const c of cards) {
      const key = String(c.listId);
      if (!cardsByList.has(key)) cardsByList.set(key, []);
      cardsByList.get(key).push(serializeCard(c));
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
          role: m.role,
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
    const card = await Card.create({
      title,
      description: req.body?.description ?? null,
      listId: taskList._id,
      position: (lastCard?.position ?? 0) + 1024,
      version: 1,
      labels: Array.isArray(req.body?.labels) ? req.body.labels : [],
    });

    const cardDto = serializeCard(card);
    const logEntry = await ActivityLog.create({
      boardId: board._id,
      cardId: card._id,
      userId: req.user._id,
      actionType: "created_card",
      previousState: null,
      newState: cardDto,
    });
    await logEntry.populate("userId", "email");

    io.emit("board_sync", {
      event: "board_sync",
      sourceSid: null,
      serverTimestamp: new Date().toISOString(),
      card: cardDto,
    });
    io.emit("activity_logged", serializeActivity(logEntry));

    res.status(201).json({ card: cardDto });
  });

  app.delete("/api/cards/:cardId", requireAuth, async (req, res) => {
    const { cardId } = req.params;
    if (!mongoose.isValidObjectId(cardId)) {
      return res.status(404).json({ error: "Card not found" });
    }

    const card = await Card.findById(cardId).populate("assigneeId", "email");
    if (!card) {
      return res.status(404).json({ error: "Card not found" });
    }

    const taskList = await List.findById(card.listId);
    const board = taskList ? await Board.findById(taskList.boardId) : null;
    const role = board ? await getWorkspaceRole(req.user._id, board.workspaceId) : null;
    if (!role || !EDITABLE_ROLES.has(role)) {
      return res.status(403).json({ error: "Forbidden: Viewers cannot delete cards" });
    }

    const snapshot = serializeCard(card);
    await Card.deleteOne({ _id: card._id });

    const logEntry = await ActivityLog.create({
      boardId: board._id,
      cardId: null,
      userId: req.user._id,
      actionType: "deleted_card",
      previousState: snapshot,
      newState: null,
      isUndone: true,
    });
    await logEntry.populate("userId", "email");

    io.emit("card_deleted", { boardId: String(board._id), cardId: String(card._id) });
    io.emit("activity_logged", serializeActivity(logEntry));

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
      .populate("userId", "email");

    res.json({ comments: comments.map(serializeComment) });
  });

  app.post("/api/cards/:cardId/comments", requireAuth, async (req, res) => {
    const { cardId } = req.params;
    if (!mongoose.isValidObjectId(cardId)) {
      return res.status(404).json({ error: "Card not found" });
    }

    const card = await Card.findById(cardId).populate("assigneeId", "email");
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
    await comment.populate("userId", "email");

    const cardSnapshot = serializeCard(card);
    const logEntry = await ActivityLog.create({
      boardId: board._id,
      cardId: card._id,
      userId: req.user._id,
      actionType: "commented_card",
      previousState: cardSnapshot,
      newState: cardSnapshot,
      isUndone: true,
    });
    await logEntry.populate("userId", "email");
    io.emit("activity_logged", serializeActivity(logEntry));

    const handles = new Set(
      [...body.matchAll(MENTION_RE)].map((m) => m[1].toLowerCase())
    );
    if (handles.size > 0) {
      const members = await WorkspaceMember.find({
        workspaceId: board.workspaceId,
      }).populate("userId", "email");

      for (const m of members) {
        if (!m.userId) continue;
        const prefix = m.userId.email.split("@")[0].toLowerCase();
        if (handles.has(prefix) && String(m.userId._id) !== String(req.user._id)) {
          await createAndEmitNotification(
            m.userId._id,
            card._id,
            "mention",
            `${req.user.email} mentioned you on '${card.title}': ${body.slice(0, 80)}`
          );
        }
      }
    }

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

    const query = { boardId: board._id };
    if (req.query.cardId && mongoose.isValidObjectId(String(req.query.cardId))) {
      query.cardId = req.query.cardId;
    }

    const logs = await ActivityLog.find(query)
      .sort({ createdAt: -1, _id: -1 })
      .limit(50)
      .populate("userId", "email");

    res.json({ activities: logs.map(serializeActivity) });
  });

  app.get("/api/notifications", requireAuth, async (req, res) => {
    const items = await Notification.find({ userId: req.user._id })
      .sort({ createdAt: -1, _id: -1 })
      .limit(20);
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

  app.patch("/api/notifications/read-all", requireAuth, async (req, res) => {
    await Notification.updateMany(
      { userId: req.user._id, isRead: false },
      { $set: { isRead: true } }
    );
    res.json({ ok: true });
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

      const existingCard = await Card.findById(cardId).populate("assigneeId", "email");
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
          latestCard: serializeCard(existingCard),
        });
        return;
      }

      const updates = {};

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
            latestCard: serializeCard(existingCard),
          });
          return;
        }
        updates.listId = targetList._id;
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

      if (Object.keys(updates).length === 0) {
        socket.emit("card_update_rejected", {
          reason: "no_changes",
          cardId: String(cardId),
          message: "No updatable fields were provided.",
        });
        return;
      }

      try {
        const prevSnapshot = serializeCard(existingCard);

        // Atomic optimistic-concurrency check in MongoDB
        const updatedCard = await Card.findOneAndUpdate(
          { _id: cardId, version: incomingVersion },
          { $set: updates, $inc: { version: 1 } },
          { new: true }
        ).populate("assigneeId", "email");

        if (!updatedCard) {
          const latest = await Card.findById(cardId).populate("assigneeId", "email");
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
            latestCard: serializeCard(latest),
          });
          return;
        }

        const newSnapshot = serializeCard(updatedCard);
        const logEntry = await ActivityLog.create({
          boardId: sourceBoard._id,
          cardId: updatedCard._id,
          userId: currentUser._id,
          actionType: classifyCardAction(prevSnapshot, updates),
          previousState: prevSnapshot,
          newState: newSnapshot,
        });
        await logEntry.populate("userId", "email");

        io.emit("board_sync", {
          event: "board_sync",
          sourceSid: socket.id,
          serverTimestamp: new Date().toISOString(),
          card: newSnapshot,
        });
        io.emit("activity_logged", serializeActivity(logEntry));

        if (
          "assigneeId" in updates &&
          newSnapshot.assigneeId &&
          newSnapshot.assigneeId !== prevSnapshot.assigneeId &&
          newSnapshot.assigneeId !== uid
        ) {
          await createAndEmitNotification(
            newSnapshot.assigneeId,
            updatedCard._id,
            "assignment",
            `${currentUser.email} assigned you to '${newSnapshot.title}'.`
          );
        }

        if ("dueDate" in updates && updates.dueDate instanceof Date) {
          const nowMs = Date.now();
          const dueMs = updates.dueDate.getTime();
          if (dueMs >= nowMs && dueMs <= nowMs + 24 * 60 * 60 * 1000) {
            const targetUid = newSnapshot.assigneeId || uid;
            await createAndEmitNotification(
              targetUid,
              updatedCard._id,
              "due_soon",
              `Card '${newSnapshot.title}' is due within 24 hours.`
            );
          }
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

      const card = await Card.findById(lastLog.cardId).populate("assigneeId", "email");
      if (!card) {
        socket.emit("undo_rejected", {
          message: "Cannot undo: card no longer exists.",
        });
        return;
      }

      const expectedVersion = lastLog.newState.version;
      const prev = lastLog.previousState;

      if (card.version !== expectedVersion) {
        socket.emit("undo_rejected", {
          reason: "version_conflict",
          cardId: String(card._id),
          message: "Cannot undo: item has been modified by someone else.",
          latestCard: serializeCard(card),
        });
        return;
      }

      try {
        const currentSnapshot = serializeCard(card);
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
            },
            $inc: { version: 1 },
          },
          { new: true }
        ).populate("assigneeId", "email");

        if (!restoredCard) {
          const latest = await Card.findById(card._id).populate("assigneeId", "email");
          socket.emit("undo_rejected", {
            reason: "version_conflict",
            cardId: String(card._id),
            message: "Cannot undo: item has been modified by someone else.",
            latestCard: latest ? serializeCard(latest) : null,
          });
          return;
        }

        lastLog.isUndone = true;
        await lastLog.save();

        const restoredSnapshot = serializeCard(restoredCard);
        const undoAudit = await ActivityLog.create({
          boardId: board._id,
          cardId: restoredCard._id,
          userId: uid,
          actionType: "undid_action",
          previousState: currentSnapshot,
          newState: restoredSnapshot,
          isUndone: true,
        });
        await undoAudit.populate("userId", "email");

        io.emit("board_sync", {
          event: "board_sync",
          sourceSid: socket.id,
          serverTimestamp: new Date().toISOString(),
          card: restoredSnapshot,
        });
        io.emit("activity_logged", serializeActivity(undoAudit));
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

  return { app, httpServer, io, activeUserSockets };
}
