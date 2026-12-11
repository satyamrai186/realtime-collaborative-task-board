import crypto from "node:crypto";
import { io as ioClient } from "socket.io-client";

const BASE_URL = process.env.LOAD_TEST_URL || "http://127.0.0.1:5000";
const NUM_CLIENTS = 50;
const ROUNDS_PER_CLIENT = 3;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function apiPost(path, body, token = null) {
  const headers = { "Content-Type": "application/json" };
  if (token) headers.Authorization = `Bearer ${token}`;
  const resp = await fetch(`${BASE_URL}${path}`, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
  const data = await resp.json();
  if (!resp.ok) {
    throw new Error(`POST ${path} failed (${resp.status}): ${JSON.stringify(data)}`);
  }
  return data;
}

async function apiGet(path, token) {
  const resp = await fetch(`${BASE_URL}${path}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  const data = await resp.json();
  if (!resp.ok) {
    throw new Error(`GET ${path} failed (${resp.status}): ${JSON.stringify(data)}`);
  }
  return data;
}

class SimulatedUser {
  constructor(index, email, token, initialCards) {
    this.index = index;
    this.email = email;
    this.token = token;
    this.cards = new Map(
      Object.entries(initialCards).map(([cid, card]) => [cid, { ...card }])
    );

    this.emitted = 0;
    this.accepted = 0;
    this.conflicts = 0;
    this.otherRejects = 0;
    this.responsesReceived = 0;

    this._doneResolve = null;
    this.donePromise = new Promise((resolve) => {
      this._doneResolve = resolve;
    });

    this.sio = ioClient(BASE_URL, {
      auth: { token: this.token },
      transports: ["websocket"],
      reconnection: false,
    });

    this.sio.on("board_sync", (data) => {
      const card = data.card;
      const current = this.cards.get(card.id);
      if (!current || card.version >= current.version) {
        this.cards.set(card.id, card);
      }

      if (data.sourceSid === this.sio.id) {
        this.accepted += 1;
        this.responsesReceived += 1;
        if (this.responsesReceived >= this.emitted) {
          this._doneResolve();
        }
      }
    });

    this.sio.on("card_update_rejected", (data) => {
      if (data.reason === "version_conflict") {
        this.conflicts += 1;
      } else {
        this.otherRejects += 1;
      }

      const latest = data.latestCard;
      if (latest) {
        const current = this.cards.get(latest.id);
        if (!current || latest.version >= current.version) {
          this.cards.set(latest.id, latest);
        }
      }

      this.responsesReceived += 1;
      if (this.responsesReceived >= this.emitted) {
        this._doneResolve();
      }
    });
  }

  connect() {
    return new Promise((resolve, reject) => {
      this.sio.once("connect", resolve);
      this.sio.once("connect_error", reject);
    });
  }

  disconnect() {
    if (this.sio.connected) {
      this.sio.disconnect();
    }
  }

  async runBurst(cardIds) {
    for (let round = 1; round <= ROUNDS_PER_CLIENT; round += 1) {
      const targetId = cardIds[Math.floor(Math.random() * cardIds.length)];
      const snapshot = this.cards.get(targetId);
      this.emitted += 1;

      this.sio.emit("card_update", {
        cardId: targetId,
        title: `Card by user-${this.index} r${round}`,
        position: Math.floor(100 + Math.random() * 4900),
        version: snapshot.version,
      });

      await sleep(80 + Math.random() * 100);
    }
  }
}

async function main() {
  const runTag = crypto.randomBytes(4).toString("hex");
  const password = "loadtest_password_123";

  console.log(`[1/5] Provisioning ${NUM_CLIENTS} users and test board (tag=${runTag})...`);
  const emails = Array.from({ length: NUM_CLIENTS }, (_, i) => `load_${runTag}_${i}@test.local`);
  const signups = await Promise.all(
    emails.map((email) => apiPost("/api/auth/signup", { email, password }))
  );
  const tokens = signups.map((s) => s.token);

  const wsData = await apiPost("/api/workspaces", { name: `LoadWS-${runTag}` }, tokens[0]);
  const { workspaceId, boardId } = wsData;

  await Promise.all(
    emails.slice(1).map((email) =>
      apiPost(
        `/api/workspaces/${workspaceId}/members`,
        { email, role: "Member" },
        tokens[0]
      )
    )
  );

  const boardJson = await apiGet(`/api/boards/${boardId}`, tokens[0]);
  const initialCards = {};
  for (const lst of boardJson.lists) {
    for (const card of lst.cards) {
      initialCards[card.id] = card;
    }
  }
  const cardIds = Object.keys(initialCards);

  console.log(`[2/5] Connecting ${NUM_CLIENTS} WebSocket clients...`);
  const clients = emails.map(
    (email, idx) => new SimulatedUser(idx, email, tokens[idx], initialCards)
  );
  await Promise.all(clients.map((c) => c.connect()));

  console.log(`[3/5] Running ${NUM_CLIENTS} x ${ROUNDS_PER_CLIENT} concurrent card_update burst...`);
  const t0 = performance.now();
  await Promise.all(clients.map((c) => c.runBurst(cardIds)));
  await Promise.all(clients.map((c) => c.donePromise));
  await sleep(400);
  const elapsedSec = (performance.now() - t0) / 1000;

  console.log("[4/5] Fetching authoritative MongoDB state and verifying all 50 clients...");
  const finalBoard = await apiGet(`/api/boards/${boardId}`, tokens[0]);
  const dbCards = {};
  for (const lst of finalBoard.lists) {
    for (const card of lst.cards) {
      dbCards[card.id] = card;
    }
  }

  let consistentClients = 0;
  const mismatches = [];
  for (const c of clients) {
    const matchesAll = cardIds.every((cid) => {
      const local = c.cards.get(cid);
      const dbCard = dbCards[cid];
      return (
        local &&
        local.version === dbCard.version &&
        local.title === dbCard.title &&
        local.listId === dbCard.listId &&
        local.position === dbCard.position
      );
    });
    if (matchesAll) {
      consistentClients += 1;
    } else {
      mismatches.push(c.index);
    }
    c.disconnect();
  }

  const totalEmitted = clients.reduce((sum, c) => sum + c.emitted, 0);
  const totalAccepted = clients.reduce((sum, c) => sum + c.accepted, 0);
  const totalConflicts = clients.reduce((sum, c) => sum + c.conflicts, 0);
  const totalOtherRejects = clients.reduce((sum, c) => sum + c.otherRejects, 0);
  const dbVersionIncrements = cardIds.reduce((sum, cid) => sum + (dbCards[cid].version - 1), 0);

  console.log("\n================ LOAD TEST SUMMARY ================");
  console.log(`Clients Connected        : ${NUM_CLIENTS}/${NUM_CLIENTS}`);
  console.log(`Elapsed Time             : ${elapsedSec.toFixed(2)}s`);
  console.log(`Total Events Emitted     : ${totalEmitted}`);
  console.log(`Accepted Updates (v++)   : ${totalAccepted} (DB increments: ${dbVersionIncrements})`);
  console.log(`Conflict Rejections      : ${totalConflicts}`);
  console.log(`Other Rejections         : ${totalOtherRejects}`);
  console.log(`Clients Matching DB      : ${consistentClients}/${NUM_CLIENTS}`);
  if (mismatches.length > 0) {
    console.log(`Mismatched Client IDs    : ${mismatches.join(", ")}`);
  }
  console.log(
    "Final DB Card Versions   :",
    Object.fromEntries(cardIds.map((cid, idx) => [`card_${idx + 1}`, dbCards[cid].version]))
  );
  console.log("===================================================\n");

  if (totalAccepted !== dbVersionIncrements) {
    throw new Error("Accepted count must equal total DB version increments!");
  }
  if (consistentClients !== NUM_CLIENTS) {
    throw new Error(`State divergence detected on clients: ${mismatches.join(", ")}`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
