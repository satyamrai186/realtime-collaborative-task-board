import crypto from "node:crypto";
import mongoose from "mongoose";
import {
  ALLOWED_REACTIONS,
  ActivityLog,
  Board,
  Card,
  ChatMessage,
  Conversation,
  List,
  Meeting,
  MeetingParticipant,
  TaskCompletion,
  TaskReaction,
  UploadedFile,
  User,
  Workspace,
  WorkspaceMember,
  deriveAvatarColor,
  deriveDisplayName,
  EDITABLE_ROLES,
  serializeActivity,
  serializeCard,
  serializeChatMessage,
  serializeUserProfile,
} from "../models.js";
import {
  ensureDoneCardsHavePointsInitialized,
  ensureWorkspaceGroupConversation,
  getIceServersConfig,
  getReactionsForSingleCard,
  getWorkspaceLeaderboard,
  recalculateUserPointsAndBadges,
  syncCardCompletionPoints,
  validateAndSaveUploadedFile,
} from "../collaborationService.js";

function escapeRegExp(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function sanitizeMeetingDto(meeting, participants = []) {
  const creator =
    meeting.createdBy && typeof meeting.createdBy === "object" && "email" in meeting.createdBy
      ? meeting.createdBy
      : null;

  return {
    id: String(meeting._id),
    workspaceId: String(meeting.workspaceId),
    boardId: meeting.boardId ? String(meeting.boardId) : null,
    title: meeting.title,
    inviteCode: meeting.inviteCode,
    createdBy: creator ? String(creator._id) : String(meeting.createdBy),
    createdByEmail: creator ? creator.email : null,
    createdByName: creator ? deriveDisplayName(creator) : null,
    status: meeting.status,
    startedAt: new Date(meeting.startedAt).toISOString(),
    endedAt: meeting.endedAt ? new Date(meeting.endedAt).toISOString() : null,
    participants,
    participantCount: participants.length,
  };
}

export async function getActiveMeetingParticipantsDto(meetingId) {
  const rows = await MeetingParticipant.find({ meetingId, status: "joined" })
    .populate("userId", "email name avatarColor")
    .sort({ joinedAt: 1 });

  return rows
    .filter((r) => r.userId)
    .map((r) => ({
      userId: String(r.userId._id),
      email: r.userId.email,
      name: deriveDisplayName(r.userId),
      avatarColor: r.userId.avatarColor || deriveAvatarColor(r.userId.email),
      socketId: r.socketId ?? null,
      isAudioOn: Boolean(r.isAudioOn),
      isVideoOn: Boolean(r.isVideoOn),
      isScreenSharing: Boolean(r.isScreenSharing),
      joinedAt: new Date(r.joinedAt).toISOString(),
    }));
}

export function registerCollaborationRoutes({
  app,
  io,
  activeUserSockets,
  decodeAccessToken,
  getWorkspaceRole,
  createAndEmitNotification,
  requireAuth,
  checkChatRateLimit,
  checkReactionRateLimit,
}) {
  async function canAccessConversation(conversation, userId) {
    if (!conversation) return false;
    const role = await getWorkspaceRole(userId, conversation.workspaceId);
    if (!role) return false;
    if (conversation.type === "group") return true;
    const uidStr = String(userId);
    return conversation.participants.some((p) => String(p) === uidStr);
  }

  async function getConversationRecipientUserIds(conversation) {
    if (conversation.type === "direct") {
      return conversation.participants.map((p) => String(p));
    }
    const members = await WorkspaceMember.find({ workspaceId: conversation.workspaceId })
      .select("userId")
      .lean();
    return members.map((m) => String(m.userId));
  }

  async function emitToConversationUsers(conversation, eventName, payload) {
    const userIds = await getConversationRecipientUserIds(conversation);
    for (const uid of userIds) {
      io.to(`user_${uid}`).emit(eventName, payload);
    }
  }

  function updateReadCursorArray(readCursors, userId, when = new Date()) {
    const uidStr = String(userId);
    const next = Array.isArray(readCursors) ? [...readCursors] : [];
    const idx = next.findIndex((c) => String(c.userId) === uidStr);
    if (idx >= 0) {
      next[idx] = { userId, lastReadAt: when };
    } else {
      next.push({ userId, lastReadAt: when });
    }
    return next;
  }

  // -------------------------------------------------------------------------
  // Notification Preferences (User Account)
  // -------------------------------------------------------------------------
  app.get("/api/auth/notification-preferences", requireAuth, async (req, res) => {
    res.json({
      preferences: serializeUserProfile(req.user).notificationPreferences,
    });
  });

  app.patch("/api/auth/notification-preferences", requireAuth, async (req, res) => {
    const allowedKeys = ["reactions", "mentions", "assignments", "dueSoon"];
    const nextPrefs = {
      reactions: req.user.notificationPreferences?.reactions !== false,
      mentions: req.user.notificationPreferences?.mentions !== false,
      assignments: req.user.notificationPreferences?.assignments !== false,
      dueSoon: req.user.notificationPreferences?.dueSoon !== false,
    };

    for (const key of allowedKeys) {
      if (typeof req.body?.[key] === "boolean") {
        nextPrefs[key] = req.body[key];
      }
    }

    req.user.notificationPreferences = nextPrefs;
    await req.user.save();

    res.json({ preferences: nextPrefs });
  });

  // -------------------------------------------------------------------------
  // Self Leave Workspace (logs trusted member_left activity)
  // -------------------------------------------------------------------------
  app.post("/api/workspaces/:workspaceId/leave", requireAuth, async (req, res) => {
    const { workspaceId } = req.params;
    if (!mongoose.isValidObjectId(workspaceId)) {
      return res.status(404).json({ error: "Workspace not found" });
    }
    const role = await getWorkspaceRole(req.user._id, workspaceId);
    if (!role) {
      return res.status(403).json({ error: "Forbidden" });
    }
    if (role === "Owner") {
      const ownersCount = await WorkspaceMember.countDocuments({ workspaceId, role: "Owner" });
      if (ownersCount <= 1) {
        return res.status(400).json({ error: "Transfer ownership before leaving workspace." });
      }
    }

    await WorkspaceMember.deleteOne({ workspaceId, userId: req.user._id });

    const firstBoard = await Board.findOne({ workspaceId }).lean();
    const logEntry = await ActivityLog.create({
      workspaceId,
      boardId: firstBoard ? firstBoard._id : null,
      cardId: null,
      userId: req.user._id,
      actionType: "member_left",
      details: `${req.user.email} left the workspace`,
      isUndone: true,
    });
    await logEntry.populate("userId", "email name avatarColor");
    io.to(`workspace_${workspaceId}`).emit("activity_logged", serializeActivity(logEntry));
    io.in(`user_${String(req.user._id)}`).socketsLeave(`workspace_${workspaceId}`);

    res.json({ leftWorkspaceId: workspaceId });
  });

  // -------------------------------------------------------------------------
  // Secure File Upload & Retrieval (Chat + Card Attachments)
  // -------------------------------------------------------------------------
  app.post("/api/workspaces/:workspaceId/files", requireAuth, async (req, res) => {
    const { workspaceId } = req.params;
    if (!mongoose.isValidObjectId(workspaceId)) {
      return res.status(404).json({ error: "Workspace not found" });
    }
    const role = await getWorkspaceRole(req.user._id, workspaceId);
    if (!role) {
      return res.status(403).json({ error: "Forbidden: not a workspace member" });
    }

    try {
      const saved = await validateAndSaveUploadedFile({
        workspaceId,
        uploadedBy: req.user._id,
        fileName: req.body?.fileName,
        mimeType: req.body?.mimeType,
        contentBase64: req.body?.contentBase64,
      });

      res.status(201).json({
        fileId: String(saved._id),
        fileName: saved.originalName,
        mimeType: saved.mimeType,
        size: saved.size,
      });
    } catch (err) {
      res.status(err.statusCode || 400).json({ error: err.message });
    }
  });

  app.get("/api/files/:fileId", async (req, res) => {
    const header = req.headers.authorization || "";
    const bearerToken = header.startsWith("Bearer ") ? header.slice(7).trim() : null;
    const queryToken = typeof req.query.token === "string" ? req.query.token.trim() : null;
    const user = await decodeAccessToken(bearerToken || queryToken);
    if (!user) {
      return res.status(401).json({ error: "Invalid or missing token" });
    }

    const { fileId } = req.params;
    if (!mongoose.isValidObjectId(fileId)) {
      return res.status(404).json({ error: "File not found" });
    }

    const fileDoc = await UploadedFile.findById(fileId);
    if (!fileDoc) {
      return res.status(404).json({ error: "File not found" });
    }

    const role = await getWorkspaceRole(user._id, fileDoc.workspaceId);
    if (!role) {
      return res.status(403).json({ error: "Forbidden" });
    }

    res.setHeader("Content-Type", fileDoc.mimeType);
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader(
      "Content-Disposition",
      `inline; filename="${fileDoc.originalName.replace(/"/g, "'")}"`
    );
    return res.send(fileDoc.data);
  });

  // Task Card Attachments + Completion Toggle
  app.post("/api/cards/:cardId/attachments", requireAuth, async (req, res) => {
    const { cardId } = req.params;
    if (!mongoose.isValidObjectId(cardId)) {
      return res.status(404).json({ error: "Card not found" });
    }

    const card = await Card.findById(cardId);
    if (!card) return res.status(404).json({ error: "Card not found" });

    const taskList = await List.findById(card.listId);
    const board = taskList ? await Board.findById(taskList.boardId) : null;
    const role = board ? await getWorkspaceRole(req.user._id, board.workspaceId) : null;
    if (!role || !EDITABLE_ROLES.has(role)) {
      return res.status(403).json({ error: "Forbidden: Viewers cannot upload attachments" });
    }

    try {
      const saved = await validateAndSaveUploadedFile({
        workspaceId: board.workspaceId,
        uploadedBy: req.user._id,
        fileName: req.body?.fileName,
        mimeType: req.body?.mimeType,
        contentBase64: req.body?.contentBase64,
      });

      const attachmentEntry = {
        fileId: saved._id,
        fileName: saved.originalName,
        mimeType: saved.mimeType,
        size: saved.size,
        uploadedBy: req.user._id,
        uploadedByEmail: req.user.email,
        uploadedAt: new Date(),
      };

      const prevSnapshot = serializeCard(card, await getReactionsForSingleCard(card._id));
      const updatedCard = await Card.findByIdAndUpdate(
        card._id,
        {
          $push: { attachments: attachmentEntry },
          $inc: { version: 1 },
        },
        { new: true }
      ).populate("assigneeId", "email name avatarColor");

      const reactions = await getReactionsForSingleCard(card._id);
      const cardDto = serializeCard(updatedCard, reactions);

      const logEntry = await ActivityLog.create({
        workspaceId: board.workspaceId,
        boardId: board._id,
        cardId: card._id,
        userId: req.user._id,
        actionType: "uploaded_attachment",
        details: `Uploaded "${saved.originalName}" to "${card.title}"`,
        metadata: { fileName: saved.originalName, size: saved.size },
        previousState: prevSnapshot,
        newState: cardDto,
        isUndone: true,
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

      return res.status(201).json({ card: cardDto, attachment: attachmentEntry });
    } catch (err) {
      return res.status(err.statusCode || 400).json({ error: err.message });
    }
  });

  app.delete("/api/cards/:cardId/attachments/:fileId", requireAuth, async (req, res) => {
    const { cardId, fileId } = req.params;
    if (!mongoose.isValidObjectId(cardId) || !mongoose.isValidObjectId(fileId)) {
      return res.status(404).json({ error: "Card or attachment not found" });
    }

    const card = await Card.findById(cardId);
    if (!card) return res.status(404).json({ error: "Card not found" });

    const taskList = await List.findById(card.listId);
    const board = taskList ? await Board.findById(taskList.boardId) : null;
    const role = board ? await getWorkspaceRole(req.user._id, board.workspaceId) : null;
    if (!role || !EDITABLE_ROLES.has(role)) {
      return res.status(403).json({ error: "Forbidden: Viewers cannot remove attachments" });
    }

    const updatedCard = await Card.findByIdAndUpdate(
      card._id,
      {
        $pull: { attachments: { fileId } },
        $inc: { version: 1 },
      },
      { new: true }
    ).populate("assigneeId", "email name avatarColor");

    const reactions = await getReactionsForSingleCard(card._id);
    const cardDto = serializeCard(updatedCard, reactions);

    io.emit("board_sync", {
      event: "board_sync",
      sourceSid: null,
      serverTimestamp: new Date().toISOString(),
      card: cardDto,
    });

    return res.json({ card: cardDto });
  });

  // -------------------------------------------------------------------------
  // FEATURE 1: LIVE TEAM CHAT ROUTES
  // -------------------------------------------------------------------------
  app.get("/api/workspaces/:workspaceId/chat/bootstrap", requireAuth, async (req, res) => {
    const { workspaceId } = req.params;
    if (!mongoose.isValidObjectId(workspaceId)) {
      return res.status(404).json({ error: "Workspace not found" });
    }

    const role = await getWorkspaceRole(req.user._id, workspaceId);
    if (!role) {
      return res.status(403).json({ error: "Forbidden: not a workspace member" });
    }

    await ensureWorkspaceGroupConversation(workspaceId, req.user._id);

    const [conversations, memberRows] = await Promise.all([
      Conversation.find({
        workspaceId,
        $or: [{ type: "group" }, { type: "direct", participants: req.user._id }],
      })
        .populate("participants", "email name avatarColor")
        .sort({ type: 1, lastMessageAt: -1 }),
      WorkspaceMember.find({ workspaceId }).populate("userId", "email name avatarColor"),
    ]);

    const uidStr = String(req.user._id);
    const memberProfiles = memberRows
      .filter((m) => m.userId)
      .map((m) => ({
        userId: String(m.userId._id),
        email: m.userId.email,
        name: deriveDisplayName(m.userId),
        avatarColor: m.userId.avatarColor || deriveAvatarColor(m.userId.email),
        role: m.role,
        isOnline: activeUserSockets.has(String(m.userId._id)),
      }));

    const conversationsPayload = await Promise.all(
      conversations.map(async (conv) => {
        const cursorObj = (conv.readCursors || []).find((c) => String(c.userId) === uidStr);
        const lastReadAt = cursorObj ? new Date(cursorObj.lastReadAt) : new Date(0);

        const [lastMessageDoc, unreadCount] = await Promise.all([
          ChatMessage.findOne({ conversationId: conv._id, isDeleted: false })
            .sort({ createdAt: -1, _id: -1 })
            .populate("senderId", "email name avatarColor"),
          ChatMessage.countDocuments({
            conversationId: conv._id,
            senderId: { $ne: req.user._id },
            isDeleted: false,
            createdAt: { $gt: lastReadAt },
          }),
        ]);

        const participants = (conv.participants || [])
          .filter(Boolean)
          .map((p) => ({
            userId: String(p._id),
            email: p.email,
            name: deriveDisplayName(p),
            avatarColor: p.avatarColor || deriveAvatarColor(p.email),
            isOnline: activeUserSockets.has(String(p._id)),
          }));

        let displayTitle = conv.name || "# general";
        if (conv.type === "direct") {
          const other = participants.find((p) => p.userId !== uidStr);
          displayTitle = other ? other.name : "Direct Message";
        }

        return {
          id: String(conv._id),
          workspaceId: String(conv.workspaceId),
          type: conv.type,
          name: displayTitle,
          participants,
          unreadCount,
          lastMessageAt: new Date(conv.lastMessageAt).toISOString(),
          lastMessage: lastMessageDoc ? serializeChatMessage(lastMessageDoc) : null,
        };
      })
    );

    res.json({
      conversations: conversationsPayload,
      members: memberProfiles,
      onlineUserIds: memberProfiles.filter((m) => m.isOnline).map((m) => m.userId),
    });
  });

  app.post("/api/workspaces/:workspaceId/chat/direct", requireAuth, async (req, res) => {
    const { workspaceId } = req.params;
    const targetUserId = String(req.body?.targetUserId ?? "").trim();

    if (!mongoose.isValidObjectId(workspaceId) || !mongoose.isValidObjectId(targetUserId)) {
      return res.status(400).json({ error: "Valid workspaceId and targetUserId are required." });
    }

    const [actorRole, targetRole] = await Promise.all([
      getWorkspaceRole(req.user._id, workspaceId),
      getWorkspaceRole(targetUserId, workspaceId),
    ]);

    if (!actorRole || !targetRole) {
      return res.status(403).json({ error: "Both users must belong to this workspace." });
    }
    if (String(req.user._id) === targetUserId) {
      return res.status(400).json({ error: "Cannot start a direct chat with yourself." });
    }

    const sortedIds = [String(req.user._id), targetUserId].sort();
    const directKey = `${workspaceId}:${sortedIds[0]}:${sortedIds[1]}`;

    let conv = await Conversation.findOne({ directKey }).populate(
      "participants",
      "email name avatarColor"
    );
    if (!conv) {
      conv = await Conversation.create({
        workspaceId,
        type: "direct",
        name: null,
        participants: sortedIds,
        directKey,
        createdBy: req.user._id,
        lastMessageAt: new Date(),
      });
      await conv.populate("participants", "email name avatarColor");
    }

    const uidStr = String(req.user._id);
    const participants = conv.participants.map((p) => ({
      userId: String(p._id),
      email: p.email,
      name: deriveDisplayName(p),
      avatarColor: p.avatarColor || deriveAvatarColor(p.email),
      isOnline: activeUserSockets.has(String(p._id)),
    }));
    const other = participants.find((p) => p.userId !== uidStr);

    res.status(201).json({
      conversation: {
        id: String(conv._id),
        workspaceId: String(conv.workspaceId),
        type: conv.type,
        name: other ? other.name : "Direct Message",
        participants,
        unreadCount: 0,
        lastMessageAt: new Date(conv.lastMessageAt).toISOString(),
        lastMessage: null,
      },
    });
  });

  app.get("/api/chat/conversations/:conversationId/messages", requireAuth, async (req, res) => {
    const { conversationId } = req.params;
    if (!mongoose.isValidObjectId(conversationId)) {
      return res.status(404).json({ error: "Conversation not found" });
    }

    const conv = await Conversation.findById(conversationId);
    if (!conv) return res.status(404).json({ error: "Conversation not found" });

    if (!(await canAccessConversation(conv, req.user._id))) {
      return res.status(403).json({ error: "Forbidden: unauthorized conversation access" });
    }

    const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 50));
    const query = { conversationId: conv._id };

    const q = typeof req.query.q === "string" ? req.query.q.trim() : "";
    if (q) {
      query.isDeleted = false;
      query.body = { $regex: escapeRegExp(q), $options: "i" };
    }

    if (typeof req.query.before === "string" && req.query.before.trim()) {
      const beforeDate = new Date(req.query.before.trim());
      if (!Number.isNaN(beforeDate.getTime())) {
        query.createdAt = { $lt: beforeDate };
      }
    }

    const docs = await ChatMessage.find(query)
      .sort({ createdAt: -1, _id: -1 })
      .limit(limit + 1)
      .populate("senderId", "email name avatarColor");

    const hasMore = docs.length > limit;
    const sliced = hasMore ? docs.slice(0, limit) : docs;
    sliced.reverse();

    res.json({
      messages: sliced.map(serializeChatMessage),
      hasMore,
    });
  });

  app.post("/api/chat/conversations/:conversationId/messages", requireAuth, async (req, res) => {
    const { conversationId } = req.params;
    if (!mongoose.isValidObjectId(conversationId)) {
      return res.status(404).json({ error: "Conversation not found" });
    }

    const conv = await Conversation.findById(conversationId);
    if (!conv) return res.status(404).json({ error: "Conversation not found" });

    if (!(await canAccessConversation(conv, req.user._id))) {
      return res.status(403).json({ error: "Forbidden: unauthorized conversation access" });
    }

    const rate = checkChatRateLimit(req.user._id);
    if (!rate.allowed) {
      res.setHeader("Retry-After", String(rate.retryAfterSeconds));
      return res.status(429).json({
        error: `Slow down: rate limit reached. Try again in ${rate.retryAfterSeconds}s.`,
      });
    }

    const body = String(req.body?.body ?? "").trim();
    const rawAttachments = Array.isArray(req.body?.attachments) ? req.body.attachments : [];
    const clientMessageId = req.body?.clientMessageId
      ? String(req.body.clientMessageId).trim().slice(0, 80)
      : null;

    if (!body && rawAttachments.length === 0) {
      return res.status(400).json({ error: "Message text or attachment is required." });
    }

    const verifiedAttachments = [];
    for (const att of rawAttachments.slice(0, 5)) {
      if (!att?.fileId || !mongoose.isValidObjectId(String(att.fileId))) continue;
      const fileDoc = await UploadedFile.findOne({
        _id: att.fileId,
        workspaceId: conv.workspaceId,
      }).select("originalName mimeType size");
      if (fileDoc) {
        verifiedAttachments.push({
          fileId: fileDoc._id,
          fileName: fileDoc.originalName,
          mimeType: fileDoc.mimeType,
          size: fileDoc.size,
        });
      }
    }

    if (clientMessageId) {
      const existingDup = await ChatMessage.findOne({
        conversationId: conv._id,
        senderId: req.user._id,
        clientMessageId,
      }).populate("senderId", "email name avatarColor");
      if (existingDup) {
        return res.status(200).json({ message: serializeChatMessage(existingDup), duplicate: true });
      }
    }

    const msgDoc = await ChatMessage.create({
      conversationId: conv._id,
      workspaceId: conv.workspaceId,
      senderId: req.user._id,
      clientMessageId,
      body: body.slice(0, 4000),
      attachments: verifiedAttachments,
    });
    await msgDoc.populate("senderId", "email name avatarColor");

    conv.lastMessageAt = msgDoc.createdAt;
    conv.readCursors = updateReadCursorArray(conv.readCursors, req.user._id, msgDoc.createdAt);
    await conv.save();

    const dto = serializeChatMessage(msgDoc);
    await emitToConversationUsers(conv, "chat_message_new", { message: dto });

    return res.status(201).json({ message: dto });
  });

  app.patch("/api/chat/messages/:messageId", requireAuth, async (req, res) => {
    const { messageId } = req.params;
    if (!mongoose.isValidObjectId(messageId)) {
      return res.status(404).json({ error: "Message not found" });
    }

    const msg = await ChatMessage.findById(messageId);
    if (!msg) return res.status(404).json({ error: "Message not found" });

    const conv = await Conversation.findById(msg.conversationId);
    if (!conv || !(await canAccessConversation(conv, req.user._id))) {
      return res.status(403).json({ error: "Forbidden" });
    }

    if (String(msg.senderId) !== String(req.user._id)) {
      return res.status(403).json({ error: "You can only edit your own messages." });
    }
    if (msg.isDeleted) {
      return res.status(400).json({ error: "Deleted messages cannot be edited." });
    }

    const body = String(req.body?.body ?? "").trim();
    if (!body) {
      return res.status(400).json({ error: "Updated message body cannot be empty." });
    }

    msg.body = body.slice(0, 4000);
    msg.isEdited = true;
    msg.editedAt = new Date();
    await msg.save();
    await msg.populate("senderId", "email name avatarColor");

    const dto = serializeChatMessage(msg);
    await emitToConversationUsers(conv, "chat_message_updated", { message: dto });

    return res.json({ message: dto });
  });

  app.delete("/api/chat/messages/:messageId", requireAuth, async (req, res) => {
    const { messageId } = req.params;
    if (!mongoose.isValidObjectId(messageId)) {
      return res.status(404).json({ error: "Message not found" });
    }

    const msg = await ChatMessage.findById(messageId);
    if (!msg) return res.status(404).json({ error: "Message not found" });

    const conv = await Conversation.findById(msg.conversationId);
    if (!conv || !(await canAccessConversation(conv, req.user._id))) {
      return res.status(403).json({ error: "Forbidden" });
    }

    if (String(msg.senderId) !== String(req.user._id)) {
      return res.status(403).json({ error: "You can only delete your own messages." });
    }

    msg.isDeleted = true;
    msg.deletedAt = new Date();
    msg.body = "";
    msg.attachments = [];
    await msg.save();
    await msg.populate("senderId", "email name avatarColor");

    const dto = serializeChatMessage(msg);
    await emitToConversationUsers(conv, "chat_message_deleted", { message: dto });

    return res.json({ message: dto });
  });

  app.post("/api/chat/conversations/:conversationId/read", requireAuth, async (req, res) => {
    const { conversationId } = req.params;
    if (!mongoose.isValidObjectId(conversationId)) {
      return res.status(404).json({ error: "Conversation not found" });
    }

    const conv = await Conversation.findById(conversationId);
    if (!conv || !(await canAccessConversation(conv, req.user._id))) {
      return res.status(403).json({ error: "Forbidden" });
    }

    const now = new Date();
    conv.readCursors = updateReadCursorArray(conv.readCursors, req.user._id, now);
    await conv.save();

    io.to(`user_${String(req.user._id)}`).emit("chat_read_updated", {
      conversationId: String(conv._id),
      unreadCount: 0,
    });

    return res.json({ ok: true, conversationId: String(conv._id), lastReadAt: now.toISOString() });
  });

  // -------------------------------------------------------------------------
  // FEATURE 2: VOICE & VIDEO MEETINGS (WebRTC + Signaling Auth)
  // -------------------------------------------------------------------------
  app.get("/api/meetings/ice-config", requireAuth, (_req, res) => {
    res.json({ iceServers: getIceServersConfig() });
  });

  app.get("/api/workspaces/:workspaceId/meetings", requireAuth, async (req, res) => {
    const { workspaceId } = req.params;
    if (!mongoose.isValidObjectId(workspaceId)) {
      return res.status(404).json({ error: "Workspace not found" });
    }
    const role = await getWorkspaceRole(req.user._id, workspaceId);
    if (!role) {
      return res.status(403).json({ error: "Forbidden" });
    }

    const meetings = await Meeting.find({ workspaceId, status: "active" })
      .populate("createdBy", "email name avatarColor")
      .sort({ startedAt: -1 })
      .limit(20);

    const payload = await Promise.all(
      meetings.map(async (m) => {
        const parts = await getActiveMeetingParticipantsDto(m._id);
        return sanitizeMeetingDto(m, parts);
      })
    );

    res.json({ meetings: payload });
  });

  app.post("/api/workspaces/:workspaceId/meetings", requireAuth, async (req, res) => {
    const { workspaceId } = req.params;
    if (!mongoose.isValidObjectId(workspaceId)) {
      return res.status(404).json({ error: "Workspace not found" });
    }
    const role = await getWorkspaceRole(req.user._id, workspaceId);
    if (!role) {
      return res.status(403).json({ error: "Forbidden: not a workspace member" });
    }

    const rawTitle = String(req.body?.title ?? "").trim();
    const title = rawTitle || `${deriveDisplayName(req.user)}'s Instant Meeting`;
    const boardId =
      req.body?.boardId && mongoose.isValidObjectId(String(req.body.boardId))
        ? req.body.boardId
        : null;

    const inviteCode = crypto.randomBytes(8).toString("hex");
    const meeting = await Meeting.create({
      workspaceId,
      boardId,
      title: title.slice(0, 120),
      inviteCode,
      createdBy: req.user._id,
      status: "active",
      startedAt: new Date(),
    });
    await meeting.populate("createdBy", "email name avatarColor");

    const dto = sanitizeMeetingDto(meeting, []);
    io.to(`workspace_${workspaceId}`).emit("meeting_created", { meeting: dto });

    res.status(201).json({ meeting: dto, iceServers: getIceServersConfig() });
  });

  app.post("/api/meetings/join/:inviteCode", requireAuth, async (req, res) => {
    const code = String(req.params.inviteCode ?? "").trim();
    if (!code) {
      return res.status(400).json({ error: "Meeting invite code is required" });
    }

    const meeting = await Meeting.findOne({ inviteCode: code }).populate(
      "createdBy",
      "email name avatarColor"
    );
    if (!meeting) {
      return res.status(404).json({ error: "Meeting not found" });
    }
    if (meeting.status !== "active") {
      return res.status(410).json({ error: "This meeting has already ended." });
    }

    const role = await getWorkspaceRole(req.user._id, meeting.workspaceId);
    if (!role) {
      return res.status(403).json({
        error: "Forbidden: only members of this workspace can join this meeting.",
      });
    }

    await MeetingParticipant.findOneAndUpdate(
      { meetingId: meeting._id, userId: req.user._id },
      {
        $set: {
          status: "joined",
          joinedAt: new Date(),
          leftAt: null,
        },
      },
      { upsert: true, new: true }
    );

    const parts = await getActiveMeetingParticipantsDto(meeting._id);
    const dto = sanitizeMeetingDto(meeting, parts);

    res.json({
      meeting: dto,
      iceServers: getIceServersConfig(),
    });
  });

  app.post("/api/meetings/:meetingId/end", requireAuth, async (req, res) => {
    const { meetingId } = req.params;
    if (!mongoose.isValidObjectId(meetingId)) {
      return res.status(404).json({ error: "Meeting not found" });
    }

    const meeting = await Meeting.findById(meetingId);
    if (!meeting) return res.status(404).json({ error: "Meeting not found" });

    const role = await getWorkspaceRole(req.user._id, meeting.workspaceId);
    if (!role) return res.status(403).json({ error: "Forbidden" });

    const isHost = String(meeting.createdBy) === String(req.user._id);
    if (!isHost && !["Owner", "Admin"].includes(role)) {
      return res.status(403).json({ error: "Only host, Owner, or Admin can end the meeting." });
    }

    meeting.status = "ended";
    meeting.endedAt = new Date();
    await meeting.save();

    await MeetingParticipant.updateMany(
      { meetingId: meeting._id, status: "joined" },
      { $set: { status: "left", leftAt: new Date() } }
    );

    io.to(`meeting_${String(meeting._id)}`).emit("meeting_ended", {
      meetingId: String(meeting._id),
      endedBy: req.user.email,
    });
    io.to(`workspace_${String(meeting.workspaceId)}`).emit("meeting_ended", {
      meetingId: String(meeting._id),
      endedBy: req.user.email,
    });

    res.json({ ok: true, meetingId: String(meeting._id) });
  });

  // -------------------------------------------------------------------------
  // FEATURE 3: ACTIVITY FEED (Filtered, Searchable, Paginated)
  // -------------------------------------------------------------------------
  app.get("/api/workspaces/:workspaceId/activity", requireAuth, async (req, res) => {
    const { workspaceId } = req.params;
    if (!mongoose.isValidObjectId(workspaceId)) {
      return res.status(404).json({ error: "Workspace not found" });
    }
    if (!(await getWorkspaceRole(req.user._id, workspaceId))) {
      return res.status(403).json({ error: "Forbidden" });
    }

    const wsBoards = await Board.find({ workspaceId }).select("_id").lean();
    const wsBoardIds = wsBoards.map((b) => b._id);

    const conditions = [
      {
        $or: [
          { workspaceId: new mongoose.Types.ObjectId(workspaceId) },
          ...(wsBoardIds.length > 0 ? [{ boardId: { $in: wsBoardIds } }] : []),
        ],
      },
    ];

    if (req.query.boardId && mongoose.isValidObjectId(String(req.query.boardId))) {
      conditions.push({ boardId: new mongoose.Types.ObjectId(String(req.query.boardId)) });
    }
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
    } else {
      const range = {};
      if (typeof req.query.dateFrom === "string" && req.query.dateFrom.trim()) {
        const dFrom = new Date(req.query.dateFrom.trim());
        if (!Number.isNaN(dFrom.getTime())) range.$gte = dFrom;
      }
      if (typeof req.query.dateTo === "string" && req.query.dateTo.trim()) {
        const dTo = new Date(req.query.dateTo.trim());
        if (!Number.isNaN(dTo.getTime())) range.$lte = dTo;
      }
      if (Object.keys(range).length > 0) conditions.push({ createdAt: range });
    }

    const q = typeof req.query.q === "string" ? req.query.q.trim() : "";
    if (q) {
      const re = new RegExp(escapeRegExp(q), "i");
      const matchingUsers = await User.find({ $or: [{ email: re }, { name: re }] })
        .select("_id")
        .lean();
      conditions.push({
        $or: [
          { details: re },
          { actionType: re },
          { "newState.title": re },
          { "previousState.title": re },
          ...(matchingUsers.length > 0 ? [{ userId: { $in: matchingUsers.map((u) => u._id) } }] : []),
        ],
      });
    }

    const mongoQuery = conditions.length === 1 ? conditions[0] : { $and: conditions };
    const limit = Math.min(50, Math.max(1, Number(req.query.limit) || 20));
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

  // -------------------------------------------------------------------------
  // FEATURE 4: TEAM LEADERBOARD (Server-Computed Rankings & Badges)
  // -------------------------------------------------------------------------
  app.get("/api/workspaces/:workspaceId/leaderboard", requireAuth, async (req, res) => {
    const { workspaceId } = req.params;
    if (!mongoose.isValidObjectId(workspaceId)) {
      return res.status(404).json({ error: "Workspace not found" });
    }
    if (!(await getWorkspaceRole(req.user._id, workspaceId))) {
      return res.status(403).json({ error: "Forbidden" });
    }

    const period = ["all", "weekly", "monthly"].includes(req.query.period)
      ? req.query.period
      : "all";

    const boards = await Board.find({ workspaceId }).select("_id").lean();
    await ensureDoneCardsHavePointsInitialized(
      workspaceId,
      boards.map((b) => b._id)
    );

    const data = await getWorkspaceLeaderboard(workspaceId, period);
    res.json({ workspaceId, ...data });
  });

  // Explicit card completion toggle endpoint (also available via card_update socket)
  app.patch("/api/cards/:cardId/complete", requireAuth, async (req, res) => {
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
      return res.status(403).json({ error: "Forbidden: Viewers cannot update task completion" });
    }

    const nextCompleted =
      typeof req.body?.isCompleted === "boolean" ? req.body.isCompleted : !card.isCompleted;
    const prevSnapshot = serializeCard(card, await getReactionsForSingleCard(card._id));

    const updated = await Card.findByIdAndUpdate(
      card._id,
      {
        $set: {
          isCompleted: nextCompleted,
          completedAt: nextCompleted ? new Date() : null,
          completedBy: nextCompleted ? req.user._id : null,
        },
        $inc: { version: 1 },
      },
      { new: true }
    ).populate("assigneeId", "email name avatarColor");

    const syncRes = await syncCardCompletionPoints({
      card: updated,
      workspaceId: board.workspaceId,
      boardId: board._id,
      actorUserId: req.user._id,
      isCompleted: nextCompleted,
    });

    const cardDto = serializeCard(updated, await getReactionsForSingleCard(updated._id));
    const logEntry = await ActivityLog.create({
      workspaceId: board.workspaceId,
      boardId: board._id,
      cardId: updated._id,
      userId: req.user._id,
      actionType: nextCompleted ? "completed_card" : "reopened_card",
      details: nextCompleted
        ? `Completed task "${updated.title}"`
        : `Reopened task "${updated.title}"`,
      previousState: prevSnapshot,
      newState: cardDto,
      isUndone: false,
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
    if (syncRes.changed) {
      io.to(`workspace_${String(board.workspaceId)}`).emit("leaderboard_updated", {
        workspaceId: String(board.workspaceId),
      });
    }

    res.json({ card: cardDto });
  });

  // -------------------------------------------------------------------------
  // FEATURE 5: TASK REACTIONS (Unique Constraint, Rate Limit, Preferences)
  // -------------------------------------------------------------------------
  app.post("/api/cards/:cardId/reactions", requireAuth, async (req, res) => {
    const { cardId } = req.params;
    if (!mongoose.isValidObjectId(cardId)) {
      return res.status(404).json({ error: "Card not found" });
    }

    const emoji = String(req.body?.emoji ?? "").trim();
    if (!ALLOWED_REACTIONS.includes(emoji)) {
      return res.status(400).json({ error: "Unsupported reaction emoji." });
    }

    const card = await Card.findById(cardId);
    if (!card) return res.status(404).json({ error: "Card not found" });

    const taskList = await List.findById(card.listId);
    const board = taskList ? await Board.findById(taskList.boardId) : null;
    if (!board || !(await getWorkspaceRole(req.user._id, board.workspaceId))) {
      return res.status(403).json({ error: "Forbidden: not a workspace member" });
    }

    const rate = checkReactionRateLimit(req.user._id);
    if (!rate.allowed) {
      res.setHeader("Retry-After", String(rate.retryAfterSeconds));
      return res.status(429).json({ error: `Rate limit exceeded. Try again in ${rate.retryAfterSeconds}s.` });
    }

    try {
      await TaskReaction.create({
        workspaceId: board.workspaceId,
        boardId: board._id,
        cardId: card._id,
        userId: req.user._id,
        emoji,
      });
    } catch (err) {
      if (err?.code === 11000) {
        return res.status(409).json({
          error: "You already reacted with this emoji on this task.",
          code: "DUPLICATE_REACTION",
        });
      }
      throw err;
    }

    const reactions = await getReactionsForSingleCard(card._id);
    io.to(`workspace_${String(board.workspaceId)}`).emit("card_reactions_updated", {
      boardId: String(board._id),
      cardId: String(card._id),
      reactions,
    });

    // Notify assignee (or card creator if unassigned) when allowed by preferences
    let notifyTargetId = card.assigneeId ? String(card.assigneeId) : null;
    if (!notifyTargetId) {
      const createdLog = await ActivityLog.findOne({
        cardId: card._id,
        actionType: "created_card",
      })
        .select("userId")
        .lean();
      if (createdLog?.userId) notifyTargetId = String(createdLog.userId);
    }

    if (notifyTargetId && notifyTargetId !== String(req.user._id)) {
      const targetUser = await User.findById(notifyTargetId).select("notificationPreferences").lean();
      if (targetUser && targetUser.notificationPreferences?.reactions !== false) {
        await createAndEmitNotification(
          notifyTargetId,
          card._id,
          "reaction",
          `${deriveDisplayName(req.user)} reacted ${emoji} to '${card.title}'.`
        );
      }
    }

    void recalculateUserPointsAndBadges(req.user._id, board.workspaceId).catch(() => {});

    return res.status(201).json({ cardId: String(card._id), reactions });
  });

  app.delete("/api/cards/:cardId/reactions", requireAuth, async (req, res) => {
    const { cardId } = req.params;
    if (!mongoose.isValidObjectId(cardId)) {
      return res.status(404).json({ error: "Card not found" });
    }

    const emoji = String(req.body?.emoji ?? req.query.emoji ?? "").trim();
    if (!ALLOWED_REACTIONS.includes(emoji)) {
      return res.status(400).json({ error: "Unsupported reaction emoji." });
    }

    const card = await Card.findById(cardId);
    if (!card) return res.status(404).json({ error: "Card not found" });

    const taskList = await List.findById(card.listId);
    const board = taskList ? await Board.findById(taskList.boardId) : null;
    if (!board || !(await getWorkspaceRole(req.user._id, board.workspaceId))) {
      return res.status(403).json({ error: "Forbidden" });
    }

    const rate = checkReactionRateLimit(req.user._id);
    if (!rate.allowed) {
      res.setHeader("Retry-After", String(rate.retryAfterSeconds));
      return res.status(429).json({ error: `Rate limit exceeded. Try again in ${rate.retryAfterSeconds}s.` });
    }

    await TaskReaction.deleteOne({
      cardId: card._id,
      userId: req.user._id,
      emoji,
    });

    const reactions = await getReactionsForSingleCard(card._id);
    io.to(`workspace_${String(board.workspaceId)}`).emit("card_reactions_updated", {
      boardId: String(board._id),
      cardId: String(card._id),
      reactions,
    });

    return res.json({ cardId: String(card._id), reactions });
  });
}
