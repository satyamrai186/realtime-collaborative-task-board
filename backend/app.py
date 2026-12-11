import math
import os
import re
import threading
from datetime import datetime, timedelta, timezone
from functools import wraps

import jwt
from flask import Flask, g, jsonify, request
from flask_cors import CORS
from flask_socketio import ConnectionRefusedError, SocketIO, disconnect, emit, join_room
from sqlalchemy import event, select, update
from sqlalchemy.engine import Engine
from werkzeug.security import check_password_hash, generate_password_hash

from models import (
    ActivityLog,
    Board,
    Card,
    Comment,
    List,
    Notification,
    User,
    Workspace,
    WorkspaceMember,
    WorkspaceRole,
    db,
)

raw_origins = os.environ.get("ALLOWED_ORIGINS", "http://localhost:5173,http://127.0.0.1:5173")
ALLOWED_ORIGINS = "*" if raw_origins.strip() == "*" else [o.strip() for o in raw_origins.split(",") if o.strip()]

db_uri = os.environ.get("DATABASE_URL", "sqlite:///taskboard.db")

app = Flask(__name__)
app.config["SECRET_KEY"] = os.environ.get(
    "SECRET_KEY", "dev-secret-key-change-in-production-at-least-32-bytes"
)
app.config["SQLALCHEMY_DATABASE_URI"] = db_uri
app.config["SQLALCHEMY_TRACK_MODIFICATIONS"] = False
if db_uri.startswith("sqlite"):
    app.config["SQLALCHEMY_ENGINE_OPTIONS"] = {"connect_args": {"timeout": 15}}

CORS(app, resources={r"/*": {"origins": ALLOWED_ORIGINS}})
db.init_app(app)

socketio = SocketIO(
    app,
    cors_allowed_origins=ALLOWED_ORIGINS,
    async_mode="threading",
)

JWT_SECRET = os.environ.get("JWT_SECRET_KEY", app.config["SECRET_KEY"])
JWT_ALGORITHM = "HS256"
EDITABLE_ROLES = {WorkspaceRole.OWNER, WorkspaceRole.ADMIN, WorkspaceRole.MEMBER}
MENTION_RE = re.compile(r"@([a-zA-Z0-9._-]+)")

session_lock = threading.Lock()
sid_to_user_id: dict[str, int] = {}
active_user_sids: dict[int, set[str]] = {}


@event.listens_for(Engine, "connect")
def configure_sqlite(dbapi_connection, _connection_record):
    if type(dbapi_connection).__module__.startswith("sqlite3"):
        cursor = dbapi_connection.cursor()
        cursor.execute("PRAGMA foreign_keys=ON")
        cursor.execute("PRAGMA journal_mode=WAL")
        cursor.execute("PRAGMA busy_timeout=15000")
        cursor.close()


with app.app_context():
    db.create_all()


# ---------------------------------------------------------------------------
# JWT & RBAC Helpers
# ---------------------------------------------------------------------------
def create_access_token(user: User) -> str:
    now = datetime.now(timezone.utc)
    payload = {
        "sub": str(user.id),
        "email": user.email,
        "iat": now,
        "exp": now + timedelta(hours=24),
    }
    return jwt.encode(payload, JWT_SECRET, algorithm=JWT_ALGORITHM)


def decode_access_token(token: str | None) -> User | None:
    if not token:
        return None
    try:
        payload = jwt.decode(token, JWT_SECRET, algorithms=[JWT_ALGORITHM])
        user_id = int(payload["sub"])
    except (jwt.InvalidTokenError, KeyError, TypeError, ValueError):
        return None
    return db.session.get(User, user_id)


def require_auth(fn):
    @wraps(fn)
    def wrapper(*args, **kwargs):
        auth_header = request.headers.get("Authorization", "")
        token = auth_header[7:].strip() if auth_header.startswith("Bearer ") else None
        user = decode_access_token(token)
        if user is None:
            return jsonify({"error": "Invalid or missing token"}), 401
        g.current_user = user
        return fn(*args, **kwargs)

    return wrapper


def get_workspace_role(user_id: int, workspace_id: int) -> WorkspaceRole | None:
    return db.session.scalar(
        select(WorkspaceMember.role).where(
            WorkspaceMember.user_id == user_id,
            WorkspaceMember.workspace_id == workspace_id,
        )
    )


def create_and_emit_notification(
    user_id: int, card_id: int | None, notif_type: str, message: str
) -> None:
    notif = Notification(
        user_id=user_id,
        card_id=card_id,
        type=notif_type,
        message=message[:255],
    )
    db.session.add(notif)
    db.session.commit()
    socketio.emit("new_notification", notif.to_dict(), to=f"user_{user_id}")


def classify_card_action(prev_state: dict, updates: dict) -> str:
    if "list_id" in updates and updates["list_id"] != prev_state.get("listId"):
        return "moved_card"
    if "position" in updates and updates["position"] != prev_state.get("position"):
        return "reordered_card"
    if "description" in updates:
        return "edited_description"
    return "edited_card"


def parse_iso_datetime(value: str) -> datetime:
    normalized = value.replace("Z", "+00:00") if value.endswith("Z") else value
    dt = datetime.fromisoformat(normalized)
    return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)


def seed_demo_data() -> None:
    """Seed initial demo accounts and a starter Kanban board if DB is empty."""
    with app.app_context():
        if db.session.scalar(select(User.id).limit(1)) is not None:
            return

        owner = User(email="owner@taskboard.test", password_hash=generate_password_hash("OwnerPass123!"))
        admin = User(email="admin@taskboard.test", password_hash=generate_password_hash("AdminPass123!"))
        member = User(email="member@taskboard.test", password_hash=generate_password_hash("MemberPass123!"))
        viewer = User(email="viewer@taskboard.test", password_hash=generate_password_hash("ViewerPass123!"))
        db.session.add_all([owner, admin, member, viewer])
        db.session.flush()

        ws = Workspace(name="Engineering Workspace")
        db.session.add(ws)
        db.session.flush()

        db.session.add_all([
            WorkspaceMember(user_id=owner.id, workspace_id=ws.id, role=WorkspaceRole.OWNER),
            WorkspaceMember(user_id=admin.id, workspace_id=ws.id, role=WorkspaceRole.ADMIN),
            WorkspaceMember(user_id=member.id, workspace_id=ws.id, role=WorkspaceRole.MEMBER),
            WorkspaceMember(user_id=viewer.id, workspace_id=ws.id, role=WorkspaceRole.VIEWER),
        ])

        board = Board(title="Product Launch Roadmap", workspace_id=ws.id)
        db.session.add(board)
        db.session.flush()

        todo = List(title="To Do", board_id=board.id, position=1024.0)
        in_prog = List(title="In Progress", board_id=board.id, position=2048.0)
        done = List(title="Done", board_id=board.id, position=3072.0)
        db.session.add_all([todo, in_prog, done])
        db.session.flush()

        now = datetime.now(timezone.utc)
        cards = [
            Card(
                title="Configure Render PostgreSQL",
                description="Bind DATABASE_URL and verify Alembic/SQLAlchemy tables.",
                list_id=todo.id,
                position=1024.0,
                version=1,
                assignee_id=member.id,
                labels=["Backend", "Infra"],
                due_date=now + timedelta(days=2),
            ),
            Card(
                title="Audit Viewer RBAC enforcement",
                description="Verify manual WebSocket card_update emits are rejected.",
                list_id=todo.id,
                position=2048.0,
                version=1,
                assignee_id=admin.id,
                labels=["Security", "Urgent"],
                due_date=now + timedelta(hours=12),
            ),
            Card(
                title="Polish Trello Drag & Drop UI",
                description="Test fractional midpoint calculations across columns.",
                list_id=in_prog.id,
                position=1024.0,
                version=1,
                assignee_id=owner.id,
                labels=["Frontend"],
                due_date=now - timedelta(hours=6),
            ),
            Card(
                title="Verify WebSocket Ping-Pong",
                description="Initial Day 1 socket connectivity verified across tabs.",
                list_id=done.id,
                position=1024.0,
                version=1,
                assignee_id=member.id,
                labels=["Realtime"],
                due_date=None,
            ),
        ]
        db.session.add_all(cards)
        db.session.commit()


# ---------------------------------------------------------------------------
# Health & Auth Endpoints
# ---------------------------------------------------------------------------
@app.get("/health")
def health_check():
    return jsonify({"status": "ok"})


@app.post("/api/auth/signup")
def signup():
    data = request.get_json(silent=True) or {}
    email = (data.get("email") or "").strip().lower()
    password = data.get("password") or ""

    if not email or "@" not in email or len(password) < 6:
        return jsonify({"error": "Valid email and password (min 6 chars) required"}), 400

    if db.session.scalar(select(User).where(User.email == email)):
        return jsonify({"error": "Email already registered"}), 409

    user = User(email=email, password_hash=generate_password_hash(password))
    db.session.add(user)
    db.session.commit()

    return jsonify({
        "token": create_access_token(user),
        "user": {"id": user.id, "email": user.email},
    }), 201


@app.post("/api/auth/login")
def login():
    data = request.get_json(silent=True) or {}
    email = (data.get("email") or "").strip().lower()
    password = data.get("password") or ""

    user = db.session.scalar(select(User).where(User.email == email))
    if user is None or not check_password_hash(user.password_hash, password):
        return jsonify({"error": "Invalid email or password"}), 401

    return jsonify({
        "token": create_access_token(user),
        "user": {"id": user.id, "email": user.email},
    }), 200


@app.get("/api/auth/me")
@require_auth
def get_me():
    memberships = db.session.scalars(
        select(WorkspaceMember).where(WorkspaceMember.user_id == g.current_user.id)
    ).all()

    workspaces_payload = []
    for m in memberships:
        ws = m.workspace
        workspaces_payload.append({
            "id": ws.id,
            "name": ws.name,
            "role": m.role.value,
            "boards": [{"id": b.id, "title": b.title} for b in ws.boards],
        })

    return jsonify({
        "user": {"id": g.current_user.id, "email": g.current_user.email},
        "workspaces": workspaces_payload,
    })


# ---------------------------------------------------------------------------
# Workspace & Member Management (with Immediate Socket Revocation)
# ---------------------------------------------------------------------------
@app.post("/api/workspaces")
@require_auth
def create_workspace():
    data = request.get_json(silent=True) or {}
    name = (data.get("name") or "New Workspace").strip()
    template = data.get("template")

    ws = Workspace(name=name)
    db.session.add(ws)
    db.session.flush()

    db.session.add(WorkspaceMember(user_id=g.current_user.id, workspace_id=ws.id, role=WorkspaceRole.OWNER))
    board = Board(title=f"{name} Board", workspace_id=ws.id)
    db.session.add(board)
    db.session.flush()

    lists = [
        List(title="To Do", board_id=board.id, position=1024.0),
        List(title="In Progress", board_id=board.id, position=2048.0),
        List(title="Done", board_id=board.id, position=3072.0),
    ]
    db.session.add_all(lists)
    db.session.flush()

    if template == "starter":
        now = datetime.now(timezone.utc)
        cards = [
            Card(
                title="Drag cards across columns",
                description="Try moving this card to In Progress and watch real-time sync.",
                list_id=lists[0].id,
                position=1024.0,
                version=1,
                assignee_id=g.current_user.id,
                labels=["Feature", "Frontend"],
                due_date=now + timedelta(days=3),
            ),
            Card(
                title="Invite teammates via Members",
                description="Add Member or Viewer accounts to test permissions & live revocation.",
                list_id=lists[0].id,
                position=2048.0,
                version=1,
                labels=["Security", "Urgent"],
                due_date=now + timedelta(hours=12),
            ),
            Card(
                title="Test offline queue & undo",
                description="Toggle Offline in DevTools Network tab, drag a card, then reconnect.",
                list_id=lists[1].id,
                position=1024.0,
                version=1,
                assignee_id=g.current_user.id,
                labels=["Realtime"],
            ),
            Card(
                title="Workspace initialized",
                description="Your collaborative Kanban board is ready.",
                list_id=lists[2].id,
                position=1024.0,
                version=1,
                labels=["Backend"],
            ),
        ]
    else:
        cards = [
            Card(title=f"Load Card {i}", list_id=lists[0].id, position=float(i * 1024), version=1)
            for i in range(1, 6)
        ]

    db.session.add_all(cards)
    db.session.commit()

    return jsonify({"workspaceId": ws.id, "boardId": board.id, "cardIds": [c.id for c in cards]}), 201


@app.get("/api/workspaces/<int:workspace_id>/members")
@require_auth
def list_workspace_members(workspace_id: int):
    if get_workspace_role(g.current_user.id, workspace_id) is None:
        return jsonify({"error": "Forbidden"}), 403

    rows = db.session.scalars(
        select(WorkspaceMember).where(WorkspaceMember.workspace_id == workspace_id)
    ).all()
    return jsonify({
        "members": [
            {"userId": r.user_id, "email": r.user.email, "role": r.role.value}
            for r in rows
        ]
    })


@app.post("/api/workspaces/<int:workspace_id>/members")
@require_auth
def add_or_update_workspace_member(workspace_id: int):
    actor_role = get_workspace_role(g.current_user.id, workspace_id)
    if actor_role not in {WorkspaceRole.OWNER, WorkspaceRole.ADMIN}:
        return jsonify({"error": "Only Owners and Admins can manage members"}), 403

    data = request.get_json(silent=True) or {}
    email = (data.get("email") or "").strip().lower()
    raw_role = data.get("role", "Member")
    try:
        target_role = WorkspaceRole(raw_role)
    except ValueError:
        return jsonify({"error": "Invalid role"}), 400

    if target_role == WorkspaceRole.OWNER and actor_role != WorkspaceRole.OWNER:
        return jsonify({"error": "Only Owners can assign Owner role"}), 403

    user = db.session.scalar(select(User).where(User.email == email))
    if user is None:
        return jsonify({"error": "User not found"}), 404

    existing = db.session.scalar(
        select(WorkspaceMember).where(
            WorkspaceMember.workspace_id == workspace_id,
            WorkspaceMember.user_id == user.id,
        )
    )
    if existing:
        if existing.role == WorkspaceRole.OWNER and actor_role != WorkspaceRole.OWNER:
            return jsonify({"error": "Admins cannot modify an Owner"}), 403
        existing.role = target_role
    else:
        db.session.add(WorkspaceMember(user_id=user.id, workspace_id=workspace_id, role=target_role))
    db.session.commit()

    return jsonify({"userId": user.id, "email": user.email, "role": target_role.value}), 201


def remove_member_and_disconnect(workspace_id: int, target_user_id: int) -> bool:
    membership = db.session.scalar(
        select(WorkspaceMember).where(
            WorkspaceMember.workspace_id == workspace_id,
            WorkspaceMember.user_id == target_user_id,
        )
    )
    if membership is None:
        return False

    db.session.delete(membership)
    db.session.commit()

    with session_lock:
        target_sids = list(active_user_sids.get(target_user_id, set()))

    for sid in target_sids:
        socketio.emit(
            "workspace_access_revoked",
            {
                "workspaceId": workspace_id,
                "message": "Your access to this workspace has been revoked.",
            },
            to=sid,
            namespace="/",
        )
        disconnect(sid=sid, namespace="/")

    return True


@app.delete("/api/workspaces/<int:workspace_id>/members/<int:target_user_id>")
@require_auth
def remove_workspace_member(workspace_id: int, target_user_id: int):
    actor_role = get_workspace_role(g.current_user.id, workspace_id)
    if actor_role not in {WorkspaceRole.OWNER, WorkspaceRole.ADMIN}:
        return jsonify({"error": "Only Owners and Admins can remove members"}), 403

    target_role = get_workspace_role(target_user_id, workspace_id)
    if target_role is None:
        return jsonify({"error": "Member not found"}), 404
    if target_role == WorkspaceRole.OWNER and actor_role != WorkspaceRole.OWNER:
        return jsonify({"error": "Admins cannot remove an Owner"}), 403

    remove_member_and_disconnect(workspace_id, target_user_id)
    return jsonify({"removedUserId": target_user_id, "workspaceId": workspace_id}), 200


# ---------------------------------------------------------------------------
# Board, Card, Comment, Activity & Notification HTTP Endpoints
# ---------------------------------------------------------------------------
@app.get("/api/boards/<int:board_id>")
@require_auth
def get_board(board_id: int):
    board = db.session.get(Board, board_id)
    if board is None:
        return jsonify({"error": "Board not found"}), 404

    role = get_workspace_role(g.current_user.id, board.workspace_id)
    if role is None:
        return jsonify({"error": "Forbidden: not a workspace member"}), 403

    members = db.session.scalars(
        select(WorkspaceMember).where(WorkspaceMember.workspace_id == board.workspace_id)
    ).all()

    return jsonify({
        "id": board.id,
        "title": board.title,
        "workspaceId": board.workspace_id,
        "currentUserRole": role.value,
        "members": [
            {"userId": m.user_id, "email": m.user.email, "role": m.role.value}
            for m in members
        ],
        "lists": [
            {
                "id": lst.id,
                "title": lst.title,
                "boardId": lst.board_id,
                "position": lst.position,
                "cards": [card.to_dict() for card in lst.cards],
            }
            for lst in board.lists
        ],
    })


@app.post("/api/lists/<int:list_id>/cards")
@require_auth
def create_card(list_id: int):
    task_list = db.session.get(List, list_id)
    if task_list is None:
        return jsonify({"error": "List not found"}), 404

    board = task_list.board
    role = get_workspace_role(g.current_user.id, board.workspace_id)
    if role is None or role not in EDITABLE_ROLES:
        return jsonify({"error": "Forbidden: Viewers cannot create cards"}), 403

    data = request.get_json(silent=True) or {}
    title = (data.get("title") or "").strip()
    if not title:
        return jsonify({"error": "Card title is required"}), 400

    max_pos = max((c.position for c in task_list.cards), default=0.0)
    card = Card(
        title=title,
        description=data.get("description"),
        list_id=list_id,
        position=max_pos + 1024.0,
        version=1,
        labels=data.get("labels") if isinstance(data.get("labels"), list) else [],
    )
    db.session.add(card)
    db.session.flush()

    card_dict = card.to_dict()
    log_entry = ActivityLog(
        board_id=board.id,
        card_id=card.id,
        user_id=g.current_user.id,
        action_type="created_card",
        previous_state=None,
        new_state=card_dict,
    )
    db.session.add(log_entry)
    db.session.commit()

    socketio.emit("board_sync", {
        "event": "board_sync",
        "sourceSid": None,
        "serverTimestamp": datetime.now(timezone.utc).isoformat(),
        "card": card_dict,
    })
    socketio.emit("activity_logged", log_entry.to_dict())

    return jsonify({"card": card_dict}), 201


@app.post("/api/boards/<int:board_id>/lists")
@require_auth
def create_list(board_id: int):
    board = db.session.get(Board, board_id)
    if board is None:
        return jsonify({"error": "Board not found"}), 404

    role = get_workspace_role(g.current_user.id, board.workspace_id)
    if role is None or role not in EDITABLE_ROLES:
        return jsonify({"error": "Forbidden: Viewers cannot add lists"}), 403

    title = ((request.get_json(silent=True) or {}).get("title") or "").strip()
    if not title:
        return jsonify({"error": "List title is required"}), 400

    max_pos = max((lst.position for lst in board.lists), default=0.0)
    new_list = List(title=title, board_id=board.id, position=max_pos + 1024.0)
    db.session.add(new_list)
    db.session.commit()

    list_dict = {
        "id": new_list.id,
        "title": new_list.title,
        "boardId": new_list.board_id,
        "position": new_list.position,
        "cards": [],
    }
    socketio.emit("list_created", {"boardId": board.id, "list": list_dict})
    return jsonify({"list": list_dict}), 201


@app.delete("/api/cards/<int:card_id>")
@require_auth
def delete_card(card_id: int):
    row = db.session.execute(
        select(Card, Board.workspace_id, Board.id)
        .join(List, Card.list_id == List.id)
        .join(Board, List.board_id == Board.id)
        .where(Card.id == card_id)
    ).first()
    if row is None:
        return jsonify({"error": "Card not found"}), 404

    card, workspace_id, board_id = row
    role = get_workspace_role(g.current_user.id, workspace_id)
    if role is None or role not in EDITABLE_ROLES:
        return jsonify({"error": "Forbidden: Viewers cannot delete cards"}), 403

    snapshot = card.to_dict()
    log_entry = ActivityLog(
        board_id=board_id,
        card_id=None,
        user_id=g.current_user.id,
        action_type="deleted_card",
        previous_state=snapshot,
        new_state=None,
        is_undone=True,
    )
    db.session.delete(card)
    db.session.add(log_entry)
    db.session.commit()

    socketio.emit("card_deleted", {"boardId": board_id, "cardId": card_id})
    socketio.emit("activity_logged", log_entry.to_dict())
    return jsonify({"deletedCardId": card_id}), 200


@app.get("/api/cards/<int:card_id>/comments")
@require_auth
def list_card_comments(card_id: int):
    row = db.session.execute(
        select(Card, Board.workspace_id)
        .join(List, Card.list_id == List.id)
        .join(Board, List.board_id == Board.id)
        .where(Card.id == card_id)
    ).first()
    if row is None:
        return jsonify({"error": "Card not found"}), 404

    card, workspace_id = row
    if get_workspace_role(g.current_user.id, workspace_id) is None:
        return jsonify({"error": "Forbidden"}), 403

    return jsonify({"comments": [c.to_dict() for c in card.comments]})


@app.post("/api/cards/<int:card_id>/comments")
@require_auth
def add_card_comment(card_id: int):
    row = db.session.execute(
        select(Card, Board.workspace_id, Board.id)
        .join(List, Card.list_id == List.id)
        .join(Board, List.board_id == Board.id)
        .where(Card.id == card_id)
    ).first()
    if row is None:
        return jsonify({"error": "Card not found"}), 404

    card, workspace_id, board_id = row
    role = get_workspace_role(g.current_user.id, workspace_id)
    if role is None or role not in EDITABLE_ROLES:
        return jsonify({"error": "Forbidden: Viewers cannot comment"}), 403

    body = ((request.get_json(silent=True) or {}).get("body") or "").strip()
    if not body:
        return jsonify({"error": "Comment body is required"}), 400

    comment = Comment(card_id=card.id, user_id=g.current_user.id, body=body)
    db.session.add(comment)
    log_entry = ActivityLog(
        board_id=board_id,
        card_id=card.id,
        user_id=g.current_user.id,
        action_type="commented_card",
        previous_state=card.to_dict(),
        new_state=card.to_dict(),
        is_undone=True,
    )
    db.session.add(log_entry)
    db.session.commit()

    comment_dict = comment.to_dict()
    socketio.emit("activity_logged", log_entry.to_dict())

    mentioned_handles = {m.lower() for m in MENTION_RE.findall(body)}
    if mentioned_handles:
        members = db.session.scalars(
            select(User)
            .join(WorkspaceMember, WorkspaceMember.user_id == User.id)
            .where(WorkspaceMember.workspace_id == workspace_id)
        ).all()
        for member in members:
            handle = member.email.split("@", 1)[0].lower()
            if handle in mentioned_handles and member.id != g.current_user.id:
                create_and_emit_notification(
                    member.id,
                    card.id,
                    "mention",
                    f"{g.current_user.email} mentioned you on '{card.title}': {body[:80]}",
                )

    return jsonify({"comment": comment_dict}), 201


@app.get("/api/boards/<int:board_id>/activity")
@require_auth
def get_board_activity(board_id: int):
    board = db.session.get(Board, board_id)
    if board is None:
        return jsonify({"error": "Board not found"}), 404

    if get_workspace_role(g.current_user.id, board.workspace_id) is None:
        return jsonify({"error": "Forbidden"}), 403

    stmt = select(ActivityLog).where(ActivityLog.board_id == board_id)
    card_id = request.args.get("cardId", type=int)
    if card_id is not None:
        stmt = stmt.where(ActivityLog.card_id == card_id)

    logs = db.session.scalars(
        stmt.order_by(ActivityLog.created_at.desc(), ActivityLog.id.desc()).limit(50)
    ).all()
    return jsonify({"activities": [entry.to_dict() for entry in logs]})


@app.get("/api/notifications")
@require_auth
def list_notifications():
    items = db.session.scalars(
        select(Notification)
        .where(Notification.user_id == g.current_user.id)
        .order_by(Notification.created_at.desc(), Notification.id.desc())
        .limit(20)
    ).all()
    return jsonify({"notifications": [n.to_dict() for n in items]})


@app.patch("/api/notifications/<int:notif_id>/read")
@require_auth
def mark_notification_read(notif_id: int):
    notif = db.session.get(Notification, notif_id)
    if notif is None or notif.user_id != g.current_user.id:
        return jsonify({"error": "Not found"}), 404
    notif.is_read = True
    db.session.commit()
    return jsonify(notif.to_dict())


@app.patch("/api/notifications/read-all")
@require_auth
def mark_all_notifications_read():
    db.session.execute(
        update(Notification)
        .where(Notification.user_id == g.current_user.id, Notification.is_read.is_(False))
        .values(is_read=True)
    )
    db.session.commit()
    return jsonify({"ok": True})


# ---------------------------------------------------------------------------
# SocketIO JWT Auth Middleware & Handlers
# ---------------------------------------------------------------------------
@socketio.on("connect")
def handle_connect(auth=None):
    token = auth.get("token") if isinstance(auth, dict) else None
    user = decode_access_token(token)
    if user is None:
        raise ConnectionRefusedError("Unauthorized: invalid or missing JWT")

    with session_lock:
        sid_to_user_id[request.sid] = user.id
        active_user_sids.setdefault(user.id, set()).add(request.sid)

    join_room(f"user_{user.id}")


@socketio.on("disconnect")
def handle_disconnect():
    with session_lock:
        user_id = sid_to_user_id.pop(request.sid, None)
        if user_id is not None and user_id in active_user_sids:
            active_user_sids[user_id].discard(request.sid)
            if not active_user_sids[user_id]:
                active_user_sids.pop(user_id, None)


def socket_auth_required(fn):
    @wraps(fn)
    def wrapper(*args, **kwargs):
        with session_lock:
            user_id = sid_to_user_id.get(request.sid)
        user = db.session.get(User, user_id) if user_id is not None else None
        if user is None:
            emit("unauthorized_action", {"reason": "unauthenticated", "message": "Session expired."})
            disconnect()
            return
        g.socket_user = user
        return fn(*args, **kwargs)

    return wrapper


@socketio.on("card_update")
@socket_auth_required
def handle_card_update(data):
    if not isinstance(data, dict):
        emit("card_update_rejected", {"reason": "invalid_payload", "message": "Payload must be an object."})
        return

    card_id = data.get("cardId")
    incoming_version = data.get("version")

    if not isinstance(card_id, int) or isinstance(card_id, bool):
        emit("card_update_rejected", {"reason": "invalid_payload", "message": "Valid integer 'cardId' is required."})
        return

    if not isinstance(incoming_version, int) or isinstance(incoming_version, bool):
        emit("card_update_rejected", {"reason": "invalid_payload", "cardId": card_id, "message": "Valid integer 'version' is required."})
        return

    row = db.session.execute(
        select(Card, Board.workspace_id, List.board_id)
        .join(List, Card.list_id == List.id)
        .join(Board, List.board_id == Board.id)
        .where(Card.id == card_id)
    ).first()

    if row is None:
        emit("card_update_rejected", {"reason": "card_not_found", "cardId": card_id, "message": "Card not found.", "latestCard": None})
        return

    card, workspace_id, source_board_id = row

    role = get_workspace_role(g.socket_user.id, workspace_id)
    if role is None or role not in EDITABLE_ROLES:
        emit(
            "unauthorized_action",
            {
                "reason": "insufficient_role",
                "role": role.value if role else None,
                "cardId": card_id,
                "message": "Viewers and non-members cannot modify cards.",
                "latestCard": card.to_dict(),
            },
        )
        return

    updates: dict = {}

    if "title" in data:
        title = data["title"]
        if not isinstance(title, str) or not title.strip():
            emit("card_update_rejected", {"reason": "invalid_payload", "cardId": card_id, "message": "Card title cannot be empty."})
            return
        updates["title"] = title.strip()

    if "description" in data:
        description = data["description"]
        if description is not None and not isinstance(description, str):
            emit("card_update_rejected", {"reason": "invalid_payload", "cardId": card_id, "message": "Description must be text or null."})
            return
        updates["description"] = description

    if "listId" in data:
        new_list_id = data["listId"]
        if not isinstance(new_list_id, int) or isinstance(new_list_id, bool):
            emit("card_update_rejected", {"reason": "invalid_payload", "cardId": card_id, "message": "Valid integer 'listId' is required."})
            return
        target_board_id = db.session.scalar(select(List.board_id).where(List.id == new_list_id))
        if target_board_id is None:
            emit("card_update_rejected", {"reason": "invalid_list", "cardId": card_id, "message": f"Target list {new_list_id} does not exist."})
            return
        if target_board_id != source_board_id:
            emit("unauthorized_action", {"reason": "cross_board_denied", "cardId": card_id, "message": "Cannot move card to a different board.", "latestCard": card.to_dict()})
            return
        updates["list_id"] = new_list_id

    if "position" in data:
        position = data["position"]
        if not isinstance(position, (int, float)) or isinstance(position, bool) or not math.isfinite(position):
            emit("card_update_rejected", {"reason": "invalid_payload", "cardId": card_id, "message": "Position must be a finite number."})
            return
        updates["position"] = float(position)

    if "assigneeId" in data:
        assignee_id = data["assigneeId"]
        if assignee_id is not None:
            if not isinstance(assignee_id, int) or isinstance(assignee_id, bool):
                emit("card_update_rejected", {"reason": "invalid_payload", "cardId": card_id, "message": "Invalid 'assigneeId'."})
                return
            if get_workspace_role(assignee_id, workspace_id) is None:
                emit("card_update_rejected", {"reason": "invalid_payload", "cardId": card_id, "message": "Assignee is not in this workspace."})
                return
        updates["assignee_id"] = assignee_id

    if "labels" in data:
        labels = data["labels"]
        if not isinstance(labels, list) or not all(isinstance(x, str) for x in labels):
            emit("card_update_rejected", {"reason": "invalid_payload", "cardId": card_id, "message": "Labels must be a list of strings."})
            return
        updates["labels"] = [x.strip() for x in labels if x.strip()]

    if "dueDate" in data:
        raw_due = data["dueDate"]
        if raw_due is None or raw_due == "":
            updates["due_date"] = None
        elif isinstance(raw_due, str):
            try:
                updates["due_date"] = parse_iso_datetime(raw_due)
            except ValueError:
                emit("card_update_rejected", {"reason": "invalid_payload", "cardId": card_id, "message": "Invalid ISO dueDate."})
                return
        else:
            emit("card_update_rejected", {"reason": "invalid_payload", "cardId": card_id, "message": "Invalid dueDate format."})
            return

    if not updates:
        emit("card_update_rejected", {"reason": "no_changes", "cardId": card_id, "message": "No updatable fields were provided."})
        return

    try:
        prev_snapshot = card.to_dict()

        stmt = (
            update(Card)
            .where(Card.id == card_id, Card.version == incoming_version)
            .values(**updates, version=Card.version + 1)
        )
        result = db.session.execute(stmt)

        if result.rowcount == 0:
            db.session.rollback()
            db.session.expire_all()
            latest_card = db.session.get(Card, card_id)
            if latest_card is None:
                emit("card_update_rejected", {"reason": "card_not_found", "cardId": card_id, "message": "Card no longer exists.", "latestCard": None})
                return

            emit(
                "card_update_rejected",
                {
                    "reason": "version_conflict",
                    "cardId": card_id,
                    "expectedVersion": incoming_version,
                    "currentVersion": latest_card.version,
                    "message": "Card was modified by another collaborator.",
                    "latestCard": latest_card.to_dict(),
                },
            )
            return

        db.session.flush()
        db.session.expire_all()
        updated_card = db.session.get(Card, card_id)
        new_snapshot = updated_card.to_dict()

        log_entry = ActivityLog(
            board_id=source_board_id,
            card_id=card_id,
            user_id=g.socket_user.id,
            action_type=classify_card_action(prev_snapshot, updates),
            previous_state=prev_snapshot,
            new_state=new_snapshot,
        )
        db.session.add(log_entry)
        db.session.commit()
        log_dict = log_entry.to_dict()

        socketio.emit(
            "board_sync",
            {
                "event": "board_sync",
                "sourceSid": request.sid,
                "serverTimestamp": datetime.now(timezone.utc).isoformat(),
                "card": new_snapshot,
            },
        )
        socketio.emit("activity_logged", log_dict)

        # Notifications: Assignment or Due < 24h
        new_assignee_id = new_snapshot.get("assigneeId")
        if (
            "assignee_id" in updates
            and new_assignee_id is not None
            and new_assignee_id != prev_snapshot.get("assigneeId")
            and new_assignee_id != g.socket_user.id
        ):
            create_and_emit_notification(
                new_assignee_id,
                card_id,
                "assignment",
                f"{g.socket_user.email} assigned you to '{new_snapshot['title']}'.",
            )

        if "due_date" in updates and updates["due_date"] is not None:
            due_utc = updates["due_date"]
            now_utc = datetime.now(timezone.utc)
            if now_utc <= due_utc <= now_utc + timedelta(hours=24):
                target_uid = new_assignee_id or g.socket_user.id
                create_and_emit_notification(
                    target_uid,
                    card_id,
                    "due_soon",
                    f"Card '{new_snapshot['title']}' is due within 24 hours.",
                )

    except Exception as exc:
        db.session.rollback()
        print(f"[SocketIO] Failed to update card {card_id}: {exc}")
        emit("card_update_rejected", {"reason": "server_error", "cardId": card_id, "message": "Server error while updating card."})


@socketio.on("undo_last_action")
@socket_auth_required
def handle_undo_last_action(data):
    board_id = data.get("boardId") if isinstance(data, dict) else None
    if not isinstance(board_id, int) or isinstance(board_id, bool):
        emit("undo_rejected", {"message": "Valid 'boardId' is required."})
        return

    board = db.session.get(Board, board_id)
    if board is None:
        emit("undo_rejected", {"message": "Board not found."})
        return

    role = get_workspace_role(g.socket_user.id, board.workspace_id)
    if role is None or role not in EDITABLE_ROLES:
        emit("unauthorized_action", {"reason": "insufficient_role", "message": "Viewers cannot undo changes."})
        return

    last_log = db.session.scalar(
        select(ActivityLog)
        .where(
            ActivityLog.board_id == board_id,
            ActivityLog.user_id == g.socket_user.id,
            ActivityLog.is_undone.is_(False),
        )
        .order_by(ActivityLog.id.desc())
        .limit(1)
    )

    if last_log is None or last_log.card_id is None or not last_log.previous_state or not last_log.new_state:
        emit("undo_rejected", {"message": "No undoable action found on this board."})
        return

    card = db.session.get(Card, last_log.card_id)
    if card is None:
        emit("undo_rejected", {"message": "Cannot undo: card no longer exists."})
        return

    expected_version = last_log.new_state.get("version")
    prev = last_log.previous_state

    if card.version != expected_version:
        emit(
            "undo_rejected",
            {
                "reason": "version_conflict",
                "cardId": card.id,
                "message": "Cannot undo: item has been modified by someone else.",
                "latestCard": card.to_dict(),
            },
        )
        return

    parsed_due_date = parse_iso_datetime(prev["dueDate"]) if prev.get("dueDate") else None

    try:
        current_snapshot = card.to_dict()

        stmt = (
            update(Card)
            .where(Card.id == card.id, Card.version == expected_version)
            .values(
                title=prev["title"],
                description=prev.get("description"),
                list_id=prev["listId"],
                position=prev["position"],
                assignee_id=prev.get("assigneeId"),
                labels=prev.get("labels", []),
                due_date=parsed_due_date,
                version=Card.version + 1,
            )
        )
        result = db.session.execute(stmt)

        if result.rowcount == 0:
            db.session.rollback()
            db.session.expire_all()
            latest = db.session.get(Card, card.id)
            emit(
                "undo_rejected",
                {
                    "reason": "version_conflict",
                    "cardId": card.id,
                    "message": "Cannot undo: item has been modified by someone else.",
                    "latestCard": latest.to_dict() if latest else None,
                },
            )
            return

        last_log.is_undone = True
        db.session.flush()
        db.session.expire_all()

        restored_card = db.session.get(Card, card.id)
        restored_snapshot = restored_card.to_dict()

        undo_audit = ActivityLog(
            board_id=board_id,
            card_id=card.id,
            user_id=g.socket_user.id,
            action_type="undid_action",
            previous_state=current_snapshot,
            new_state=restored_snapshot,
            is_undone=True,
        )
        db.session.add(undo_audit)
        db.session.commit()

        socketio.emit(
            "board_sync",
            {
                "event": "board_sync",
                "sourceSid": request.sid,
                "serverTimestamp": datetime.now(timezone.utc).isoformat(),
                "card": restored_snapshot,
            },
        )
        socketio.emit("activity_logged", undo_audit.to_dict())
        emit("undo_succeeded", {"cardId": card.id, "card": restored_snapshot})

    except Exception as exc:
        db.session.rollback()
        print(f"[SocketIO] Undo failed: {exc}")
        emit("undo_rejected", {"message": "Server error while attempting undo."})


if __name__ == "__main__":
    seed_demo_data()
    port = int(os.environ.get("PORT", "5000"))
    debug_mode = os.environ.get("FLASK_DEBUG", "1") == "1"
    socketio.run(
        app,
        host="0.0.0.0",
        port=port,
        debug=debug_mode,
        allow_unsafe_werkzeug=True,
    )
