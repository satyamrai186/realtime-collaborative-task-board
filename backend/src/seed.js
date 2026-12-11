import bcrypt from "bcryptjs";
import { Board, Card, List, User, Workspace, WorkspaceMember } from "./models.js";

export async function seedDemoData() {
  const existingCount = await User.countDocuments();
  if (existingCount > 0) return;

  const [owner, admin, member, viewer] = await User.create([
    { email: "owner@taskboard.test", passwordHash: await bcrypt.hash("OwnerPass123!", 10) },
    { email: "admin@taskboard.test", passwordHash: await bcrypt.hash("AdminPass123!", 10) },
    { email: "member@taskboard.test", passwordHash: await bcrypt.hash("MemberPass123!", 10) },
    { email: "viewer@taskboard.test", passwordHash: await bcrypt.hash("ViewerPass123!", 10) },
  ]);

  const ws = await Workspace.create({ name: "Engineering Workspace" });

  await WorkspaceMember.create([
    { userId: owner._id, workspaceId: ws._id, role: "Owner" },
    { userId: admin._id, workspaceId: ws._id, role: "Admin" },
    { userId: member._id, workspaceId: ws._id, role: "Member" },
    { userId: viewer._id, workspaceId: ws._id, role: "Viewer" },
  ]);

  const board = await Board.create({
    title: "Product Launch Roadmap",
    workspaceId: ws._id,
  });

  const [todo, inProg, done] = await List.create([
    { title: "To Do", boardId: board._id, position: 1024 },
    { title: "In Progress", boardId: board._id, position: 2048 },
    { title: "Done", boardId: board._id, position: 3072 },
  ]);

  const now = Date.now();
  await Card.create([
    {
      title: "Configure MongoDB Atlas URI",
      description: "Bind MONGODB_URI in Render environment variables for persistence.",
      listId: todo._id,
      position: 1024,
      version: 1,
      assigneeId: member._id,
      labels: ["Backend", "Infra"],
      dueDate: new Date(now + 2 * 24 * 60 * 60 * 1000),
    },
    {
      title: "Audit Viewer RBAC enforcement",
      description: "Verify manual WebSocket card_update emits are rejected.",
      listId: todo._id,
      position: 2048,
      version: 1,
      assigneeId: admin._id,
      labels: ["Security", "Urgent"],
      dueDate: new Date(now + 12 * 60 * 60 * 1000),
    },
    {
      title: "Polish Trello Drag & Drop UI",
      description: "Test fractional midpoint calculations across columns.",
      listId: inProg._id,
      position: 1024,
      version: 1,
      assigneeId: owner._id,
      labels: ["Frontend"],
      dueDate: new Date(now - 6 * 60 * 60 * 1000),
    },
    {
      title: "Verify WebSocket Ping-Pong",
      description: "Initial Day 1 socket connectivity verified across tabs.",
      listId: done._id,
      position: 1024,
      version: 1,
      assigneeId: member._id,
      labels: ["Realtime"],
      dueDate: null,
    },
  ]);
}
