import asyncio
import os
import random
import time
import uuid

import aiohttp
import socketio

BASE_URL = os.environ.get("LOAD_TEST_URL", "http://127.0.0.1:5000")
NUM_CLIENTS = 50
ROUNDS_PER_CLIENT = 3


class SimulatedUser:
    def __init__(self, index: int, email: str, token: str, board_id: int, initial_cards: dict[int, dict]):
        self.index = index
        self.email = email
        self.token = token
        self.board_id = board_id
        self.cards: dict[int, dict] = {cid: dict(c) for cid, c in initial_cards.items()}

        self.sio = socketio.AsyncClient(reconnection=False)
        self.emitted = 0
        self.accepted = 0
        self.conflicts = 0
        self.other_rejects = 0
        self.responses_received = 0
        self.all_done = asyncio.Event()

        @self.sio.on("board_sync")
        async def on_board_sync(data):
            card = data["card"]
            cid = card["id"]
            current = self.cards.get(cid)
            if current is None or card["version"] >= current["version"]:
                self.cards[cid] = card

            if data.get("sourceSid") == self.sio.get_sid():
                self.accepted += 1
                self.responses_received += 1
                if self.responses_received >= self.emitted:
                    self.all_done.set()

        @self.sio.on("card_update_rejected")
        async def on_rejected(data):
            if data.get("reason") == "version_conflict":
                self.conflicts += 1
            else:
                self.other_rejects += 1

            latest = data.get("latestCard")
            if latest:
                cid = latest["id"]
                current = self.cards.get(cid)
                if current is None or latest["version"] >= current["version"]:
                    self.cards[cid] = latest

            self.responses_received += 1
            if self.responses_received >= self.emitted:
                self.all_done.set()

    async def connect(self):
        await self.sio.connect(BASE_URL, auth={"token": self.token}, transports=["websocket"])

    async def disconnect(self):
        if self.sio.connected:
            await self.sio.disconnect()

    async def run_burst(self, card_ids: list[int], start_barrier: asyncio.Barrier):
        await start_barrier.wait()
        for round_num in range(1, ROUNDS_PER_CLIENT + 1):
            target_id = random.choice(card_ids)
            snapshot = self.cards[target_id]
            self.emitted += 1

            await self.sio.emit(
                "card_update",
                {
                    "cardId": target_id,
                    "title": f"Card {target_id} by user-{self.index} r{round_num}",
                    "position": float(random.randint(100, 5000)),
                    "version": snapshot["version"],
                },
            )
            await asyncio.sleep(random.uniform(0.08, 0.18))


async def signup_user(session: aiohttp.ClientSession, email: str, password: str) -> str:
    async with session.post(f"{BASE_URL}/api/auth/signup", json={"email": email, "password": password}) as resp:
        assert resp.status == 201, f"Signup failed for {email}: {await resp.text()}"
        data = await resp.json()
        return data["token"]


async def main():
    run_tag = uuid.uuid4().hex[:8]
    password = "loadtest_password_123"

    async with aiohttp.ClientSession() as http:
        print(f"[1/5] Provisioning {NUM_CLIENTS} users and test board (tag={run_tag})...")
        emails = [f"load_{run_tag}_{i}@test.local" for i in range(NUM_CLIENTS)]
        tokens = await asyncio.gather(*(signup_user(http, email, password) for email in emails))

        owner_headers = {"Authorization": f"Bearer {tokens[0]}"}
        async with http.post(f"{BASE_URL}/api/workspaces", json={"name": f"LoadWS-{run_tag}"}, headers=owner_headers) as resp:
            assert resp.status == 201, await resp.text()
            ws_data = await resp.json()
            workspace_id = ws_data["workspaceId"]
            board_id = ws_data["boardId"]

        await asyncio.gather(*(
            http.post(
                f"{BASE_URL}/api/workspaces/{workspace_id}/members",
                json={"email": emails[i], "role": "Member"},
                headers=owner_headers,
            )
            for i in range(1, NUM_CLIENTS)
        ))

        async with http.get(f"{BASE_URL}/api/boards/{board_id}", headers=owner_headers) as resp:
            assert resp.status == 200
            board_json = await resp.json()

        initial_cards = {
            card["id"]: card
            for lst in board_json["lists"]
            for card in lst["cards"]
        }
        card_ids = list(initial_cards.keys())

        print(f"[2/5] Connecting {NUM_CLIENTS} WebSocket clients...")
        clients = [
            SimulatedUser(i, emails[i], tokens[i], board_id, initial_cards)
            for i in range(NUM_CLIENTS)
        ]
        await asyncio.gather(*(c.connect() for c in clients))

        print(f"[3/5] Running {NUM_CLIENTS} x {ROUNDS_PER_CLIENT} concurrent card_update burst...")
        t0 = time.perf_counter()
        barrier = asyncio.Barrier(NUM_CLIENTS)
        await asyncio.gather(*(c.run_burst(card_ids, barrier) for c in clients))

        await asyncio.wait_for(
            asyncio.gather(*(c.all_done.wait() for c in clients)),
            timeout=20.0,
        )
        await asyncio.sleep(0.5)
        elapsed = time.perf_counter() - t0

        print("[4/5] Fetching authoritative DB state and verifying all 50 clients...")
        async with http.get(f"{BASE_URL}/api/boards/{board_id}", headers=owner_headers) as resp:
            assert resp.status == 200
            final_board = await resp.json()

        db_cards = {
            card["id"]: card
            for lst in final_board["lists"]
            for card in lst["cards"]
        }

        consistent_clients = 0
        mismatches = []
        for c in clients:
            if all(
                c.cards[cid]["version"] == db_cards[cid]["version"]
                and c.cards[cid]["title"] == db_cards[cid]["title"]
                and c.cards[cid]["listId"] == db_cards[cid]["listId"]
                and c.cards[cid]["position"] == db_cards[cid]["position"]
                for cid in card_ids
            ):
                consistent_clients += 1
            else:
                mismatches.append(c.index)

        await asyncio.gather(*(c.disconnect() for c in clients))

    total_emitted = sum(c.emitted for c in clients)
    total_accepted = sum(c.accepted for c in clients)
    total_conflicts = sum(c.conflicts for c in clients)
    total_other_rejects = sum(c.other_rejects for c in clients)
    db_version_increments = sum(db_cards[cid]["version"] - 1 for cid in card_ids)

    print("\n================ LOAD TEST SUMMARY ================")
    print(f"Clients Connected        : {NUM_CLIENTS}/{NUM_CLIENTS}")
    print(f"Elapsed Time             : {elapsed:.2f}s")
    print(f"Total Events Emitted     : {total_emitted}")
    print(f"Accepted Updates (v++)   : {total_accepted} (DB increments: {db_version_increments})")
    print(f"Conflict Rejections      : {total_conflicts}")
    print(f"Other Rejections         : {total_other_rejects}")
    print(f"Clients Matching DB      : {consistent_clients}/{NUM_CLIENTS}")
    if mismatches:
        print(f"Mismatched Client IDs    : {mismatches}")
    print("Final DB Card Versions   :", {cid: db_cards[cid]["version"] for cid in card_ids})
    print("===================================================\n")

    assert total_accepted == db_version_increments, "Accepted count must equal DB version increments!"
    assert consistent_clients == NUM_CLIENTS, f"State divergence detected on clients: {mismatches}"


if __name__ == "__main__":
    asyncio.run(main())
