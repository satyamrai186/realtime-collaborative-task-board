from datetime import datetime, timedelta, timezone

from app import app, socketio
from models import Card, Notification, db


def test_unauthenticated_socket_connection_rejected():
    client = socketio.test_client(app, auth={"token": "invalid.jwt.token"})
    assert not client.is_connected()


def test_viewer_cannot_modify_card_via_websocket(seed_board):
    viewer_client = socketio.test_client(app, auth={"token": seed_board["viewer_token"]})
    assert viewer_client.is_connected()
    viewer_client.get_received()

    viewer_client.emit(
        "card_update",
        {
            "cardId": seed_board["card_id"],
            "title": "Tampered by Viewer",
            "listId": seed_board["list2_id"],
            "position": 1024.0,
            "version": 1,
        },
    )

    events = viewer_client.get_received()
    unauthorized = [e for e in events if e["name"] == "unauthorized_action"]
    assert len(unauthorized) == 1
    assert unauthorized[0]["args"][0]["reason"] == "insufficient_role"

    with app.app_context():
        card = db.session.get(Card, seed_board["card_id"])
        assert card.title == "Initial Card"
        assert card.list_id == seed_board["list1_id"]
        assert card.version == 1

    viewer_client.disconnect()


def test_http_board_and_member_permissions(seed_board):
    http_client = app.test_client()

    outsider_resp = http_client.get(
        f"/api/boards/{seed_board['board_id']}",
        headers={"Authorization": f"Bearer {seed_board['outsider_token']}"},
    )
    assert outsider_resp.status_code == 403

    viewer_resp = http_client.get(
        f"/api/boards/{seed_board['board_id']}",
        headers={"Authorization": f"Bearer {seed_board['viewer_token']}"},
    )
    assert viewer_resp.status_code == 200
    assert viewer_resp.get_json()["currentUserRole"] == "Viewer"

    viewer_create_card = http_client.post(
        f"/api/lists/{seed_board['list1_id']}/cards",
        json={"title": "Blocked Card"},
        headers={"Authorization": f"Bearer {seed_board['viewer_token']}"},
    )
    assert viewer_create_card.status_code == 403

    revoke_attempt = http_client.delete(
        f"/api/workspaces/{seed_board['workspace_id']}/members/{seed_board['member_id']}",
        headers={"Authorization": f"Bearer {seed_board['viewer_token']}"},
    )
    assert revoke_attempt.status_code == 403


def test_immediate_revocation_disconnects_live_member(seed_board):
    member_client = socketio.test_client(app, auth={"token": seed_board["member_token"]})
    assert member_client.is_connected()
    member_client.get_received()

    http_client = app.test_client()
    resp = http_client.delete(
        f"/api/workspaces/{seed_board['workspace_id']}/members/{seed_board['member_id']}",
        headers={"Authorization": f"Bearer {seed_board['owner_token']}"},
    )
    assert resp.status_code == 200

    # Live socket is immediately disconnected and queued the revocation event
    assert not member_client.is_connected()
    assert any(
        pkt.get("name") == "workspace_access_revoked"
        for pkt in member_client.queue
    )

    # Even if the removed user reconnects with their existing JWT, mutations are blocked
    reconnected = socketio.test_client(app, auth={"token": seed_board["member_token"]})
    assert reconnected.is_connected()
    reconnected.emit(
        "card_update",
        {"cardId": seed_board["card_id"], "title": "After Removal", "version": 1},
    )
    assert any(e["name"] == "unauthorized_action" for e in reconnected.get_received())
    reconnected.disconnect()


def test_notifications_for_mention_assignment_and_due_soon(seed_board):
    member_client = socketio.test_client(app, auth={"token": seed_board["member_token"]})
    owner_client = socketio.test_client(app, auth={"token": seed_board["owner_token"]})
    assert member_client.is_connected() and owner_client.is_connected()
    member_client.get_received()

    # 1. Assignment + <24h due date notifications
    soon_iso = (datetime.now(timezone.utc) + timedelta(hours=6)).isoformat()
    owner_client.emit(
        "card_update",
        {
            "cardId": seed_board["card_id"],
            "assigneeId": seed_board["member_id"],
            "dueDate": soon_iso,
            "version": 1,
        },
    )

    member_events = member_client.get_received()
    notif_types = [
        e["args"][0]["type"] for e in member_events if e["name"] == "new_notification"
    ]
    assert "assignment" in notif_types
    assert "due_soon" in notif_types

    # 2. @mention in comment triggers notification
    http_client = app.test_client()
    comment_resp = http_client.post(
        f"/api/cards/{seed_board['card_id']}/comments",
        json={"body": "Hey @member please review this ASAP"},
        headers={"Authorization": f"Bearer {seed_board['owner_token']}"},
    )
    assert comment_resp.status_code == 201

    mention_events = member_client.get_received()
    assert any(
        e["name"] == "new_notification" and e["args"][0]["type"] == "mention"
        for e in mention_events
    )

    with app.app_context():
        count = db.session.query(Notification).filter_by(user_id=seed_board["member_id"]).count()
        assert count == 3

    member_client.disconnect()
    owner_client.disconnect()
