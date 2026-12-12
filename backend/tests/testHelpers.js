import bcrypt from "bcryptjs";
import mongoose from "mongoose";
import { io as ioClient } from "socket.io-client";
import { createAccessToken, createApp } from "../src/app.js";
import { connectDB, disconnectDB } from "../src/db.js";
import {
  Board,
  Card,
  List,
  User,
  Workspace,
  WorkspaceMember,
} from "../src/models.js";

export async function startTestServer() {
  await connectDB();
  const { app, httpServer, io } = createApp();
  await new Promise((resolve) => httpServer.listen(0, "127.0.0.1", resolve));
  const addr = httpServer.address();
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  return { app, httpServer, io, baseUrl };
}

export async function stopTestServer(httpServer, io) {
  await new Promise((resolve) => io.close(resolve));
  if (httpServer.listening) {
    await new Promise((resolve) => httpServer.close(resolve));
  }
  await disconnectDB();
}

export async function resetCollections() {
  const collections = Object.values(mongoose.connection.collections);
  await Promise.all(collections.map((c) => c.deleteMany({})));
}

export async function seedTestBoard() {
  const passwordHash = await bcrypt.hash("pass123", 10);
  const [owner, member, viewer, outsider] = await User.create([
    { email: "owner@test.com", passwordHash },
    { email: "member@test.com", passwordHash },
    { email: "viewer@test.com", passwordHash },
    { email: "outsider@test.com", passwordHash },
  ]);

  const ws = await Workspace.create({ name: "Test Workspace" });
  await WorkspaceMember.create([
    { userId: owner._id, workspaceId: ws._id, role: "Owner" },
    { userId: member._id, workspaceId: ws._id, role: "Member" },
    { userId: viewer._id, workspaceId: ws._id, role: "Viewer" },
  ]);

  const board = await Board.create({ title: "Sprint Board", workspaceId: ws._id });
  const [list1, list2, list3] = await List.create([
    { title: "To Do", boardId: board._id, position: 1024 },
    { title: "In Progress", boardId: board._id, position: 2048 },
    { title: "Done", boardId: board._id, position: 3072 },
  ]);

  const card = await Card.create({
    title: "Initial Card",
    description: "Original description",
    listId: list1._id,
    position: 1024,
    version: 1,
  });

  return {
    workspaceId: String(ws._id),
    boardId: String(board._id),
    list1Id: String(list1._id),
    list2Id: String(list2._id),
    list3Id: String(list3._id),
    cardId: String(card._id),
    ownerId: String(owner._id),
    memberId: String(member._id),
    viewerId: String(viewer._id),
    outsiderId: String(outsider._id),
    ownerToken: createAccessToken(owner),
    memberToken: createAccessToken(member),
    viewerToken: createAccessToken(viewer),
    outsiderToken: createAccessToken(outsider),
  };
}

export function connectSocket(baseUrl, token) {
  return new Promise((resolve, reject) => {
    const client = ioClient(baseUrl, {
      auth: { token },
      transports: ["websocket"],
      reconnection: false,
    });
    client.once("connect", () => resolve(client));
    client.once("connect_error", (err) => {
      client.close();
      reject(err);
    });
  });
}

export function waitForEvent(client, eventName, timeoutMs = 3000, predicate = null) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      client.off(eventName, onEvent);
      reject(new Error(`Timed out waiting for event '${eventName}'`));
    }, timeoutMs);

    function onEvent(payload) {
      if (predicate && !predicate(payload)) return;
      clearTimeout(timer);
      client.off(eventName, onEvent);
      resolve(payload);
    }

    client.on(eventName, onEvent);
  });
}
