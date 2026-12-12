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
  TaskReaction,
  UploadedFile,
  User,
  WorkspaceMember,
  deriveAvatarColor,
  deriveDisplayName,
  serializeChatMessage,
} from "../models.js";
import {
  getIceServersConfig,
  getReactionsForSingleCard,
  recalculateUserPointsAndBadges,
} from "../collaborationService.js";
import { getActiveMeetingParticipantsDto } from "../routes/collaborationRoutes.js";

export async function joinUserWorkspaceRooms(socket, userId) {
  if (mongoose.connection.readyState !== 1) return [];
  const memberships = await WorkspaceMember.find({ userId }).select("workspaceId").lean();
  const wsIds = memberships.map((m) => String(m.workspaceId));
  for (const wsId of wsIds) {
    socket.join(`workspace_${wsId}`);
  }
  return wsIds;
}

export function registerCollaborationSocketHandlers({
  io,
  socket,
  socketUser,
  activeUserSockets,
  getWorkspaceRole,
  createAndEmitNotification,
  checkChatRateLimit,
  checkReactionRateLimit,
}) {
  const uid = String(socketUser._id);
  const wasAlreadyOnline = (activeUserSockets.get(uid)?.size ?? 0) > 1;

  // Join all workspace rooms for this authenticated user & notify presence
  void joinUserWorkspaceRooms(socket, socketUser._id)
    .then((wsIds) => {
      if (!wasAlreadyOnline) {
        for (const wsId of wsIds) {
          io.to(`workspace_${wsId}`).emit("presence_update", {
            workspaceId: wsId,
            userId: uid,
            isOnline: true,
          });
        }
      }
    })
    .catch((err) => {
      console.error("[SocketIO] Failed joining workspace rooms:", err);
    });

  // -------------------------------------------------------------------------
  // Disconnect Cleanup: Presence + Active Meeting Leave
  // -------------------------------------------------------------------------
  socket.on("disconnect", async () => {
    try {
      if (mongoose.connection.readyState !== 1) return;
      // Remove from active meetings tied specifically to this socket
      const activeParts = await MeetingParticipant.find({
        socketId: socket.id,
        status: "joined",
      });

      for (const part of activeParts) {
        part.status = "left";
        part.leftAt = new Date();
        await part.save();

        const participants = await getActiveMeetingParticipantsDto(part.meetingId);
        io.to(`meeting_${String(part.meetingId)}`).emit("meeting_participant_left", {
          meetingId: String(part.meetingId),
          userId: uid,
          socketId: socket.id,
          participants,
          participantCount: participants.length,
        });

        const meeting = await Meeting.findById(part.meetingId).select("workspaceId").lean();
        if (meeting) {
          io.to(`workspace_${String(meeting.workspaceId)}`).emit("meeting_updated", {
            meetingId: String(part.meetingId),
            participantCount: participants.length,
          });
        }
      }

      // Broadcast offline presence only when user has no remaining open sockets
      if (!activeUserSockets.has(uid)) {
        const memberships = await WorkspaceMember.find({ userId: uid })
          .select("workspaceId")
          .lean();
        for (const m of memberships) {
          io.to(`workspace_${String(m.workspaceId)}`).emit("presence_update", {
            workspaceId: String(m.workspaceId),
            userId: uid,
            isOnline: false,
          });
        }
      }
    } catch (err) {
      if (err?.name === "MongoClientClosedError" || mongoose.connection.readyState !== 1) return;
      console.error("[SocketIO] Disconnect collaboration cleanup failed:", err);
    }
  });

  // -------------------------------------------------------------------------
  // FEATURE 1: CHAT SOCKET EVENTS
  // -------------------------------------------------------------------------
  async function authorizeConversation(conversationId) {
    if (!conversationId || !mongoose.isValidObjectId(String(conversationId))) return null;
    const conv = await Conversation.findById(conversationId);
    if (!conv) return null;
    const role = await getWorkspaceRole(uid, conv.workspaceId);
    if (!role) return null;
    if (conv.type === "direct" && !conv.participants.some((p) => String(p) === uid)) {
      return null;
    }
    return conv;
  }

  async function emitToConversationUsers(conv, eventName, payload, excludeSocket = false) {
    const userIds =
      conv.type === "direct"
        ? conv.participants.map((p) => String(p))
        : (await WorkspaceMember.find({ workspaceId: conv.workspaceId }).select("userId").lean()).map(
            (m) => String(m.userId)
          );

    for (const targetUid of userIds) {
      if (excludeSocket) {
        socket.to(`user_${targetUid}`).emit(eventName, payload);
      } else {
        io.to(`user_${targetUid}`).emit(eventName, payload);
      }
    }
  }

  socket.on("chat_send_message", async (data, ack) => {
    const respond = typeof ack === "function" ? ack : () => {};
    const conv = await authorizeConversation(data?.conversationId);
    if (!conv) {
      return respond({ ok: false, error: "Forbidden: unauthorized conversation." });
    }

    const rate = checkChatRateLimit(uid);
    if (!rate.allowed) {
      return respond({
        ok: false,
        error: `Rate limit exceeded. Try again in ${rate.retryAfterSeconds}s.`,
      });
    }

    const body = String(data?.body ?? "").trim();
    const rawAttachments = Array.isArray(data?.attachments) ? data.attachments : [];
    const clientMessageId = data?.clientMessageId
      ? String(data.clientMessageId).trim().slice(0, 80)
      : null;

    if (!body && rawAttachments.length === 0) {
      return respond({ ok: false, error: "Message text or attachment is required." });
    }

    if (clientMessageId) {
      const existing = await ChatMessage.findOne({
        conversationId: conv._id,
        senderId: uid,
        clientMessageId,
      }).populate("senderId", "email name avatarColor");
      if (existing) {
        return respond({ ok: true, duplicate: true, message: serializeChatMessage(existing) });
      }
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

    const msgDoc = await ChatMessage.create({
      conversationId: conv._id,
      workspaceId: conv.workspaceId,
      senderId: uid,
      clientMessageId,
      body: body.slice(0, 4000),
      attachments: verifiedAttachments,
    });
    await msgDoc.populate("senderId", "email name avatarColor");

    conv.lastMessageAt = msgDoc.createdAt;
    const cursors = Array.isArray(conv.readCursors) ? [...conv.readCursors] : [];
    const idx = cursors.findIndex((c) => String(c.userId) === uid);
    if (idx >= 0) cursors[idx] = { userId: uid, lastReadAt: msgDoc.createdAt };
    else cursors.push({ userId: uid, lastReadAt: msgDoc.createdAt });
    conv.readCursors = cursors;
    await conv.save();

    const dto = serializeChatMessage(msgDoc);
    await emitToConversationUsers(conv, "chat_message_new", { message: dto });
    return respond({ ok: true, message: dto });
  });

  socket.on("chat_typing_start", async (data) => {
    const conv = await authorizeConversation(data?.conversationId);
    if (!conv) return;
    const freshUser = await User.findById(uid).select("email name").lean();
    await emitToConversationUsers(
      conv,
      "chat_typing",
      {
        conversationId: String(conv._id),
        userId: uid,
        userName: deriveDisplayName(freshUser || socketUser),
        isTyping: true,
      },
      true
    );
  });

  socket.on("chat_typing_stop", async (data) => {
    const conv = await authorizeConversation(data?.conversationId);
    if (!conv) return;
    await emitToConversationUsers(
      conv,
      "chat_typing",
      {
        conversationId: String(conv._id),
        userId: uid,
        userName: deriveDisplayName(socketUser),
        isTyping: false,
      },
      true
    );
  });

  socket.on("chat_mark_read", async (data) => {
    const conv = await authorizeConversation(data?.conversationId);
    if (!conv) return;
    const now = new Date();
    const cursors = Array.isArray(conv.readCursors) ? [...conv.readCursors] : [];
    const idx = cursors.findIndex((c) => String(c.userId) === uid);
    if (idx >= 0) cursors[idx] = { userId: uid, lastReadAt: now };
    else cursors.push({ userId: uid, lastReadAt: now });
    conv.readCursors = cursors;
    await conv.save();

    io.to(`user_${uid}`).emit("chat_read_updated", {
      conversationId: String(conv._id),
      unreadCount: 0,
    });
  });

  // -------------------------------------------------------------------------
  // FEATURE 2: WEBRTC VOICE & VIDEO SIGNALING (NO MEDIA CHUNKS OVER SOCKET)
  // -------------------------------------------------------------------------
  socket.on("meeting_join", async (data, ack) => {
    const respond = typeof ack === "function" ? ack : () => {};
    const meetingId = String(data?.meetingId ?? "").trim();
    if (!mongoose.isValidObjectId(meetingId)) {
      return respond({ ok: false, error: "Invalid meetingId" });
    }

    const meeting = await Meeting.findById(meetingId);
    if (!meeting || meeting.status !== "active") {
      return respond({ ok: false, error: "Meeting not found or already ended." });
    }

    const role = await getWorkspaceRole(uid, meeting.workspaceId);
    if (!role) {
      return respond({ ok: false, error: "Forbidden: not a workspace member." });
    }

    const isAudioOn = data?.isAudioOn !== false;
    const isVideoOn = data?.isVideoOn !== false;

    // Clean up any crashed/disconnected participant rows for this meeting
    const existingJoined = await MeetingParticipant.find({
      meetingId: meeting._id,
      status: "joined",
    }).select("_id socketId");
    for (const row of existingJoined) {
      if (!row.socketId || !io.sockets.sockets.has(row.socketId)) {
        await MeetingParticipant.updateOne(
          { _id: row._id },
          { $set: { status: "left", leftAt: new Date() } }
        );
      }
    }

    await MeetingParticipant.findOneAndUpdate(
      { meetingId: meeting._id, socketId: socket.id },
      {
        $set: {
          userId: uid,
          socketId: socket.id,
          status: "joined",
          isAudioOn,
          isVideoOn,
          isScreenSharing: false,
          joinedAt: new Date(),
          leftAt: null,
        },
      },
      { upsert: true, new: true }
    );

    const roomName = `meeting_${meetingId}`;
    socket.join(roomName);

    const participants = await getActiveMeetingParticipantsDto(meeting._id);
    const freshUser = await User.findById(uid).select("email name avatarColor").lean();
    const joinedProfile = {
      userId: uid,
      email: (freshUser || socketUser).email,
      name: deriveDisplayName(freshUser || socketUser),
      avatarColor:
        (freshUser || socketUser).avatarColor ||
        deriveAvatarColor((freshUser || socketUser).email),
      socketId: socket.id,
      isAudioOn,
      isVideoOn,
      isScreenSharing: false,
    };

    socket.to(roomName).emit("meeting_participant_joined", {
      meetingId,
      participant: joinedProfile,
      participants,
      participantCount: participants.length,
    });

    io.to(`workspace_${String(meeting.workspaceId)}`).emit("meeting_updated", {
      meetingId,
      participantCount: participants.length,
    });

    return respond({
      ok: true,
      meetingId,
      selfSocketId: socket.id,
      participants,
      iceServers: getIceServersConfig(),
    });
  });

  socket.on("meeting_leave", async (data, ack) => {
    const respond = typeof ack === "function" ? ack : () => {};
    const meetingId = String(data?.meetingId ?? "").trim();
    if (!mongoose.isValidObjectId(meetingId)) {
      return respond({ ok: false });
    }

    socket.leave(`meeting_${meetingId}`);
    await MeetingParticipant.updateOne(
      { meetingId, socketId: socket.id },
      { $set: { status: "left", leftAt: new Date(), isScreenSharing: false } }
    );

    const participants = await getActiveMeetingParticipantsDto(meetingId);
    io.to(`meeting_${meetingId}`).emit("meeting_participant_left", {
      meetingId,
      userId: uid,
      socketId: socket.id,
      participants,
      participantCount: participants.length,
    });

    const meeting = await Meeting.findById(meetingId).select("workspaceId").lean();
    if (meeting) {
      io.to(`workspace_${String(meeting.workspaceId)}`).emit("meeting_updated", {
        meetingId,
        participantCount: participants.length,
      });
    }

    return respond({ ok: true });
  });

  socket.on("meeting_media_state", async (data) => {
    const meetingId = String(data?.meetingId ?? "").trim();
    if (!mongoose.isValidObjectId(meetingId)) return;

    const part = await MeetingParticipant.findOne({
      meetingId,
      socketId: socket.id,
      status: "joined",
    });
    if (!part) return;

    if (typeof data?.isAudioOn === "boolean") part.isAudioOn = data.isAudioOn;
    if (typeof data?.isVideoOn === "boolean") part.isVideoOn = data.isVideoOn;
    if (typeof data?.isScreenSharing === "boolean") part.isScreenSharing = data.isScreenSharing;
    await part.save();

    io.to(`meeting_${meetingId}`).emit("meeting_media_state_updated", {
      meetingId,
      userId: uid,
      socketId: socket.id,
      isAudioOn: part.isAudioOn,
      isVideoOn: part.isVideoOn,
      isScreenSharing: part.isScreenSharing,
    });
  });

  async function relayWebRTCSignal(eventName, payloadKey, data) {
    const meetingId = String(data?.meetingId ?? "").trim();
    const targetSocketId = data?.targetSocketId ? String(data.targetSocketId).trim() : null;
    const targetUserId = data?.targetUserId ? String(data.targetUserId).trim() : null;
    if (!mongoose.isValidObjectId(meetingId)) return;
    if (!targetSocketId && (!targetUserId || !mongoose.isValidObjectId(targetUserId))) {
      return;
    }

    const targetQuery = targetSocketId
      ? { meetingId, socketId: targetSocketId, status: "joined" }
      : { meetingId, userId: targetUserId, status: "joined" };

    const [senderPart, targetPart, senderUser] = await Promise.all([
      MeetingParticipant.findOne({ meetingId, socketId: socket.id, status: "joined" }).lean(),
      MeetingParticipant.findOne(targetQuery).lean(),
      User.findById(uid).select("email name avatarColor").lean(),
    ]);
    if (!senderPart || !targetPart) return;

    const outPayload = {
      meetingId,
      fromUserId: uid,
      fromSocketId: socket.id,
      fromName: deriveDisplayName(senderUser || socketUser),
      fromAvatarColor:
        (senderUser || socketUser).avatarColor ||
        deriveAvatarColor((senderUser || socketUser).email),
      [payloadKey]: data?.[payloadKey],
    };

    if (targetPart.socketId && io.sockets.sockets.has(targetPart.socketId)) {
      io.to(targetPart.socketId).emit(eventName, outPayload);
    } else if (targetUserId) {
      io.to(`user_${targetUserId}`).emit(eventName, outPayload);
    }
  }

  socket.on("meeting_signal_offer", async (data) => {
    await relayWebRTCSignal("meeting_signal_offer", "offer", data);
  });

  socket.on("meeting_signal_answer", async (data) => {
    await relayWebRTCSignal("meeting_signal_answer", "answer", data);
  });

  socket.on("meeting_signal_ice", async (data) => {
    await relayWebRTCSignal("meeting_signal_ice", "candidate", data);
  });

  const MEETING_EMOJIS = new Set([...ALLOWED_REACTIONS, "😮"]);
  socket.on("meeting_reaction", async (data, ack) => {
    const respond = typeof ack === "function" ? ack : () => {};
    const meetingId = String(data?.meetingId ?? "").trim();
    const emoji = String(data?.emoji ?? "").trim();

    if (!mongoose.isValidObjectId(meetingId) || !MEETING_EMOJIS.has(emoji)) {
      return respond({ ok: false, error: "Invalid meetingId or emoji." });
    }

    const part = await MeetingParticipant.findOne({
      meetingId,
      socketId: socket.id,
      status: "joined",
    }).lean();
    if (!part) {
      return respond({ ok: false, error: "You must be joined in this meeting to react." });
    }

    const rate = checkReactionRateLimit(uid);
    if (!rate.allowed) {
      return respond({ ok: false, error: "Slow down on meeting reactions." });
    }

    const freshUser = await User.findById(uid).select("email name avatarColor").lean();
    const payload = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      meetingId,
      userId: uid,
      socketId: socket.id,
      senderName: deriveDisplayName(freshUser || socketUser),
      emoji,
      createdAt: new Date().toISOString(),
    };

    io.to(`meeting_${meetingId}`).emit("meeting_reaction_received", payload);
    return respond({ ok: true, reaction: payload });
  });

  // -------------------------------------------------------------------------
  // FEATURE 5: TASK REACTION REAL-TIME TOGGLE SOCKET EVENT
  // -------------------------------------------------------------------------
  socket.on("card_reaction_toggle", async (data, ack) => {
    const respond = typeof ack === "function" ? ack : () => {};
    const cardId = String(data?.cardId ?? "").trim();
    const emoji = String(data?.emoji ?? "").trim();

    if (!mongoose.isValidObjectId(cardId) || !ALLOWED_REACTIONS.includes(emoji)) {
      return respond({ ok: false, error: "Invalid cardId or emoji." });
    }

    const card = await Card.findById(cardId);
    if (!card) return respond({ ok: false, error: "Card not found." });

    const taskList = await List.findById(card.listId);
    const board = taskList ? await Board.findById(taskList.boardId) : null;
    if (!board || !(await getWorkspaceRole(uid, board.workspaceId))) {
      return respond({ ok: false, error: "Forbidden." });
    }

    const rate = checkReactionRateLimit(uid);
    if (!rate.allowed) {
      return respond({ ok: false, error: `Rate limit exceeded. Try again in ${rate.retryAfterSeconds}s.` });
    }

    const existing = await TaskReaction.findOne({ cardId: card._id, userId: uid, emoji });
    let added = false;
    if (existing) {
      await TaskReaction.deleteOne({ _id: existing._id });
    } else {
      try {
        await TaskReaction.create({
          workspaceId: board.workspaceId,
          boardId: board._id,
          cardId: card._id,
          userId: uid,
          emoji,
        });
        added = true;
      } catch (err) {
        if (err?.code !== 11000) throw err;
      }
    }

    const reactions = await getReactionsForSingleCard(card._id);
    io.to(`workspace_${String(board.workspaceId)}`).emit("card_reactions_updated", {
      boardId: String(board._id),
      cardId: String(card._id),
      reactions,
    });

    if (added) {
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

      if (notifyTargetId && notifyTargetId !== uid) {
        const targetUser = await User.findById(notifyTargetId)
          .select("notificationPreferences")
          .lean();
        if (targetUser && targetUser.notificationPreferences?.reactions !== false) {
          await createAndEmitNotification(
            notifyTargetId,
            card._id,
            "reaction",
            `${deriveDisplayName(socketUser)} reacted ${emoji} to '${card.title}'.`
          );
        }
      }

      void recalculateUserPointsAndBadges(uid, board.workspaceId).catch(() => {});
    }

    return respond({ ok: true, added, cardId: String(card._id), reactions });
  });
}
