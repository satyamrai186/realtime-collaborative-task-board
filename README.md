# Real-Time Collaborative Task Board

A Trello-style collaborative Kanban board built from scratch with **custom real-time synchronization**, **optimistic concurrency control**, **offline action queueing**, **strict server-side RBAC**, **activity history with version-checked undo**, and **in-app notifications**—without using third-party sync engines (e.g., Liveblocks, Firebase).

## Tech Stack

- **Frontend:** React, TypeScript, Vite, Tailwind CSS v4, `@hello-pangea/dnd`, `socket.io-client` (deployable to **Vercel**)
- **Backend:** Python 3.12, Flask, Flask-SocketIO, `simple-websocket`, PyJWT (deployable to **Render**)
- **Database:** SQLAlchemy 2.0 with SQLite (WAL mode) locally, PostgreSQL in production
- **Testing & Load Verification:** `pytest`, `python-socketio[asyncio_client]`, `aiohttp`

---

## Architecture Diagram

```mermaid
flowchart LR
    subgraph Client["Browser Client (Vercel)"]
        UI["React + Vite + Hello Pangea DnD"]
        AuthClient["JWT Auth + Role Guard"]
        Queue["localStorage Offline Queue"]
        UI --> AuthClient
        UI --> Queue
    end

    subgraph Server["Flask-SocketIO Server (Render)"]
        REST["REST API (Auth, Boards, Members, Activity, Notifications)"]
        WS["SocketIO Gateway (JWT Connect Auth + RBAC)"]
        Sync["Atomic Version Check + Conflict Resolver"]
        REST --> Sync
        WS --> Sync
    end

    subgraph Storage["Relational Database"]
        DB[("SQLite WAL / PostgreSQL")]
    end

    Client -- "HTTPS + Bearer JWT" --> REST
    Client <-- "WebSocket (card_update, board_sync, undo, notifications)" --> WS
    Sync <-- "SQLAlchemy 2.0 (UPDATE ... WHERE version = expected)" --> DB
```

### Real-Time Sync & Conflict Resolution Flow

```mermaid
sequenceDiagram
    participant TabA as Client A (v1)
    participant TabB as Client B (v1)
    participant Server as Flask-SocketIO + DB

    TabA->>TabA: Optimistic UI move (v1)
    TabB->>TabB: Optimistic UI move (v1)
    TabA->>Server: emit card_update (version=1)
    Server->>Server: UPDATE cards SET ..., version=2 WHERE id=1 AND version=1 (rowcount=1)
    Server-->>TabA: broadcast board_sync (version=2)
    Server-->>TabB: broadcast board_sync (version=2)
    TabB->>Server: emit card_update (version=1)
    Server->>Server: UPDATE ... WHERE id=1 AND version=1 (rowcount=0)
    Server-->>TabB: emit card_update_rejected (reason=version_conflict, latestCard=v2)
    TabB->>TabB: Overwrite local card with latestCard (v2) and show conflict notice
```

---

## Syncing, Versioning & Conflict Handling

1. **Optimistic UI:** Dragging or editing a card updates React state immediately while keeping the card's `version` unchanged until the server confirms.
2. **Fractional Positioning:** Lists and cards use floating-point `position` values (`1024.0`, `2048.0`, ...). Moving a card between two adjacent cards computes `(prev + next) / 2`, updating only the moved card instead of mutating sibling rows.
3. **Atomic Optimistic Locking:** Every `card_update` includes the client's `version`. The backend runs an atomic conditional SQL statement:
   ```sql
   UPDATE cards
   SET list_id = :list_id, position = :position, version = version + 1
   WHERE id = :card_id AND version = :incoming_version;
   ```
   - **`rowcount == 1`:** Update commits alongside an `ActivityLog` entry, and `board_sync` (`version + 1`) broadcasts to all connected clients.
   - **`rowcount == 0`:** Another user updated the card first. The backend emits `card_update_rejected` (`version_conflict`) **only to the stale sender** with `latestCard` from the database so their UI overwrites cleanly and shows a conflict alert.
4. **Offline Queue & Reconnect Replay:** When offline (`!socket.connected || !navigator.onLine`), mutations are stored in `localStorage` and coalesced per `cardId` (retaining the last confirmed server `version`). Upon `connect`, queued actions replay sequentially in FIFO order, awaiting either `board_sync` or `card_update_rejected` before removing each item.
5. **Version-Checked Undo:** `undo_last_action` fetches the user's most recent non-undone `ActivityLog` on the board and verifies `current_card.version == last_log.new_state.version`. If another collaborator modified the card since, the undo is rejected (`"Cannot undo: item has been modified by someone else."`). Otherwise, `previous_state` is restored and `version` increments monotonically (`v + 1`).

---

## Local Setup Instructions

Open two terminals from the repository root (`Real-Time Collaborative Task Board`).

### 1. Backend Terminal (`backend/`)
```powershell
cd backend
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
.\.venv\Scripts\python.exe app.py
```
Starts the Flask-SocketIO server on `http://127.0.0.1:5000` and automatically seeds demo accounts and a starter Kanban board if the SQLite database is empty.

### 2. Frontend Terminal (`frontend/`)
```powershell
cd frontend
npm install
npm run dev
```
Open `http://localhost:5173` in your browser.

### 3. Production Deployment (Render + Vercel)
- **Backend (Render):**
  - Build command: `pip install -r backend/requirements.txt`
  - Start command: `gunicorn --chdir backend -k gthread -w 1 --threads 50 app:app`
  - Environment variables: `DATABASE_URL` (Render PostgreSQL connection string), `JWT_SECRET_KEY` (32+ char secret), `ALLOWED_ORIGINS` (your Vercel frontend URL).
  - Run a single worker (`-w 1 --threads 50`) so the in-memory `active_user_sids` revocation registry remains consistent across all live connections.
- **Frontend (Vercel):**
  - Root directory: `frontend`
  - Build command: `npm run build` (`dist/`)
  - Environment variables: `VITE_API_URL` and `VITE_SOCKET_URL` set to your Render backend URL.

---

## Automated Tests & 50-Client Load Test

### Automated `pytest` Suite (9/9 Passing)
Covers JWT handshake rejection, Viewer WebSocket tamper prevention, HTTP RBAC, immediate live socket disconnection on member revocation, `@mention` / assignment / `<24h` due-date notifications, simultaneous edits, simultaneous card moves, offline reconnect syncing, and version-checked undo:

```powershell
.\backend\.venv\Scripts\python.exe -m pytest backend\tests -v
```

### 50-Client Concurrent Load Test (`backend/load_test.py`)
With the backend running on `http://127.0.0.1:5000`:
```powershell
cd backend
.\.venv\Scripts\python.exe load_test.py
```

#### Observed Load Test Results
`load_test.py` provisioned 50 users in a single workspace board with 5 cards, connected 50 `socketio.AsyncClient` WebSocket clients, released a simultaneous `asyncio.Barrier` burst of `50 × 3 = 150` `card_update` events across the 5 cards, caught `version_conflict` rejections, and verified 100% client-to-DB state convergence:

| Metric | Observed Result |
| --- | --- |
| Simulated Concurrent Clients | `50 / 50` connected |
| Total `card_update` Events Emitted | `150` (`50 clients × 3 rounds`) |
| Elapsed Burst & Verification Time | `1.96s` |
| Accepted Updates (`version` increments) | `17` (matches `DB increments: 17`) |
| Conflict Rejections Caught (`version_conflict`) | `133` |
| Other Errors / Dropped Updates | `0` |
| Clients Matching Final DB State | `50 / 50` |

```text
================ LOAD TEST SUMMARY ================
Clients Connected        : 50/50
Elapsed Time             : 1.96s
Total Events Emitted     : 150
Accepted Updates (v++)   : 17 (DB increments: 17)
Conflict Rejections      : 133
Other Rejections         : 0
Clients Matching DB      : 50/50
Final DB Card Versions   : {5: 4, 6: 4, 7: 5, 8: 4, 9: 5}
===================================================
```

---

## Dummy Test Account Credentials

Seeded automatically on first backend startup (with quick-login buttons on the login screen):

| Role | Email | Password | Permissions |
| --- | --- | --- | --- |
| **Owner** | `owner@taskboard.test` | `OwnerPass123!` | Full access: edit/move cards, undo, add/remove any member including Admins |
| **Admin** | `admin@taskboard.test` | `AdminPass123!` | Edit/move cards, undo, add/remove Members & Viewers (cannot remove Owner) |
| **Member** | `member@taskboard.test` | `MemberPass123!` | Create, edit, move cards, post `@mention` comments, and undo own actions |
| **Viewer** | `viewer@taskboard.test` | `ViewerPass123!` | Read-only board & activity access; drag-and-drop disabled; WS writes rejected |

---

## Assumptions & Known Limitations

### Assumptions
- **Single-Instance Backend Process:** `sid_to_user_id` and `active_user_sids` live in process memory (`-w 1` with threads). Scaling horizontally across multiple instances would require Redis (`python-socketio` Redis manager + Redis session store).
- **Authoritative Server Clock:** Notification triggers (`due_date < 24h`) and `ActivityLog` timestamps rely on server UTC time.

### Known Limitations
- **Floating-Point Midpoint Precision:** Repeatedly inserting cards between the exact same two adjacent cards (~50+ consecutive halvings) eventually hits float64 precision limits; a periodic server rebalance job would reset list positions back to `1024 * index`.
- **Offline Card Creation/Deletion:** The `localStorage` offline queue buffers `card_update` edits and moves on existing cards; creating brand-new cards while offline requires server ID assignment and is disabled when offline.
- **Ephemeral SQLite on Free Hosting:** Free-tier container filesystems reset across redeploys; production deployments should set `DATABASE_URL` to managed PostgreSQL.
