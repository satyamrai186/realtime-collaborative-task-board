# Real-Time Collaborative Task Board (MERN Stack)

A Trello-style collaborative Kanban board built on the **MERN Stack (MongoDB, Express, React, Node.js)** with a **custom Socket.IO real-time sync engine**, **optimistic concurrency control**, **offline action queueing**, **strict server-side RBAC**, **activity history with version-checked undo**, and **in-app notifications**—without third-party sync engines (e.g., Liveblocks, Firebase).

*(Note: The original Python/Flask + SQLAlchemy prototype is preserved on the `flask-backup` git branch.)*

## Tech Stack

- **MongoDB + Mongoose:** Document persistence for Users, Workspaces, WorkspaceMembers, Boards, Lists, Cards, Comments, ActivityLogs, and Notifications (supports **MongoDB Atlas** via `MONGODB_URI`, with zero-config `mongodb-memory-server` fallback for instant local dev/testing)
- **Express.js + Node.js + Socket.IO:** REST API + custom WebSocket synchronization server with PyJWT-compatible `jsonwebtoken` auth & `bcryptjs` hashing
- **React + TypeScript + Vite:** Trello-style UI styled with Tailwind CSS v4, `@hello-pangea/dnd` drag-and-drop, and `socket.io-client`
- **Testing & Load Verification:** `vitest`, `supertest`, `socket.io-client`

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

    subgraph Server["Node.js + Express + Socket.IO (Render)"]
        REST["Express REST API (Auth, Boards, Members, Activity, Notifications)"]
        WS["Socket.IO Gateway (JWT Auth Middleware + RBAC)"]
        Sync["Atomic Version Check + Conflict Resolver"]
        REST --> Sync
        WS --> Sync
    end

    subgraph Storage["MongoDB Database"]
        DB[("MongoDB Atlas / Memory Server")]
    end

    Client -- "HTTPS + Bearer JWT" --> REST
    Client <-- "WebSocket (card_update, board_sync, undo, notifications)" --> WS
    Sync <-- "Mongoose (Card.findOneAndUpdate _id + version)" --> DB
```

### Real-Time Sync & Conflict Resolution Flow

```mermaid
sequenceDiagram
    participant TabA as Client A (v1)
    participant TabB as Client B (v1)
    participant Server as Express + Socket.IO + MongoDB

    TabA->>TabA: Optimistic UI move (v1)
    TabB->>TabB: Optimistic UI move (v1)
    TabA->>Server: emit card_update (version=1)
    Server->>Server: findOneAndUpdate({_id, version: 1}, {$inc: {version: 1}}) -> updated (v2)
    Server-->>TabA: broadcast board_sync (version=2)
    Server-->>TabB: broadcast board_sync (version=2)
    TabB->>Server: emit card_update (version=1)
    Server->>Server: findOneAndUpdate({_id, version: 1}) -> null (conflict)
    Server-->>TabB: emit card_update_rejected (reason=version_conflict, latestCard=v2)
    TabB->>TabB: Overwrite local card with latestCard (v2) and show conflict notice
```

---

## Syncing, Versioning & Conflict Handling

1. **Optimistic UI:** Dragging or editing a card updates React state immediately while keeping `card.version` unchanged locally until the server confirms.
2. **Fractional Positioning:** Lists and cards use floating-point `position` values (`1024`, `2048`, ...). Moving a card between two adjacent cards calculates `(prev + next) / 2`, mutating only the moved card instead of sibling cards.
3. **Atomic Optimistic Locking in MongoDB:** Every `card_update` includes the client's `version`. The backend runs a single atomic document update:
   ```js
   Card.findOneAndUpdate(
     { _id: cardId, version: incomingVersion },
     { $set: updates, $inc: { version: 1 } },
     { new: true }
   )
   ```
   - **Updated document returned:** An `ActivityLog` document is saved, and `board_sync` (`version + 1`) broadcasts to all connected clients.
   - **`null` returned:** Another collaborator updated the card first. The backend emits `card_update_rejected` (`version_conflict`) **only to the stale socket** with `latestCard` from MongoDB so their UI overwrites cleanly and displays a conflict notice.
4. **Offline Queue & Reconnect Replay:** While offline (`!socket.connected || !navigator.onLine`), edits/moves are saved to `localStorage` and coalesced per `cardId` (retaining the last confirmed `version`). Upon `connect`, queued actions replay sequentially in FIFO order, awaiting either `board_sync` or `card_update_rejected` before removing each item.
5. **Version-Checked Undo:** `undo_last_action` fetches the user's latest non-undone `ActivityLog` on the board and verifies `currentCard.version === lastLog.newState.version`. If another collaborator edited the card since, the undo is rejected (`"Cannot undo: item has been modified by someone else."`). Otherwise, `previousState` is atomically restored and `version` increments monotonically (`v + 1`).

---

## Local Setup Instructions

Open two terminals from the repository root (`Real-Time Collaborative Task Board`).

### 1. Backend Terminal (`backend/`)
```powershell
cd backend
npm install
# Copy .env.example to .env and configure:
#   MONGODB_URI=...       (optional locally; auto-starts mongodb-memory-server if empty)
#   GEMINI_API_KEY=...    (or OPENAI_API_KEY=... for the AI Task Generator)
npm run dev
```
Starts the Express + Socket.IO server on `http://127.0.0.1:5000` and automatically seeds demo accounts and a starter Kanban board.

### AI Task Generator & WebRTC TURN Setup
- **AI Task Generator:** Set **either** `GEMINI_API_KEY` (Google Gemini) **or** `OPENAI_API_KEY` (or `AI_API_KEY` + optional `AI_BASE_URL` / `AI_MODEL`) in `backend/.env`. Keys remain strictly server-side; if no AI key is configured, the API explicitly returns `503 AI_NOT_CONFIGURED` rather than generating fake tasks.
- **Voice & Video Meetings (WebRTC STUN/TURN):** Public Google STUN servers (`stun:stun.l.google.com:19302`) are enabled by default for peer-to-peer calls. For restrictive corporate firewalls/symmetric NATs, configure `TURN_URL`, `TURN_USERNAME`, and `TURN_CREDENTIAL` in `backend/.env` (see `backend/.env.example`).

### Team Collaboration Features Included
- **Live Team Chat:** Workspace `# general` group chat + authorized 1:1 direct messages, typing indicators, online/offline presence, unread badges, emojis, validated file uploads (up to 5 MB), message search, edit/delete own messages, and client-ID reconnection deduplication.
- **Voice & Video Meetings:** Instant WebRTC peer-to-peer calls + screen sharing via Socket.IO signaling, protected invite links (`/?meeting=<code>`), mic/camera/screen controls, participant count & connection status.
- **Activity Feed:** Permanent backend-trusted timeline tracking all 10 task/workspace actions with user, type, date, text search filters, real-time updates, and pagination.
- **Team Leaderboard:** Server-calculated weekly/monthly/all-time productivity rankings with before-deadline bonuses, anti-cheat task-reopen recalculation, and 6 achievement badges.
- **Task Reactions:** Real-time 7-emoji reactions (`👍 ❤️ 🔥 😂 👏 🚀 🎉`) with DB uniqueness constraint, who-reacted tooltips, rate limiting, and preference-aware notifications.

### 2. Frontend Terminal (`frontend/`)
```powershell
cd frontend
npm install
npm run dev
```
Open `http://localhost:5173` in your browser.

### 3. Production Deployment (Render + MongoDB Atlas + Vercel)
- **Database (MongoDB Atlas):** Create a free M0 cluster and copy the `mongodb+srv://...` connection string.
- **Backend (Render):**
  - Root directory: `backend`
  - Build command: `npm install`
  - Start command: `npm start`
  - Environment variables: `MONGODB_URI`, `JWT_SECRET` (32+ char secret), `ALLOWED_ORIGINS` (your Vercel URL), `GEMINI_API_KEY` / `OPENAI_API_KEY` (`AI_API_KEY`), and optional `TURN_URL` / `TURN_USERNAME` / `TURN_CREDENTIAL`.
- **Frontend (Vercel):**
  - Root directory: `frontend`
  - Build command: `npm run build` (`dist/`)
  - Environment variables: `VITE_API_URL` and `VITE_SOCKET_URL` set to your Render backend URL.

---

## Automated Tests & 50-Client Load Test

### Automated `vitest` Suite (24/24 Passing)
Tests cover JWT handshake rejection, Viewer WebSocket tamper prevention, HTTP RBAC, immediate live socket disconnection on member revocation, `@mention` / assignment / `<24h` due-date / preference-checked reaction notifications, simultaneous edits/moves, offline reconnect syncing, version-checked undo, the AI Task Generator, Live Team Chat (group + 1:1 DM auth, file validation, dedup, rate limiting), WebRTC meeting invite protection & signaling, all 11+ Activity Feed audit types, anti-cheat Leaderboard recalculation, and Task Reactions:

```powershell
cd backend
npm test
```

### 50-Client Concurrent Load Test (`backend/load_test.js`)
With the MERN backend running on `http://127.0.0.1:5000`:
```powershell
cd backend
npm run loadtest
```

#### Observed Load Test Results
`load_test.js` provisioned 50 users in a single workspace board with 5 cards, connected 50 `socket.io-client` WebSockets simultaneously, fired `50 × 3 = 150` concurrent `card_update` events across the 5 cards, caught `version_conflict` rejections, and verified 100% client-to-MongoDB state convergence:

| Metric | Observed Result |
| --- | --- |
| Simulated Concurrent Clients | `50 / 50` connected |
| Total `card_update` Events Emitted | `150` (`50 clients × 3 rounds`) |
| Elapsed Burst & Verification Time | `0.90s` |
| Accepted Updates (`version` increments) | `10` (matches `DB increments: 10`) |
| Conflict Rejections Caught (`version_conflict`) | `140` |
| Other Errors / Dropped Updates | `0` |
| Clients Matching Final DB State | `50 / 50` |

```text
================ LOAD TEST SUMMARY ================
Clients Connected        : 50/50
Elapsed Time             : 0.90s
Total Events Emitted     : 150
Accepted Updates (v++)   : 10 (DB increments: 10)
Conflict Rejections      : 140
Other Rejections         : 0
Clients Matching DB      : 50/50
Final DB Card Versions   : { card_1: 3, card_2: 3, card_3: 3, card_4: 3, card_5: 3 }
===================================================
```

---

## Dummy Test Account Credentials

Seeded automatically on startup (with quick-login buttons on the login screen):

| Role | Email | Password | Permissions |
| --- | --- | --- | --- |
| **Owner** | `owner@taskboard.test` | `OwnerPass123!` | Full access: edit/move cards, undo, add/remove any member including Admins |
| **Admin** | `admin@taskboard.test` | `AdminPass123!` | Edit/move cards, undo, add/remove Members & Viewers (cannot remove Owner) |
| **Member** | `member@taskboard.test` | `MemberPass123!` | Create, edit, move cards, post `@mention` comments, and undo own actions |
| **Viewer** | `viewer@taskboard.test` | `ViewerPass123!` | Read-only board & activity access; drag-and-drop disabled; WS writes rejected |

---

## Assumptions & Known Limitations

### Assumptions
- **Single-Instance Node Server:** `activeUserSockets` lives in process memory. Horizontal scaling across multiple Node instances would require `@socket.io/redis-adapter` plus a shared session store.
- **Authoritative Server Clock:** Notification triggers (`dueDate < 24h`) and `ActivityLog` timestamps rely on server UTC time.

### Known Limitations
- **Floating-Point Midpoint Precision:** Repeatedly inserting cards between the exact same two adjacent cards (~50+ consecutive halvings) eventually hits IEEE-754 precision limits; a periodic rebalance job would reset list positions back to `1024 * index`.
- **Offline Card Creation/Deletion:** The `localStorage` offline queue buffers `card_update` edits and moves on existing cards; creating brand-new cards while offline requires server-assigned ObjectIds.
- **Ephemeral Data Without `MONGODB_URI`:** Running locally with `mongodb-memory-server` resets data when the server restarts; set `MONGODB_URI` in `.env` (MongoDB Atlas or local `mongod`) for persistent storage across restarts.
