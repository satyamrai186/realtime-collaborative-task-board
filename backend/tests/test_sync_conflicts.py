from app import app, socketio
from models import Card, db


def test_simultaneous_card_edits_resolve_with_version_conflict(seed_board):
    client_a = socketio.test_client(app, auth={"token": seed_board["owner_token"]})
    client_b = socketio.test_client(app, auth={"token": seed_board["member_token"]})
    assert client_a.is_connected() and client_b.is_connected()
    client_a.get_received()
    client_b.get_received()

    client_a.emit(
        "card_update",
        {"cardId": seed_board["card_id"], "title": "Edit by A", "version": 1},
    )
    client_b.emit(
        "card_update",
        {"cardId": seed_board["card_id"], "title": "Edit by B", "version": 1},
    )

    events_a = client_a.get_received()
    events_b = client_b.get_received()

    syncs_a = [e["args"][0] for e in events_a if e["name"] == "board_sync"]
    assert len(syncs_a) == 1
    assert syncs_a[0]["card"]["title"] == "Edit by A"
    assert syncs_a[0]["card"]["version"] == 2

    rejects_b = [e["args"][0] for e in events_b if e["name"] == "card_update_rejected"]
    assert len(rejects_b) == 1
    assert rejects_b[0]["reason"] == "version_conflict"
    assert rejects_b[0]["expectedVersion"] == 1
    assert rejects_b[0]["currentVersion"] == 2
    assert rejects_b[0]["latestCard"]["title"] == "Edit by A"
    assert rejects_b[0]["latestCard"]["version"] == 2

    with app.app_context():
        card = db.session.get(Card, seed_board["card_id"])
        assert card.title == "Edit by A"
        assert card.version == 2

    client_a.disconnect()
    client_b.disconnect()


def test_simultaneous_card_moves_across_lists(seed_board):
    client_a = socketio.test_client(app, auth={"token": seed_board["owner_token"]})
    client_b = socketio.test_client(app, auth={"token": seed_board["member_token"]})
    client_a.get_received()
    client_b.get_received()

    client_a.emit(
        "card_update",
        {"cardId": seed_board["card_id"], "listId": seed_board["list2_id"], "position": 512.0, "version": 1},
    )
    client_b.emit(
        "card_update",
        {"cardId": seed_board["card_id"], "listId": seed_board["list3_id"], "position": 2048.0, "version": 1},
    )

    rejects_b = [e["args"][0] for e in client_b.get_received() if e["name"] == "card_update_rejected"]
    assert len(rejects_b) == 1
    assert rejects_b[0]["latestCard"]["listId"] == seed_board["list2_id"]
    assert rejects_b[0]["latestCard"]["version"] == 2

    with app.app_context():
        card = db.session.get(Card, seed_board["card_id"])
        assert card.list_id == seed_board["list2_id"]
        assert card.version == 2

    client_a.disconnect()
    client_b.disconnect()


def test_offline_edit_sync_clean_and_conflicting_reconnect(seed_board):
    member_client = socketio.test_client(app, auth={"token": seed_board["member_token"]})
    member_client.disconnect()

    # Reconnect when no one modified the card while offline
    member_client = socketio.test_client(app, auth={"token": seed_board["member_token"]})
    member_client.get_received()
    member_client.emit(
        "card_update",
        {"cardId": seed_board["card_id"], "listId": seed_board["list2_id"], "position": 1024.0, "version": 1},
    )
    syncs = [e["args"][0] for e in member_client.get_received() if e["name"] == "board_sync"]
    assert len(syncs) == 1
    assert syncs[0]["card"]["version"] == 2
    member_client.disconnect()

    # Offline edit conflict: Owner moves v2 -> v3 while Member is offline holding v2
    owner_client = socketio.test_client(app, auth={"token": seed_board["owner_token"]})
    owner_client.emit(
        "card_update",
        {"cardId": seed_board["card_id"], "title": "Owner Online Update", "version": 2},
    )
    owner_client.disconnect()

    member_reconnected = socketio.test_client(app, auth={"token": seed_board["member_token"]})
    member_reconnected.get_received()
    member_reconnected.emit(
        "card_update",
        {"cardId": seed_board["card_id"], "title": "Stale Offline Edit", "version": 2},
    )
    rejects = [e["args"][0] for e in member_reconnected.get_received() if e["name"] == "card_update_rejected"]
    assert len(rejects) == 1
    assert rejects[0]["reason"] == "version_conflict"
    assert rejects[0]["latestCard"]["title"] == "Owner Online Update"
    assert rejects[0]["latestCard"]["version"] == 3
    member_reconnected.disconnect()


def test_undo_succeeds_when_unmodified_and_rejects_after_concurrent_edit(seed_board):
    owner_client = socketio.test_client(app, auth={"token": seed_board["owner_token"]})
    member_client = socketio.test_client(app, auth={"token": seed_board["member_token"]})
    owner_client.get_received()
    member_client.get_received()

    # 1. Owner moves card v1 -> v2, then undoes immediately (no one touched v2) -> v3
    owner_client.emit(
        "card_update",
        {"cardId": seed_board["card_id"], "listId": seed_board["list2_id"], "position": 512.0, "version": 1},
    )
    owner_client.get_received()

    owner_client.emit("undo_last_action", {"boardId": seed_board["board_id"]})
    undo_events = owner_client.get_received()
    assert any(e["name"] == "undo_succeeded" and e["args"][0]["card"]["version"] == 3 for e in undo_events)

    with app.app_context():
        card = db.session.get(Card, seed_board["card_id"])
        assert card.list_id == seed_board["list1_id"]
        assert card.version == 3

    # 2. Owner moves card v3 -> v4, then Member edits v4 -> v5; Owner undo MUST be rejected
    owner_client.emit(
        "card_update",
        {"cardId": seed_board["card_id"], "title": "Owner Edit", "version": 3},
    )
    owner_client.get_received()
    member_client.emit(
        "card_update",
        {"cardId": seed_board["card_id"], "title": "Member Subsequent Edit", "version": 4},
    )
    owner_client.get_received()

    owner_client.emit("undo_last_action", {"boardId": seed_board["board_id"]})
    rejected = [e["args"][0] for e in owner_client.get_received() if e["name"] == "undo_rejected"]
    assert len(rejected) == 1
    assert rejected[0]["message"] == "Cannot undo: item has been modified by someone else."
    assert rejected[0]["latestCard"]["version"] == 5

    owner_client.disconnect()
    member_client.disconnect()
