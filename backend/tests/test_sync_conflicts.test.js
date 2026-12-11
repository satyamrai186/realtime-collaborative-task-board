import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Card } from "../src/models.js";
import {
  connectSocket,
  resetCollections,
  seedTestBoard,
  startTestServer,
  stopTestServer,
  waitForEvent,
} from "./testHelpers.js";

describe("Real-Time Sync Conflicts, Card Moves, Offline Replay & Undo", () => {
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

  it("resolves two simultaneous card edits via atomic version check", async () => {
    const seed = await seedTestBoard();
    const clientA = await connectSocket(ctx.baseUrl, seed.ownerToken);
    const clientB = await connectSocket(ctx.baseUrl, seed.memberToken);

    const syncA = waitForEvent(clientA, "board_sync");
    clientA.emit("card_update", {
      cardId: seed.cardId,
      title: "Edit by A",
      version: 1,
    });
    const syncPayloadA = await syncA;
    expect(syncPayloadA.card.title).toBe("Edit by A");
    expect(syncPayloadA.card.version).toBe(2);

    const rejectB = waitForEvent(clientB, "card_update_rejected");
    clientB.emit("card_update", {
      cardId: seed.cardId,
      title: "Edit by B",
      version: 1,
    });
    const rejectPayload = await rejectB;

    expect(rejectPayload.reason).toBe("version_conflict");
    expect(rejectPayload.expectedVersion).toBe(1);
    expect(rejectPayload.currentVersion).toBe(2);
    expect(rejectPayload.latestCard.title).toBe("Edit by A");
    expect(rejectPayload.latestCard.version).toBe(2);

    const dbCard = await Card.findById(seed.cardId);
    expect(dbCard.title).toBe("Edit by A");
    expect(dbCard.version).toBe(2);

    clientA.disconnect();
    clientB.disconnect();
  });

  it("resolves two simultaneous card moves across different lists", async () => {
    const seed = await seedTestBoard();
    const clientA = await connectSocket(ctx.baseUrl, seed.ownerToken);
    const clientB = await connectSocket(ctx.baseUrl, seed.memberToken);

    const results = await Promise.all([
      new Promise((resolve) => {
        clientA.once("board_sync", (d) => resolve({ type: "sync", d }));
        clientA.once("card_update_rejected", (d) => resolve({ type: "reject", d }));
        clientA.emit("card_update", {
          cardId: seed.cardId,
          listId: seed.list2Id,
          position: 512,
          version: 1,
        });
      }),
      new Promise((resolve) => {
        clientB.once("board_sync", (d) => {
          if (d.sourceSid === clientB.id) resolve({ type: "sync", d });
        });
        clientB.once("card_update_rejected", (d) => resolve({ type: "reject", d }));
        clientB.emit("card_update", {
          cardId: seed.cardId,
          listId: seed.list3Id,
          position: 2048,
          version: 1,
        });
      }),
    ]);

    const syncWins = results.filter((r) => r.type === "sync");
    const conflictLosses = results.filter((r) => r.type === "reject");
    expect(syncWins).toHaveLength(1);
    expect(conflictLosses).toHaveLength(1);
    expect(conflictLosses[0].d.reason).toBe("version_conflict");

    const dbCard = await Card.findById(seed.cardId);
    expect(dbCard.version).toBe(2);
    expect(String(dbCard.listId)).toBe(syncWins[0].d.card.listId);

    clientA.disconnect();
    clientB.disconnect();
  });

  it("handles offline edit replay cleanly and catches stale offline conflicts", async () => {
    const seed = await seedTestBoard();

    // Case 1: Member goes offline at v1; no one edits; reconnect replay succeeds
    let memberSocket = await connectSocket(ctx.baseUrl, seed.memberToken);
    memberSocket.disconnect();

    memberSocket = await connectSocket(ctx.baseUrl, seed.memberToken);
    const syncClean = waitForEvent(memberSocket, "board_sync");
    memberSocket.emit("card_update", {
      cardId: seed.cardId,
      listId: seed.list2Id,
      position: 1024,
      version: 1,
    });
    const cleanPayload = await syncClean;
    expect(cleanPayload.card.version).toBe(2);
    memberSocket.disconnect();

    // Case 2: Member goes offline holding v2; Owner advances card to v3; Member replays stale v2
    const ownerSocket = await connectSocket(ctx.baseUrl, seed.ownerToken);
    const ownerSync = waitForEvent(ownerSocket, "board_sync");
    ownerSocket.emit("card_update", {
      cardId: seed.cardId,
      title: "Owner Online Update",
      version: 2,
    });
    await ownerSync;
    ownerSocket.disconnect();

    const reconnectedMember = await connectSocket(ctx.baseUrl, seed.memberToken);
    const staleReject = waitForEvent(reconnectedMember, "card_update_rejected");
    reconnectedMember.emit("card_update", {
      cardId: seed.cardId,
      title: "Stale Offline Edit",
      version: 2,
    });
    const rejectPayload = await staleReject;
    expect(rejectPayload.reason).toBe("version_conflict");
    expect(rejectPayload.latestCard.title).toBe("Owner Online Update");
    expect(rejectPayload.latestCard.version).toBe(3);

    reconnectedMember.disconnect();
  });

  it("allows undo when unmodified and rejects undo after another user edits", async () => {
    const seed = await seedTestBoard();
    const ownerSocket = await connectSocket(ctx.baseUrl, seed.ownerToken);
    const memberSocket = await connectSocket(ctx.baseUrl, seed.memberToken);

    // 1. Owner moves card v1 -> v2, then immediately undoes -> v3
    const moveSync = waitForEvent(ownerSocket, "board_sync");
    ownerSocket.emit("card_update", {
      cardId: seed.cardId,
      listId: seed.list2Id,
      position: 512,
      version: 1,
    });
    await moveSync;

    const undoOk = waitForEvent(ownerSocket, "undo_succeeded");
    ownerSocket.emit("undo_last_action", { boardId: seed.boardId });
    const undoPayload = await undoOk;
    expect(undoPayload.card.version).toBe(3);
    expect(undoPayload.card.listId).toBe(seed.list1Id);

    // 2. Owner edits v3 -> v4, Member edits v4 -> v5; Owner undo MUST be rejected
    const ownerEdit = waitForEvent(
      ownerSocket,
      "board_sync",
      3000,
      (d) => d.card.version === 4
    );
    ownerSocket.emit("card_update", {
      cardId: seed.cardId,
      title: "Owner Edit",
      version: 3,
    });
    await ownerEdit;

    const memberEdit = waitForEvent(
      memberSocket,
      "board_sync",
      3000,
      (d) => d.card.version === 5
    );
    memberSocket.emit("card_update", {
      cardId: seed.cardId,
      title: "Member Subsequent Edit",
      version: 4,
    });
    await memberEdit;

    const undoReject = waitForEvent(ownerSocket, "undo_rejected");
    ownerSocket.emit("undo_last_action", { boardId: seed.boardId });
    const rejectPayload = await undoReject;

    expect(rejectPayload.message).toBe(
      "Cannot undo: item has been modified by someone else."
    );
    expect(rejectPayload.latestCard.version).toBe(5);

    ownerSocket.disconnect();
    memberSocket.disconnect();
  });
});
