# AI Usage & Engineering Ownership Log

This document describes how AI coding assistance was used while building the MERN Real-Time Collaborative Task Board, specific defects caught in initial patterns, and the engineering fixes refined directly.

---

## AI Tools Used

- **Antigravity / Cursor / ChatGPT** *(confirm exact tools used in your workflow)*: Assisted with Vite + React + TypeScript scaffolding, Tailwind CSS board styling, Mongoose schema structure, and Vitest test boilerplate.

---

## Specific Issues Found in Initial / Naive Patterns & How They Were Fixed

### 1. Non-Atomic Read-Then-Write Version Check & Broken Undo Versioning
- **Issue Found:** Naive Mongoose conflict handling performs `const card = await Card.findById(id); if (card.version === incomingVersion) { card.version += 1; await card.save(); }`—which has a race window under 50 concurrent WebSocket emits. Additionally, resetting `card.version` backwards on Undo causes clients' monotonic guards (`incoming.version >= current.version`) to ignore the undo broadcast.
- **Fix Applied:** Replaced with an atomic `Card.findOneAndUpdate({ _id: cardId, version: incomingVersion }, { $set: updates, $inc: { version: 1 } }, { new: true })` in both `card_update` and `undo_last_action`, and ensured Undo always increments `version + 1` monotonically while setting `ActivityLog.isUndone = true`.

### 2. Offline Queue Self-Conflicts & DevTools "Offline" Delay
- **Issue Found:** Appending repeated offline drags of the same card into `localStorage` queues multiple entries carrying `version: 1`, causing the second replay to self-conflict on reconnect. Moreover, toggling **Offline** in Chrome DevTools does not trigger Socket.IO's `disconnect` event until ping timeout expires, leaving `socket.connected === true` while emits stall.
- **Fix Applied:** Added per-`cardId` coalescing in `enqueueOfflineAction` (retaining the original base `version`), wired `window` `offline`/`online` events to immediately disconnect/reconnect the socket, and added `inFlightActionsRef` rescue if connection drops mid-emit.

### 3. Cross-Board `listId` Tampering & Instant Socket Revocation
- **Issue Found:** Validating only the source card's workspace allows a malicious client to pass a `listId` belonging to another workspace's board. Also, merely removing a `WorkspaceMember` row in MongoDB leaves already-connected Socket.IO sessions active until page refresh.
- **Fix Applied:** Verified `String(targetList.boardId) === String(sourceBoard._id)` on every move, bound user identity from verified JWTs in `io.use(...)` middleware, and tracked `activeUserSockets` so `DELETE /api/workspaces/:id/members/:userId` emits `workspace_access_revoked` and calls `socket.disconnect(true)` immediately.

---

## Core Logic Designed & Verified Directly

- End-to-end state synchronization protocol separating `board_sync`, `card_update_rejected` (with authoritative `latestCard`), and `unauthorized_action`.
- Same-list and cross-list `@hello-pangea/dnd` fractional midpoint positioning (`onDragEnd`), removing the dragged card before computing neighbor indices to eliminate downward-drag off-by-one bugs.
- Zero-config `MongoMemoryServer` fallback in `db.js` alongside MongoDB Atlas `MONGODB_URI` support, plus the 50-client `load_test.js` consistency verifier.
