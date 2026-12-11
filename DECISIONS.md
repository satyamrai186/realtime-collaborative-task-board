# Key Architectural & Technical Decisions

This document summarizes the five most important engineering decisions made while building the Real-Time Collaborative Task Board on the **MERN** stack (MongoDB, Express, React, Node.js) with Socket.IO, along with rejected alternatives and trade-offs.

---

## 1. Custom Node.js + Socket.IO WebSocket Protocol vs. Polling or Managed Sync Engines

- **Decision:** Implement a custom event-driven sync protocol using `Socket.IO` on Node.js + Express (`socket.io` server and `socket.io-client` frontend).
- **Options Rejected:**
  - **Managed Sync Engines (Liveblocks, Firebase Realtime Database, Supabase Realtime):** Disallowed by the assignment rule requiring custom sync logic and introduces third-party lock-in.
  - **HTTP Short/Long Polling:** High overhead during idle board sessions and noticeable lag (1–3s) during drag-and-drop updates.
- **Trade-offs:** Requires explicit implementation of connection state tracking, browser `offline`/`online` listeners, and user-targeted rooms (`user_${id}` for notifications), in exchange for full control over conflict payloads, RBAC checks, and database atomicity.

---

## 2. Optimistic Locking (`version` Field + Atomic `findOneAndUpdate`) vs. LWW or CRDTs

- **Decision:** Track a monotonically increasing integer `version` field on every `Card` document (`versionKey: false` to avoid Mongoose `__v` confusion) and enforce updates atomically in MongoDB via `Card.findOneAndUpdate({ _id: cardId, version: incomingVersion }, { $set: updates, $inc: { version: 1 } }, { new: true })`.
- **Options Rejected:**
  - **Last-Write-Wins (LWW):** Silently overwrites a collaborator's concurrent card move or title edit without alerting either user.
  - **CRDTs / Operational Transformation (OT):** Ideal for character-by-character collaborative text editors, but overly complex for discrete Kanban card transitions where explicit conflict notification is clearer.
- **Trade-offs:** Under simultaneous contention on the same card, the losing request receives `card_update_rejected` (`version_conflict`) with the authoritative `latestCard` and overwrites its local state. Pairing this with **fractional float positioning** eliminates false conflicts when users reorder separate cards in the same list.

---

## 3. Optimistic UI Updates with Server-Authoritative Versioning

- **Decision:** Apply card moves and edits in React state immediately (`onDragEnd`), hold `card.version` unchanged on the client until `board_sync` arrives, store a pre-edit rollback snapshot, and enforce monotonic updates (`incoming.version >= current.version`).
- **Options Rejected:**
  - **Pessimistic UI (Waiting for server ACK before moving):** Causes visible snap-back lag during drag-and-drop and breaks offline interactions.
  - **Client-Side Version Bumping:** Risks version drift if rapid edits reject or arrive out of order.
- **Trade-offs:** Requires client reconciliation (`rollbackSnapshotsRef` and `inFlightActionsRef`), but achieves instant UI responsiveness while keeping MongoDB as the single source of truth.

---

## 4. MongoDB + Mongoose (Atlas in Production, `mongodb-memory-server` Fallback Locally) vs. Raw Driver or SQL

- **Decision:** Model `User`, `Workspace`, `WorkspaceMember`, `Board`, `List`, `Card`, `Comment`, `ActivityLog`, and `Notification` in Mongoose with compound unique indexes (`{ workspaceId: 1, userId: 1 }`), connecting to MongoDB Atlas via `MONGODB_URI` in production and falling back to `mongodb-memory-server` locally when `MONGODB_URI` is unset.
- **Options Rejected:**
  - **Raw `mongodb` Driver Only:** Requires manual validation/casting for ObjectIds, enums, and references.
  - **Requiring Local MongoDB Server Installation for Reviewers:** Adds setup friction when grading locally; zero-config `mongodb-memory-server` fallback lets reviewers run `npm start` and `npm test` immediately while switching seamlessly to MongoDB Atlas in production.
- **Trade-offs:** Single-document atomic `findOneAndUpdate` guarantees conflict-free card updates without requiring multi-document replica-set transactions, making it work identically on standalone local instances and MongoDB Atlas clusters.

---

## 5. Coalesced `localStorage` Offline Queue vs. IndexedDB or Socket.IO Memory Buffer

- **Decision:** Persist offline `card_update` mutations in `localStorage` (`frontend/src/utils/offlineSync.ts`), coalescing repeated offline updates to the same `cardId` while preserving the original base `version`, and replay sequentially upon reconnection only after receiving a matching `board_sync` or `card_update_rejected` response.
- **Options Rejected:**
  - **Socket.IO's In-Memory `sendBuffer`:** Cleared on page refresh and bypasses explicit conflict handling.
  - **IndexedDB:** Unnecessary async boilerplate for small JSON card mutation queues.
- **Trade-offs:** Synchronous `localStorage` (~5 MB limit) is ideal for pending card edits/moves, though supporting offline binary attachments or offline card creation later would justify migrating to IndexedDB.
