import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Card, Notification } from "../src/models.js";
import {
  connectSocket,
  resetCollections,
  seedTestBoard,
  startTestServer,
  stopTestServer,
  waitForEvent,
} from "./testHelpers.js";

describe("Authentication, RBAC, Revocation & Notifications", () => {
  let ctx;

  beforeAll(async () => {
    ctx = await startTestServer();
  }, 60000);

  afterAll(async () => {
    await stopTestServer(ctx.httpServer, ctx.io);
  });

  beforeEach(async () => {
    await resetCollections();
  });

  it("rejects unauthenticated WebSocket connection", async () => {
    await expect(connectSocket(ctx.baseUrl, "invalid.jwt.token")).rejects.toThrow(
      /Unauthorized/
    );
  });

  it("blocks Viewer from modifying card via manual WebSocket emit", async () => {
    const seed = await seedTestBoard();
    const viewerSocket = await connectSocket(ctx.baseUrl, seed.viewerToken);

    const unauthPromise = waitForEvent(viewerSocket, "unauthorized_action");
    viewerSocket.emit("card_update", {
      cardId: seed.cardId,
      title: "Tampered by Viewer",
      listId: seed.list2Id,
      position: 1024,
      version: 1,
    });

    const unauthPayload = await unauthPromise;
    expect(unauthPayload.reason).toBe("insufficient_role");

    const dbCard = await Card.findById(seed.cardId);
    expect(dbCard.title).toBe("Initial Card");
    expect(String(dbCard.listId)).toBe(seed.list1Id);
    expect(dbCard.version).toBe(1);

    viewerSocket.disconnect();
  });

  it("enforces HTTP board and member permissions", async () => {
    const seed = await seedTestBoard();

    const outsiderResp = await request(ctx.app)
      .get(`/api/boards/${seed.boardId}`)
      .set("Authorization", `Bearer ${seed.outsiderToken}`);
    expect(outsiderResp.status).toBe(403);

    const viewerResp = await request(ctx.app)
      .get(`/api/boards/${seed.boardId}`)
      .set("Authorization", `Bearer ${seed.viewerToken}`);
    expect(viewerResp.status).toBe(200);
    expect(viewerResp.body.currentUserRole).toBe("Viewer");

    const viewerCreateResp = await request(ctx.app)
      .post(`/api/lists/${seed.list1Id}/cards`)
      .set("Authorization", `Bearer ${seed.viewerToken}`)
      .send({ title: "Blocked Card" });
    expect(viewerCreateResp.status).toBe(403);

    const viewerDeleteMemberResp = await request(ctx.app)
      .delete(`/api/workspaces/${seed.workspaceId}/members/${seed.memberId}`)
      .set("Authorization", `Bearer ${seed.viewerToken}`);
    expect(viewerDeleteMemberResp.status).toBe(403);
  });

  it("immediately disconnects live socket when member access is revoked", async () => {
    const seed = await seedTestBoard();
    const memberSocket = await connectSocket(ctx.baseUrl, seed.memberToken);
    expect(memberSocket.connected).toBe(true);

    const revokedPromise = waitForEvent(memberSocket, "workspace_access_revoked");
    const disconnectPromise = waitForEvent(memberSocket, "disconnect");

    const resp = await request(ctx.app)
      .delete(`/api/workspaces/${seed.workspaceId}/members/${seed.memberId}`)
      .set("Authorization", `Bearer ${seed.ownerToken}`);
    expect(resp.status).toBe(200);

    const [revokedPayload, reason] = await Promise.all([
      revokedPromise,
      disconnectPromise,
    ]);
    expect(revokedPayload.workspaceId).toBe(seed.workspaceId);
    expect(reason).toBe("io server disconnect");
    expect(memberSocket.connected).toBe(false);
  });

  it("creates and pushes notifications for assignment, <24h due date, and @mention", async () => {
    const seed = await seedTestBoard();
    const ownerSocket = await connectSocket(ctx.baseUrl, seed.ownerToken);
    const memberSocket = await connectSocket(ctx.baseUrl, seed.memberToken);

    const receivedTypes = [];
    memberSocket.on("new_notification", (notif) => {
      receivedTypes.push(notif.type);
    });

    const soonIso = new Date(Date.now() + 6 * 60 * 60 * 1000).toISOString();
    const syncDone = waitForEvent(ownerSocket, "board_sync");
    ownerSocket.emit("card_update", {
      cardId: seed.cardId,
      assigneeId: seed.memberId,
      dueDate: soonIso,
      version: 1,
    });
    await syncDone;

    await new Promise((r) => setTimeout(r, 100));
    expect(receivedTypes).toContain("assignment");
    expect(receivedTypes).toContain("due_soon");

    const mentionDone = waitForEvent(memberSocket, "new_notification");
    const commentResp = await request(ctx.app)
      .post(`/api/cards/${seed.cardId}/comments`)
      .set("Authorization", `Bearer ${seed.ownerToken}`)
      .send({ body: "Hey @member please review this ASAP" });
    expect(commentResp.status).toBe(201);

    const mentionNotif = await mentionDone;
    expect(mentionNotif.type).toBe("mention");

    const count = await Notification.countDocuments({ userId: seed.memberId });
    expect(count).toBe(3);

    ownerSocket.disconnect();
    memberSocket.disconnect();
  });
});
