# AI Usage & Engineering Ownership Log

This document describes how AI coding assistance was used during development, specific issues discovered in generated patterns, and the engineering fixes and designs refined manually.

---

## AI Tools Used

- **Antigravity / Cursor / ChatGPT** *(confirm exact tools used in your workflow)*: Assisted with boilerplate scaffolding (Vite + TypeScript config, Tailwind CSS layout classes, SQLAlchemy 2.0 model syntax, and `pytest` fixture structure).

---

## Specific Issues Found in Initial / Naive Patterns & How They Were Fixed

### 1. Removed `broadcast=True` Parameter & HTTP `disconnect()` Crash in `Flask-SocketIO` 5.x
- **Issue Found:** Naive SocketIO examples used `emit("board_sync", data, broadcast=True)` and `disconnect(sid)` inside the HTTP `DELETE` member-removal endpoint. In `Flask-SocketIO` 5.x, `broadcast=True` was removed, and calling `disconnect(sid)` inside an HTTP route without `namespace="/"` raises `AttributeError: 'Request' object has no attribute 'namespace'`.
- **Fix Applied:** Used `socketio.emit("board_sync", ...)` for broadcasts and `disconnect(sid=sid, namespace="/")` with a thread-safe `active_user_sids` registry, verified directly in `test_immediate_revocation_disconnects_live_member`.

### 2. Non-Atomic Version Checks & Broken Monotonic Versioning on Undo
- **Issue Found:** Naive optimistic locking fetches `card = db.session.get(Card, id)` and checks `if card.version == incoming_version:` in Python, creating a concurrent race window under `threading` mode. Similarly, naive Undo logic resets `card.version` back to `previous_state["version"]`, causing clients' monotonic version guards (`incoming.version >= current.version`) to discard the undo broadcast.
- **Fix Applied:** Replaced Python check-then-update with an atomic SQL `UPDATE cards SET ..., version = version + 1 WHERE id = :id AND version = :expected`, and made `undo_last_action` increment `version + 1` monotonically while marking `ActivityLog.is_undone = True`.

### 3. Offline Queue Self-Conflicts & DevTools "Offline" Delay
- **Issue Found:** Appending repeated offline drags of the same card into `localStorage` queues multiple entries carrying `version: 1`, causing the second replay to self-conflict on reconnect. Additionally, toggling **Offline** in Chrome DevTools does not fire Socket.IO's `disconnect` event until ping timeout (~45s), leaving `socket.connected === true` while emits stall.
- **Fix Applied:** Added per-`cardId` coalescing in `enqueueOfflineAction` (retaining the original base `version`), wired `window` `offline`/`online` events to immediately disconnect/reconnect the socket, and added `inFlightActionsRef` rescue if connection drops mid-emit.

### 4. `SocketIOTestClient.get_received()` After Server-Forced Disconnect
- **Issue Found:** In `pytest`, calling `member_client.get_received()` after the server forcefully disconnected the member raised `RuntimeError: not connected` in `flask_socketio.test_client`.
- **Fix Applied:** Inspected `member_client.queue` directly after asserting `not member_client.is_connected()`, and additionally tested that reconnecting with the removed user's JWT fails to mutate cards (`unauthorized_action`).

---

## Core Logic Designed & Verified Directly

- End-to-end state synchronization protocol separating `board_sync`, `card_update_rejected` (with authoritative `latestCard`), and `unauthorized_action`.
- Same-list and cross-list `@hello-pangea/dnd` midpoint positioning (`onDragEnd`), removing the dragged card before computing neighbor indices to prevent downward-drag off-by-one bugs.
- Cross-board `listId` tamper protection in `card_update` and SQLite WAL + `busy_timeout=15000` concurrency tuning for the 50-client load test.
