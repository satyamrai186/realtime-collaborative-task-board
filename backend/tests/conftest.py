import os
import sys
import tempfile
from pathlib import Path

import pytest
from werkzeug.security import generate_password_hash

BACKEND_DIR = Path(__file__).resolve().parent.parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

_TEST_DB_DIR = tempfile.TemporaryDirectory()
os.environ["DATABASE_URL"] = f"sqlite:///{Path(_TEST_DB_DIR.name) / 'pytest.db'}"

from app import (  # noqa: E402
    active_user_sids,
    app,
    create_access_token,
    sid_to_user_id,
    socketio,
)
from models import (  # noqa: E402
    Board,
    Card,
    List,
    User,
    Workspace,
    WorkspaceMember,
    WorkspaceRole,
    db,
)


@pytest.fixture(scope="session", autouse=True)
def cleanup_test_db():
    yield
    with app.app_context():
        db.session.remove()
        db.engine.dispose()
    _TEST_DB_DIR.cleanup()


@pytest.fixture(autouse=True)
def reset_database():
    app.config["TESTING"] = True
    with app.app_context():
        db.drop_all()
        db.create_all()
    sid_to_user_id.clear()
    active_user_sids.clear()
    yield
    with app.app_context():
        db.session.remove()
        db.drop_all()


@pytest.fixture
def seed_board():
    with app.app_context():
        owner = User(email="owner@test.com", password_hash=generate_password_hash("pass123"))
        member = User(email="member@test.com", password_hash=generate_password_hash("pass123"))
        viewer = User(email="viewer@test.com", password_hash=generate_password_hash("pass123"))
        outsider = User(email="outsider@test.com", password_hash=generate_password_hash("pass123"))
        db.session.add_all([owner, member, viewer, outsider])
        db.session.flush()

        ws = Workspace(name="Test Workspace")
        db.session.add(ws)
        db.session.flush()

        db.session.add_all([
            WorkspaceMember(user_id=owner.id, workspace_id=ws.id, role=WorkspaceRole.OWNER),
            WorkspaceMember(user_id=member.id, workspace_id=ws.id, role=WorkspaceRole.MEMBER),
            WorkspaceMember(user_id=viewer.id, workspace_id=ws.id, role=WorkspaceRole.VIEWER),
        ])

        board = Board(title="Sprint Board", workspace_id=ws.id)
        db.session.add(board)
        db.session.flush()

        list1 = List(title="To Do", board_id=board.id, position=1024.0)
        list2 = List(title="In Progress", board_id=board.id, position=2048.0)
        list3 = List(title="Done", board_id=board.id, position=3072.0)
        db.session.add_all([list1, list2, list3])
        db.session.flush()

        card = Card(
            title="Initial Card",
            description="Original description",
            list_id=list1.id,
            position=1024.0,
            version=1,
        )
        db.session.add(card)
        db.session.commit()

        return {
            "workspace_id": ws.id,
            "board_id": board.id,
            "list1_id": list1.id,
            "list2_id": list2.id,
            "list3_id": list3.id,
            "card_id": card.id,
            "owner_id": owner.id,
            "member_id": member.id,
            "viewer_id": viewer.id,
            "owner_token": create_access_token(owner),
            "member_token": create_access_token(member),
            "viewer_token": create_access_token(viewer),
            "outsider_token": create_access_token(outsider),
        }


__all__ = ["socketio"]
