import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { connectDB, disconnectDB } from "../src/db.js";
import {
  ActivityLog,
  ChatMessage,
  Notification,
  TaskCompletion,
  TaskReaction,
  UserPoints,
} from "../src/models.js";
import {
  connectSocket,
  resetCollections,
  seedTestBoard,
  stopTestServer,
  waitForEvent,
} from "./testHelpers.js";

describe("Team Collaboration Suite: Chat, WebRTC Meetings, Activity Feed, Leaderboard & Reactions", () => {
  let ctx;

  beforeAll(async () => {
    await connectDB();
    const { app, httpServer, io } = createApp({
      chatRateLimitMax: 5,
      chatRateLimitWindowMs: 60_000,
      reactionRateLimitMax: 5,
      reactionRateLimitWindowMs: 60_000,
    });
    await new Promise((resolve) => httpServer.listen(0, "127.0.0.1", resolve));
    const addr = httpServer.address();
    ctx = { app, httpServer, io, baseUrl: `http://127.0.0.1:${addr.port}` };
  }, 60000);

  afterAll(async () => {
    await stopTestServer(ctx.httpServer, ctx.io);
  });

  beforeEach(async () => {
    await resetCollections();
  });

  // -------------------------------------------------------------------------
  // FEATURE 1: LIVE TEAM CHAT
  // -------------------------------------------------------------------------
  it("supports group + 1:1 private chat, real-time messaging, persistence, dedup, edit/delete, search & unread counts", async () => {
    const seed = await seedTestBoard();
    const ownerSocket = await connectSocket(ctx.baseUrl, seed.ownerToken);
    const memberSocket = await connectSocket(ctx.baseUrl, seed.memberToken);

    // Bootstrap loads # general group chat and online members
    const bootRes = await request(ctx.app)
      .get(`/api/workspaces/${seed.workspaceId}/chat/bootstrap`)
      .set("Authorization", `Bearer ${seed.ownerToken}`);
    expect(bootRes.status).toBe(200);
    expect(bootRes.body.conversations.length).toBeGreaterThanOrEqual(1);
    const groupConv = bootRes.body.conversations.find((c) => c.type === "group");
    expect(groupConv).toBeDefined();
    expect(bootRes.body.onlineUserIds).toContain(seed.ownerId);
    expect(bootRes.body.onlineUserIds).toContain(seed.memberId);

    // Simultaneous real-time messaging + typing indicator
    const typingPromise = waitForEvent(memberSocket, "chat_typing");
    ownerSocket.emit("chat_typing_start", { conversationId: groupConv.id });
    const typingEvent = await typingPromise;
    expect(typingEvent.isTyping).toBe(true);
    expect(typingEvent.userId).toBe(seed.ownerId);

    const msgArrival = waitForEvent(
      memberSocket,
      "chat_message_new",
      3000,
      (d) => d.message.body === "Hello team 🚀"
    );

    const clientMsgId = "msg-dedup-1";
    const sendAck = await new Promise((resolve) => {
      ownerSocket.emit(
        "chat_send_message",
        { conversationId: groupConv.id, body: "Hello team 🚀", clientMessageId: clientMsgId },
        resolve
      );
    });
    expect(sendAck.ok).toBe(true);

    const arrivalPayload = await msgArrival;
    expect(arrivalPayload.message.senderId).toBe(seed.ownerId);

    // Duplicate retry on reconnect must not duplicate in DB
    const retryAck = await new Promise((resolve) => {
      ownerSocket.emit(
        "chat_send_message",
        { conversationId: groupConv.id, body: "Hello team 🚀", clientMessageId: clientMsgId },
        resolve
      );
    });
    expect(retryAck.ok).toBe(true);
    expect(retryAck.duplicate).toBe(true);
    expect(await ChatMessage.countDocuments({ conversationId: groupConv.id })).toBe(1);

    // Member unread count before reading, then cleared after mark read
    const memberBoot = await request(ctx.app)
      .get(`/api/workspaces/${seed.workspaceId}/chat/bootstrap`)
      .set("Authorization", `Bearer ${seed.memberToken}`);
    const memberGroup = memberBoot.body.conversations.find((c) => c.id === groupConv.id);
    expect(memberGroup.unreadCount).toBe(1);

    await request(ctx.app)
      .post(`/api/chat/conversations/${groupConv.id}/read`)
      .set("Authorization", `Bearer ${seed.memberToken}`);

    // Create private 1:1 DM between owner & member
    const dmRes = await request(ctx.app)
      .post(`/api/workspaces/${seed.workspaceId}/chat/direct`)
      .set("Authorization", `Bearer ${seed.ownerToken}`)
      .send({ targetUserId: seed.memberId });
    expect(dmRes.status).toBe(201);
    const dmConv = dmRes.body.conversation;

    const dmSend = await request(ctx.app)
      .post(`/api/chat/conversations/${dmConv.id}/messages`)
      .set("Authorization", `Bearer ${seed.ownerToken}`)
      .send({ body: "Private standup note" });
    expect(dmSend.status).toBe(201);
    const dmMsgId = dmSend.body.message.id;

    // Unauthorized access checks: outsider & non-participant Viewer cannot read/post private DM
    const outsiderRead = await request(ctx.app)
      .get(`/api/chat/conversations/${dmConv.id}/messages`)
      .set("Authorization", `Bearer ${seed.outsiderToken}`);
    expect(outsiderRead.status).toBe(403);

    const viewerSnoopDM = await request(ctx.app)
      .get(`/api/chat/conversations/${dmConv.id}/messages`)
      .set("Authorization", `Bearer ${seed.viewerToken}`);
    expect(viewerSnoopDM.status).toBe(403);

    // Edit & Delete own message; block editing others' messages
    const memberEditOther = await request(ctx.app)
      .patch(`/api/chat/messages/${dmMsgId}`)
      .set("Authorization", `Bearer ${seed.memberToken}`)
      .send({ body: "Hacked" });
    expect(memberEditOther.status).toBe(403);

    const ownerEdit = await request(ctx.app)
      .patch(`/api/chat/messages/${dmMsgId}`)
      .set("Authorization", `Bearer ${seed.ownerToken}`)
      .send({ body: "Updated private note" });
    expect(ownerEdit.status).toBe(200);
    expect(ownerEdit.body.message.isEdited).toBe(true);

    // Persistence & Search after reload
    const searchRes = await request(ctx.app)
      .get(`/api/chat/conversations/${dmConv.id}/messages?q=Updated`)
      .set("Authorization", `Bearer ${seed.memberToken}`);
    expect(searchRes.status).toBe(200);
    expect(searchRes.body.messages).toHaveLength(1);

    const ownerDel = await request(ctx.app)
      .delete(`/api/chat/messages/${dmMsgId}`)
      .set("Authorization", `Bearer ${seed.ownerToken}`);
    expect(ownerDel.status).toBe(200);
    expect(ownerDel.body.message.isDeleted).toBe(true);

    ownerSocket.disconnect();
    memberSocket.disconnect();
  });

  it("enforces file upload security validation and chat rate limits", async () => {
    const seed = await seedTestBoard();

    // Unsafe MIME blocked
    const unsafeUpload = await request(ctx.app)
      .post(`/api/workspaces/${seed.workspaceId}/files`)
      .set("Authorization", `Bearer ${seed.ownerToken}`)
      .send({
        fileName: "xss.html",
        mimeType: "text/html",
        contentBase64: Buffer.from("<script>alert(1)</script>").toString("base64"),
      });
    expect(unsafeUpload.status).toBe(400);

    // Safe PNG upload succeeds and blocks outsider download
    const safeUpload = await request(ctx.app)
      .post(`/api/workspaces/${seed.workspaceId}/files`)
      .set("Authorization", `Bearer ${seed.ownerToken}`)
      .send({
        fileName: "spec.txt",
        mimeType: "text/plain",
        contentBase64: Buffer.from("Project specs v1").toString("base64"),
      });
    expect(safeUpload.status).toBe(201);

    const outsiderDownload = await request(ctx.app)
      .get(`/api/files/${safeUpload.body.fileId}`)
      .set("Authorization", `Bearer ${seed.outsiderToken}`);
    expect(outsiderDownload.status).toBe(403);

    const memberDownload = await request(ctx.app)
      .get(`/api/files/${safeUpload.body.fileId}`)
      .set("Authorization", `Bearer ${seed.memberToken}`);
    expect(memberDownload.status).toBe(200);

    // Chat rate limit (max 5 configured in beforeAll)
    const bootRes = await request(ctx.app)
      .get(`/api/workspaces/${seed.workspaceId}/chat/bootstrap`)
      .set("Authorization", `Bearer ${seed.ownerToken}`);
    const convId = bootRes.body.conversations[0].id;

    for (let i = 0; i < 5; i += 1) {
      const okRes = await request(ctx.app)
        .post(`/api/chat/conversations/${convId}/messages`)
        .set("Authorization", `Bearer ${seed.ownerToken}`)
        .send({ body: `Message ${i}` });
      expect(okRes.status).toBe(201);
    }
    const throttledRes = await request(ctx.app)
      .post(`/api/chat/conversations/${convId}/messages`)
      .set("Authorization", `Bearer ${seed.ownerToken}`)
      .send({ body: "Message 6 throttled" });
    expect(throttledRes.status).toBe(429);
  });

  // -------------------------------------------------------------------------
  // FEATURE 2: VOICE & VIDEO MEETINGS (WebRTC SIGNALING & LINK SECURITY)
  // -------------------------------------------------------------------------
  it("protects meeting invite links and relays WebRTC signaling + participant disconnect cleanly", async () => {
    const seed = await seedTestBoard();

    const createRes = await request(ctx.app)
      .post(`/api/workspaces/${seed.workspaceId}/meetings`)
      .set("Authorization", `Bearer ${seed.ownerToken}`)
      .send({ title: "Daily Standup", boardId: seed.boardId });
    expect(createRes.status).toBe(201);
    const { meeting, iceServers } = createRes.body;
    expect(meeting.inviteCode).toBeTruthy();
    expect(iceServers.length).toBeGreaterThanOrEqual(1);

    // Outsider with secret invite link is strictly blocked
    const outsiderJoin = await request(ctx.app)
      .post(`/api/meetings/join/${meeting.inviteCode}`)
      .set("Authorization", `Bearer ${seed.outsiderToken}`);
    expect(outsiderJoin.status).toBe(403);

    // Authorized Member joins via invite code
    const memberJoin = await request(ctx.app)
      .post(`/api/meetings/join/${meeting.inviteCode}`)
      .set("Authorization", `Bearer ${seed.memberToken}`);
    expect(memberJoin.status).toBe(200);

    const ownerSocket = await connectSocket(ctx.baseUrl, seed.ownerToken);
    const memberSocket = await connectSocket(ctx.baseUrl, seed.memberToken);

    const ownerJoinAck = await new Promise((resolve) => {
      ownerSocket.emit(
        "meeting_join",
        { meetingId: meeting.id, isAudioOn: true, isVideoOn: true },
        resolve
      );
    });
    expect(ownerJoinAck.ok).toBe(true);

    const participantJoinedEvt = waitForEvent(ownerSocket, "meeting_participant_joined");
    const memberJoinAck = await new Promise((resolve) => {
      memberSocket.emit(
        "meeting_join",
        { meetingId: meeting.id, isAudioOn: true, isVideoOn: false },
        resolve
      );
    });
    expect(memberJoinAck.ok).toBe(true);
    const joinedData = await participantJoinedEvt;
    expect(joinedData.participantCount).toBe(2);

    // Verify WebRTC offer & media toggle signaling
    const offerPromise = waitForEvent(memberSocket, "meeting_signal_offer");
    ownerSocket.emit("meeting_signal_offer", {
      meetingId: meeting.id,
      targetUserId: seed.memberId,
      offer: { type: "offer", sdp: "v=0 fake-sdp-for-signaling-test" },
    });
    const offerPayload = await offerPromise;
    expect(offerPayload.fromUserId).toBe(seed.ownerId);
    expect(offerPayload.offer.type).toBe("offer");

    const mediaStatePromise = waitForEvent(ownerSocket, "meeting_media_state_updated");
    memberSocket.emit("meeting_media_state", {
      meetingId: meeting.id,
      isAudioOn: false,
      isScreenSharing: true,
    });
    const mediaState = await mediaStatePromise;
    expect(mediaState.isAudioOn).toBe(false);
    expect(mediaState.isScreenSharing).toBe(true);

    // Live meeting emoji reaction broadcasts to joined participants
    const meetingRxPromise = waitForEvent(ownerSocket, "meeting_reaction_received");
    memberSocket.emit("meeting_reaction", { meetingId: meeting.id, emoji: "🎉" });
    const meetingRx = await meetingRxPromise;
    expect(meetingRx.emoji).toBe("🎉");
    expect(meetingRx.userId).toBe(seed.memberId);

    // Disconnect cleanup notifies remaining peer
    const leftPromise = waitForEvent(ownerSocket, "meeting_participant_left");
    memberSocket.disconnect();
    const leftData = await leftPromise;
    expect(leftData.userId).toBe(seed.memberId);
    expect(leftData.participantCount).toBe(1);

    // Same user joining from a second browser tab counts as 2 participants and signals via socketId
    const ownerTab2Socket = await connectSocket(ctx.baseUrl, seed.ownerToken);
    const tab2Joined = waitForEvent(ownerSocket, "meeting_participant_joined");
    const tab2Ack = await new Promise((resolve) => {
      ownerTab2Socket.emit(
        "meeting_join",
        { meetingId: meeting.id, isAudioOn: true, isVideoOn: true },
        resolve
      );
    });
    expect(tab2Ack.ok).toBe(true);
    expect(tab2Ack.selfSocketId).toBe(ownerTab2Socket.id);
    const tab2Evt = await tab2Joined;
    expect(tab2Evt.participantCount).toBe(2);

    const tab1OfferPromise = waitForEvent(ownerSocket, "meeting_signal_offer");
    ownerTab2Socket.emit("meeting_signal_offer", {
      meetingId: meeting.id,
      targetSocketId: ownerSocket.id,
      targetUserId: seed.ownerId,
      offer: { type: "offer", sdp: "v=0 multi-tab-offer" },
    });
    const tab1Offer = await tab1OfferPromise;
    expect(tab1Offer.fromSocketId).toBe(ownerTab2Socket.id);

    ownerTab2Socket.disconnect();
    ownerSocket.disconnect();
  });

  // -------------------------------------------------------------------------
  // FEATURE 3 & 4: ACTIVITY FEED + SERVER LEADERBOARD + REOPEN RECALCULATION
  // -------------------------------------------------------------------------
  it("records all trusted activity feed events with filters/pagination and computes anti-cheat leaderboard scores & badges", async () => {
    const seed = await seedTestBoard();
    const ownerSocket = await connectSocket(ctx.baseUrl, seed.ownerToken);

    // 1. Complete assigned card before deadline -> +15 base + 10 deadline bonus = 25 pts
    const futureDue = new Date(Date.now() + 48 * 60 * 60 * 1000).toISOString();
    let syncDone = waitForEvent(ownerSocket, "board_sync", 3000, (d) => d.card.version === 2);
    ownerSocket.emit("card_update", {
      cardId: seed.cardId,
      assigneeId: seed.memberId,
      priority: "High",
      dueDate: futureDue,
      version: 1,
    });
    await syncDone;

    // Move to Done list -> auto completes
    syncDone = waitForEvent(ownerSocket, "board_sync", 3000, (d) => d.card.version === 3);
    ownerSocket.emit("card_update", {
      cardId: seed.cardId,
      listId: seed.list3Id, // "Done"
      position: 1024,
      version: 2,
    });
    const completedSync = await syncDone;
    expect(completedSync.card.isCompleted).toBe(true);

    // Repeated meaningless edit on already-completed card must NOT award extra points
    syncDone = waitForEvent(ownerSocket, "board_sync", 3000, (d) => d.card.version === 4);
    ownerSocket.emit("card_update", {
      cardId: seed.cardId,
      description: "Tweaking wording while done",
      version: 3,
    });
    await syncDone;

    let lbRes = await request(ctx.app)
      .get(`/api/workspaces/${seed.workspaceId}/leaderboard`)
      .set("Authorization", `Bearer ${seed.ownerToken}`);
    expect(lbRes.status).toBe(200);
    let memberEntry = lbRes.body.rankings.find((r) => r.userId === seed.memberId);
    expect(memberEntry.totalCompleted).toBe(1);
    expect(memberEntry.weeklyCompleted).toBe(1);
    expect(memberEntry.monthlyCompleted).toBe(1);
    expect(memberEntry.score).toBe(25);
    expect(memberEntry.achievements.map((a) => a.code)).toContain("first_task");
    expect(await TaskCompletion.countDocuments({ cardId: seed.cardId })).toBe(1);

    // Reopen task (move back to In Progress) -> points & badge recalculated down cleanly
    syncDone = waitForEvent(ownerSocket, "board_sync", 3000, (d) => d.card.version === 5);
    ownerSocket.emit("card_update", {
      cardId: seed.cardId,
      listId: seed.list2Id, // "In Progress"
      position: 1024,
      version: 4,
    });
    const reopenedSync = await syncDone;
    expect(reopenedSync.card.isCompleted).toBe(false);

    lbRes = await request(ctx.app)
      .get(`/api/workspaces/${seed.workspaceId}/leaderboard`)
      .set("Authorization", `Bearer ${seed.ownerToken}`);
    memberEntry = lbRes.body.rankings.find((r) => r.userId === seed.memberId);
    expect(memberEntry.totalCompleted).toBe(0);
    expect(memberEntry.score).toBe(0);
    expect(memberEntry.achievements).toHaveLength(0);

    // Upload attachment + comment + add card to ensure all activity logs persist & filter cleanly
    const attRes = await request(ctx.app)
      .post(`/api/cards/${seed.cardId}/attachments`)
      .set("Authorization", `Bearer ${seed.ownerToken}`)
      .send({
        fileName: "notes.txt",
        mimeType: "text/plain",
        contentBase64: Buffer.from("Attachment body").toString("base64"),
      });
    expect(attRes.status).toBe(201);

    await request(ctx.app)
      .post(`/api/cards/${seed.cardId}/comments`)
      .set("Authorization", `Bearer ${seed.ownerToken}`)
      .send({ body: "Reviewed attachment" });

    // Activity feed filtering & pagination check
    const feedPage1 = await request(ctx.app)
      .get(`/api/workspaces/${seed.workspaceId}/activity?limit=2&page=1`)
      .set("Authorization", `Bearer ${seed.ownerToken}`);
    expect(feedPage1.status).toBe(200);
    expect(feedPage1.body.activities).toHaveLength(2);
    expect(feedPage1.body.hasMore).toBe(true);

    const priorityFiltered = await request(ctx.app)
      .get(`/api/workspaces/${seed.workspaceId}/activity?actionType=changed_priority`)
      .set("Authorization", `Bearer ${seed.ownerToken}`);
    expect(priorityFiltered.status).toBe(200);
    expect(priorityFiltered.body.activities.length).toBeGreaterThanOrEqual(1);

    const attachmentFiltered = await request(ctx.app)
      .get(`/api/workspaces/${seed.workspaceId}/activity?q=notes.txt`)
      .set("Authorization", `Bearer ${seed.ownerToken}`);
    expect(attachmentFiltered.status).toBe(200);
    expect(attachmentFiltered.body.activities[0].actionType).toBe("uploaded_attachment");

    ownerSocket.disconnect();
  });

  // -------------------------------------------------------------------------
  // FEATURE 5: TASK REACTIONS + DUPLICATE PREVENTION + PREFERENCE NOTIFS
  // -------------------------------------------------------------------------
  it("prevents duplicate reactions, syncs reactions in real time, and respects notification preferences", async () => {
    const seed = await seedTestBoard();
    const ownerSocket = await connectSocket(ctx.baseUrl, seed.ownerToken);
    const memberSocket = await connectSocket(ctx.baseUrl, seed.memberToken);

    // Assign card to member first so reaction targets member
    const assignSync = waitForEvent(ownerSocket, "board_sync");
    ownerSocket.emit("card_update", {
      cardId: seed.cardId,
      assigneeId: seed.memberId,
      version: 1,
    });
    await assignSync;

    // Owner adds 🚀 reaction -> real-time card_reactions_updated + member receives notification
    const rxEventPromise = waitForEvent(memberSocket, "card_reactions_updated");
    const notifPromise = waitForEvent(
      memberSocket,
      "new_notification",
      3000,
      (n) => n.type === "reaction"
    );

    const rxRes1 = await request(ctx.app)
      .post(`/api/cards/${seed.cardId}/reactions`)
      .set("Authorization", `Bearer ${seed.ownerToken}`)
      .send({ emoji: "🚀" });
    expect(rxRes1.status).toBe(201);

    const rxEvent = await rxEventPromise;
    expect(rxEvent.reactions[0].emoji).toBe("🚀");
    expect(rxEvent.reactions[0].count).toBe(1);

    const notif = await notifPromise;
    expect(notif.type).toBe("reaction");

    // Duplicate reaction by same user + same emoji is rejected by DB constraint
    const dupRes = await request(ctx.app)
      .post(`/api/cards/${seed.cardId}/reactions`)
      .set("Authorization", `Bearer ${seed.ownerToken}`)
      .send({ emoji: "🚀" });
    expect(dupRes.status).toBe(409);
    expect(dupRes.body.code).toBe("DUPLICATE_REACTION");
    expect(await TaskReaction.countDocuments({ cardId: seed.cardId })).toBe(1);

    // Outsider cannot react
    const outsiderRx = await request(ctx.app)
      .post(`/api/cards/${seed.cardId}/reactions`)
      .set("Authorization", `Bearer ${seed.outsiderToken}`)
      .send({ emoji: "👍" });
    expect(outsiderRx.status).toBe(403);

    // Disable member reaction notifications -> next reaction should NOT create a reaction notification
    const prefRes = await request(ctx.app)
      .patch("/api/auth/notification-preferences")
      .set("Authorization", `Bearer ${seed.memberToken}`)
      .send({ reactions: false });
    expect(prefRes.status).toBe(200);
    expect(prefRes.body.preferences.reactions).toBe(false);

    const beforeCount = await Notification.countDocuments({
      userId: seed.memberId,
      type: "reaction",
    });

    const rxRes2 = await request(ctx.app)
      .post(`/api/cards/${seed.cardId}/reactions`)
      .set("Authorization", `Bearer ${seed.ownerToken}`)
      .send({ emoji: "🎉" });
    expect(rxRes2.status).toBe(201);

    await new Promise((r) => setTimeout(r, 80));
    const afterCount = await Notification.countDocuments({
      userId: seed.memberId,
      type: "reaction",
    });
    expect(afterCount).toBe(beforeCount);

    // Remove reaction updates count cleanly
    const delRx = await request(ctx.app)
      .delete(`/api/cards/${seed.cardId}/reactions`)
      .set("Authorization", `Bearer ${seed.ownerToken}`)
      .send({ emoji: "🚀" });
    expect(delRx.status).toBe(200);
    expect(delRx.body.reactions.find((r) => r.emoji === "🚀")).toBeUndefined();

    ownerSocket.disconnect();
    memberSocket.disconnect();
  });

  it("tracks all 10 workspace activity types, unlocks collaboration badges, and supports weekly/monthly rankings", async () => {
    const seed = await seedTestBoard();
    const ownerSocket = await connectSocket(ctx.baseUrl, seed.ownerToken);

    // 1. member_joined + member_left via outsider invite & removal
    const inviteRes = await request(ctx.app)
      .post(`/api/workspaces/${seed.workspaceId}/members`)
      .set("Authorization", `Bearer ${seed.ownerToken}`)
      .send({ email: "outsider@test.com", role: "Member" });
    expect(inviteRes.status).toBe(201);

    const removeRes = await request(ctx.app)
      .delete(`/api/workspaces/${seed.workspaceId}/members/${seed.outsiderId}`)
      .set("Authorization", `Bearer ${seed.ownerToken}`);
    expect(removeRes.status).toBe(200);

    // 2. created_card (x2) + moved_card + completed_card + uploaded_attachment + commented_card + edited_card + deleted_card
    const c1 = await request(ctx.app)
      .post(`/api/lists/${seed.list1Id}/cards`)
      .set("Authorization", `Bearer ${seed.ownerToken}`)
      .send({ title: "Collab Task 1" });
    expect(c1.status).toBe(201);
    const c1Id = c1.body.card.id;

    const c2 = await request(ctx.app)
      .post(`/api/lists/${seed.list1Id}/cards`)
      .set("Authorization", `Bearer ${seed.ownerToken}`)
      .send({ title: "Collab Task 2" });
    const c2Id = c2.body.card.id;

    // Assign & complete both cards as owner, plus post 3 comments to earn Team Player
    for (const cid of [c1Id, c2Id]) {
      const sync1 = waitForEvent(ownerSocket, "board_sync", 3000, (d) => d.card.id === cid && d.card.version === 2);
      ownerSocket.emit("card_update", { cardId: cid, assigneeId: seed.ownerId, priority: "Medium", version: 1 });
      await sync1;

      const sync2 = waitForEvent(ownerSocket, "board_sync", 3000, (d) => d.card.id === cid && d.card.version === 3);
      ownerSocket.emit("card_update", { cardId: cid, listId: seed.list3Id, position: 2048, version: 2 });
      await sync2;
    }

    const syncTitle = waitForEvent(ownerSocket, "board_sync", 3000, (d) => d.card.id === seed.cardId);
    ownerSocket.emit("card_update", { cardId: seed.cardId, title: "Edited Title", version: 1 });
    await syncTitle;

    await request(ctx.app)
      .post(`/api/cards/${c1Id}/comments`)
      .set("Authorization", `Bearer ${seed.ownerToken}`)
      .send({ body: "Comment 1" });
    await request(ctx.app)
      .post(`/api/cards/${c1Id}/comments`)
      .set("Authorization", `Bearer ${seed.ownerToken}`)
      .send({ body: "Comment 2" });
    await request(ctx.app)
      .post(`/api/cards/${c1Id}/reactions`)
      .set("Authorization", `Bearer ${seed.ownerToken}`)
      .send({ emoji: "👍" });

    // Upload attachment on initial card, then delete c2
    await request(ctx.app)
      .post(`/api/cards/${seed.cardId}/attachments`)
      .set("Authorization", `Bearer ${seed.ownerToken}`)
      .send({
        fileName: "diagram.png",
        mimeType: "image/png",
        contentBase64: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01]).toString("base64"),
      });

    await request(ctx.app)
      .delete(`/api/cards/${c2Id}`)
      .set("Authorization", `Bearer ${seed.ownerToken}`);

    const types = new Set(
      (await ActivityLog.find({ workspaceId: seed.workspaceId }).lean()).map((a) => a.actionType)
    );
    for (const requiredType of [
      "created_card",
      "edited_card",
      "completed_card",
      "deleted_card",
      "assigned_card",
      "changed_priority",
      "commented_card",
      "moved_card",
      "uploaded_attachment",
      "member_joined",
      "member_left",
    ]) {
      expect(types.has(requiredType)).toBe(true);
    }

    // Deleted c2 deactivated its completion -> remaining c1 (15 pts)
    const weeklyLb = await request(ctx.app)
      .get(`/api/workspaces/${seed.workspaceId}/leaderboard?period=weekly`)
      .set("Authorization", `Bearer ${seed.ownerToken}`);
    expect(weeklyLb.status).toBe(200);
    const ownerRank = weeklyLb.body.rankings.find((r) => r.userId === seed.ownerId);
    expect(ownerRank.weeklyCompleted).toBe(1);
    expect(ownerRank.weeklyScore).toBe(15);

    ownerSocket.disconnect();
  });

  it("handles socket reconnection cleanly for chat/reactions and enforces reaction rate limits", async () => {
    const seed = await seedTestBoard();
    let memberSocket = await connectSocket(ctx.baseUrl, seed.memberToken);
    const ownerSocket = await connectSocket(ctx.baseUrl, seed.ownerToken);

    const boot = await request(ctx.app)
      .get(`/api/workspaces/${seed.workspaceId}/chat/bootstrap`)
      .set("Authorization", `Bearer ${seed.ownerToken}`);
    const convId = boot.body.conversations[0].id;

    // Member disconnects and reconnects
    memberSocket.disconnect();
    await new Promise((r) => setTimeout(r, 50));
    memberSocket = await connectSocket(ctx.baseUrl, seed.memberToken);

    const liveChatPromise = waitForEvent(memberSocket, "chat_message_new");
    await request(ctx.app)
      .post(`/api/chat/conversations/${convId}/messages`)
      .set("Authorization", `Bearer ${seed.ownerToken}`)
      .send({ body: "Back online check!" });
    const liveChat = await liveChatPromise;
    expect(liveChat.message.body).toBe("Back online check!");

    const liveRxPromise = waitForEvent(memberSocket, "card_reactions_updated");
    await request(ctx.app)
      .post(`/api/cards/${seed.cardId}/reactions`)
      .set("Authorization", `Bearer ${seed.ownerToken}`)
      .send({ emoji: "🔥" });
    const liveRx = await liveRxPromise;
    expect(liveRx.reactions[0].emoji).toBe("🔥");

    // Exhaust remaining 4 reaction slots (limit 5 in test app), 6th hits 429
    for (const emoji of ["👍", "❤️", "😂", "👏"]) {
      const ok = await request(ctx.app)
        .post(`/api/cards/${seed.cardId}/reactions`)
        .set("Authorization", `Bearer ${seed.ownerToken}`)
        .send({ emoji });
      expect(ok.status).toBe(201);
    }
    const throttled = await request(ctx.app)
      .post(`/api/cards/${seed.cardId}/reactions`)
      .set("Authorization", `Bearer ${seed.ownerToken}`)
      .send({ emoji: "🚀" });
    expect(throttled.status).toBe(429);

    memberSocket.disconnect();
    ownerSocket.disconnect();
  });
});
