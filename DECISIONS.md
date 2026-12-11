# Key Architectural & Technical Decisions

This document summarizes the five most important engineering decisions made while building the Real-Time Collaborative Task Board, along with rejected alternatives and trade-offs.

---

## 1. Custom Flask-SocketIO WebSocket Protocol vs. Polling or Managed Sync Engines

- **Decision:** Implement a custom event-driven sync protocol using `Flask-SocketIO` (backed by `simple-websocket`) and `socket.io-client` over WebSockets.
- **Options Rejected:**
  - **Managed Sync Engines (Liveblocks, Firebase Realtime Database, Supabase Realtime):** Explicitly prohibited by assignment requirements and introduces third-party lock-in.
  - **HTTP Short/Long Polling:** High request overhead during idle periods and noticeable lag (1–3 seconds) when dragging cards across boards.
- **Trade-offs:** Requires explicit implementation of reconnection handling, browser `offline`/`online` listeners, and user-targeted rooms (`user_{id}` for notifications), in exchange for full control over conflict payloads, RBAC validation, and ACID transactions.

---

## 2. Optimistic Locking (`version` Column + Atomic SQL `WHERE`) vs. LWW or CRDTs

- **Decision:** Track a monotonically increasing integer `version` column on `Card` and execute updates atomically in SQL (`UPDATE cards SET ..., version = version + 1 WHERE id = :id AND version = :expected_version`), rejecting mismatches with the authoritative `latestCard`.
- **Options Rejected:**
  - **Last-Write-Wins (LWW):** Silently overwrites a collaborator's concurrent card move or title edit without alerting the user.
  - **CRDTs / Operational Transformation (OT):** Great for character-by-character collaborative text editors, but unnecessarily complex for discrete Kanban card state transitions where explicit conflict notification is clearer.
- **Trade-offs:** Under simultaneous contention on the same card, the losing client's stale edit is rejected and overwritten with the winning DB state. Pairing this with **fractional float positioning** avoids false conflicts when users reorder separate cards in the same column.

---

## 3. Optimistic UI Updates with Server-Authoritative Versioning

- **Decision:** Apply card moves and edits in React state immediately (`onDragEnd`), hold `card.version` unchanged on the client until `board_sync` arrives, keep a pre-edit rollback snapshot, and enforce monotonic updates (`incoming.version >= current.version`).
- **Options Rejected:**
  - **Pessimistic UI (Waiting for server ACK before moving):** Causes visible snap-back lag during drag-and-drop and prevents offline work.
  - **Client-Side Version Bumping:** Risks version drift if rapid edits fail or arrive out of order.
- **Trade-offs:** Adds extra client reconciliation code (`rollbackSnapshotsRef` and `inFlightActionsRef`), but achieves instant UI responsiveness while guaranteeing the database remains the single source of truth.

---

## 4. SQLAlchemy 2.0 (SQLite WAL Locally → PostgreSQL in Production) vs. Raw SQL or NoSQL

- **Decision:** Model `User`, `Workspace`, `WorkspaceMember`, `Board`, `List`, `Card`, `Comment`, `ActivityLog`, and `Notification` with SQLAlchemy 2.0 `Mapped` types, named SQL enums, and SQLite configured with `PRAGMA journal_mode=WAL` locally, switching to PostgreSQL via `DATABASE_URL` in production.
- **Options Rejected:**
  - **NoSQL (MongoDB / TinyDB):** Less natural for enforcing strict relational ownership (`Card -> List -> Board -> Workspace -> WorkspaceMember`) and multi-table ACID commits (`Card` update + `ActivityLog` insert).
  - **Raw `sqlite3` SQL:** Couples queries to SQLite dialect syntax and slows PostgreSQL migration.
- **Trade-offs:** Requires SQLite concurrency pragmas (`WAL`, `busy_timeout=15000`) to handle 50-client concurrent load bursts without `SQLITE_BUSY` errors, while keeping production migration to PostgreSQL seamless.

---

## 5. Coalesced `localStorage` Offline Queue vs. IndexedDB or Socket.IO Memory Buffer

- **Decision:** Persist offline `card_update` mutations in `localStorage` (`frontend/src/utils/offlineSync.ts`), coalescing repeated offline updates to the same `cardId` while retaining the original base `version`, and replay sequentially upon reconnection only after receiving a matching `board_sync` or `card_update_rejected` response.
- **Options Rejected:**
  - **Socket.IO's In-Memory `sendBuffer`:** Cleared on page reload and bypasses explicit conflict handling.
  - **IndexedDB:** Adds async boilerplate without meaningful benefit for small JSON card mutation queues.
- **Trade-offs:** Synchronous `localStorage` (~5 MB limit) is ideal for pending card edits/moves, though supporting offline binary attachments or offline card creation in the future would justify moving to IndexedDB.
