import request from "supertest";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ActivityLog, Card } from "../src/models.js";
import {
  connectSocket,
  resetCollections,
  seedTestBoard,
  startTestServer,
  stopTestServer,
} from "./testHelpers.js";

const VALID_PROJECT_PAYLOAD = {
  projectName: "College Management System",
  projectDescription:
    "Build a full-stack college portal for student attendance, courses, grades, and admin reporting.",
  projectType: "College Project",
  teamSize: "4-6 members",
  projectDuration: "1 month",
};

describe("AI Task Generator API & Board Persistence", () => {
  let ctx;
  const origEnv = { ...process.env };

  beforeAll(async () => {
    ctx = await startTestServer();
  }, 60000);

  afterAll(async () => {
    process.env = origEnv;
    await stopTestServer(ctx.httpServer, ctx.io);
  });

  beforeEach(async () => {
    await resetCollections();
    delete process.env.GEMINI_API_KEY;
    delete process.env.OPENAI_API_KEY;
    delete process.env.AI_API_KEY;
    delete process.env.AI_PROVIDER;
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("blocks unauthenticated, outsider, and Viewer users from generating or committing AI tasks", async () => {
    const seed = await seedTestBoard();

    const unauth = await request(ctx.app)
      .post(`/api/boards/${seed.boardId}/ai/generate-tasks`)
      .send(VALID_PROJECT_PAYLOAD);
    expect(unauth.status).toBe(401);

    const outsider = await request(ctx.app)
      .post(`/api/boards/${seed.boardId}/ai/generate-tasks`)
      .set("Authorization", `Bearer ${seed.outsiderToken}`)
      .send(VALID_PROJECT_PAYLOAD);
    expect(outsider.status).toBe(403);

    const viewerGen = await request(ctx.app)
      .post(`/api/boards/${seed.boardId}/ai/generate-tasks`)
      .set("Authorization", `Bearer ${seed.viewerToken}`)
      .send(VALID_PROJECT_PAYLOAD);
    expect(viewerGen.status).toBe(403);

    const viewerCommit = await request(ctx.app)
      .post(`/api/boards/${seed.boardId}/ai/commit-tasks`)
      .set("Authorization", `Bearer ${seed.viewerToken}`)
      .send({ tasks: [{ title: "Bypass attempt" }] });
    expect(viewerCommit.status).toBe(403);
  });

  it("returns explicit 503 configuration error when no AI API key is configured (no fake fallback)", async () => {
    const seed = await seedTestBoard();

    const resp = await request(ctx.app)
      .post(`/api/boards/${seed.boardId}/ai/generate-tasks`)
      .set("Authorization", `Bearer ${seed.ownerToken}`)
      .send(VALID_PROJECT_PAYLOAD);

    expect(resp.status).toBe(503);
    expect(resp.body.code).toBe("AI_NOT_CONFIGURED");
    expect(resp.body.error).toMatch(/GEMINI_API_KEY|OPENAI_API_KEY/i);
  });

  it("validates project inputs strictly before invoking AI", async () => {
    const seed = await seedTestBoard();
    process.env.OPENAI_API_KEY = "sk-test-secret-never-leak";
    const fetchSpy = vi.spyOn(globalThis, "fetch");

    const resp = await request(ctx.app)
      .post(`/api/boards/${seed.boardId}/ai/generate-tasks`)
      .set("Authorization", `Bearer ${seed.memberToken}`)
      .send({
        projectName: "X",
        projectDescription: "short",
        projectType: "InvalidType",
        teamSize: "",
        projectDuration: "",
      });

    expect(resp.status).toBe(400);
    expect(resp.body.code).toBe("INVALID_INPUT");
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("generates structured tasks via configured AI API and never exposes API keys", async () => {
    const seed = await seedTestBoard();
    process.env.OPENAI_API_KEY = "sk-test-secret-never-leak";

    const aiJson = {
      tasks: [
        {
          title: "Requirement Analysis",
          description: "Gather academic workflows and user personas.",
          priority: "High",
          estimatedTime: "6 hours",
          suggestedAssignee: "owner@test.com",
          category: "Planning",
          suggestedDeadline: "2026-12-15",
          requiredSkills: ["System Analysis", "Documentation"],
          dependencies: [],
          targetListName: "To Do",
        },
        {
          title: "Database Design",
          description: "Design Mongoose schemas for students, courses, and grades.",
          priority: "High",
          estimatedTime: "8 hours",
          suggestedAssignee: "member@test.com",
          category: "Database",
          suggestedDeadline: "2026-12-18",
          requiredSkills: ["MongoDB", "Mongoose"],
          dependencies: ["Requirement Analysis"],
          targetListName: "To Do",
        },
        {
          title: "UI/UX Design",
          description: "Create wireframes for student and admin dashboards.",
          priority: "Medium",
          estimatedTime: "10 hours",
          suggestedAssignee: null,
          category: "UI/UX",
          suggestedDeadline: "2026-12-20",
          requiredSkills: ["Figma", "Tailwind CSS"],
          dependencies: ["Requirement Analysis"],
          targetListName: "In Progress",
        },
      ],
    };

    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          choices: [{ message: { content: JSON.stringify(aiJson) } }],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )
    );

    const resp = await request(ctx.app)
      .post(`/api/boards/${seed.boardId}/ai/generate-tasks`)
      .set("Authorization", `Bearer ${seed.ownerToken}`)
      .send(VALID_PROJECT_PAYLOAD);

    expect(resp.status).toBe(200);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(resp.body.tasks).toHaveLength(3);
    expect(resp.body.tasks[0]).toMatchObject({
      title: "Requirement Analysis",
      priority: "High",
      estimatedTime: "6 hours",
      category: "Planning",
      suggestedDeadline: "2026-12-15",
      requiredSkills: ["System Analysis", "Documentation"],
      dependencies: [],
    });
    expect(resp.body.tasks[1].dependencies).toEqual(["Requirement Analysis"]);
    expect(JSON.stringify(resp.body)).not.toContain("sk-test-secret-never-leak");
  });

  it("handles upstream AI rate limits (429) and provider errors (502) safely", async () => {
    const seed = await seedTestBoard();
    process.env.GEMINI_API_KEY = "gemini-secret-key-test";

    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(JSON.stringify({ error: "quota exceeded" }), { status: 429 })
    );

    const rateResp = await request(ctx.app)
      .post(`/api/boards/${seed.boardId}/ai/generate-tasks`)
      .set("Authorization", `Bearer ${seed.ownerToken}`)
      .send(VALID_PROJECT_PAYLOAD);
    expect(rateResp.status).toBe(429);
    expect(rateResp.body.code).toBe("AI_RATE_LIMITED");
    expect(JSON.stringify(rateResp.body)).not.toContain("gemini-secret-key-test");

    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response("upstream unavailable", { status: 500 })
    );

    const failResp = await request(ctx.app)
      .post(`/api/boards/${seed.boardId}/ai/generate-tasks`)
      .set("Authorization", `Bearer ${seed.ownerToken}`)
      .send(VALID_PROJECT_PAYLOAD);
    expect(failResp.status).toBe(502);
    expect(failResp.body.code).toBe("AI_PROVIDER_ERROR");
  });

  it("regenerates a single task via /ai/regenerate-task", async () => {
    const seed = await seedTestBoard();
    process.env.GEMINI_API_KEY = "gemini-secret-key-test";

    const singleReplacement = {
      task: {
        title: "JWT Auth & Role Middleware",
        description: "Implement RBAC authentication and token refresh.",
        priority: "High",
        estimatedTime: "5 hours",
        suggestedAssignee: "member@test.com",
        category: "Security",
        suggestedDeadline: "2026-12-19",
        requiredSkills: ["Node.js", "JWT"],
        dependencies: ["Database Design"],
        targetListName: "To Do",
      },
    };

    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          candidates: [
            { content: { parts: [{ text: JSON.stringify(singleReplacement) }] } },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )
    );

    const resp = await request(ctx.app)
      .post(`/api/boards/${seed.boardId}/ai/regenerate-task`)
      .set("Authorization", `Bearer ${seed.ownerToken}`)
      .send({
        ...VALID_PROJECT_PAYLOAD,
        targetTask: { title: "User Authentication", description: "Old" },
        existingTitles: ["Requirement Analysis", "Database Design"],
        instruction: "Focus on RBAC security",
      });

    expect(resp.status).toBe(200);
    expect(resp.body.task.title).toBe("JWT Auth & Role Middleware");
    expect(resp.body.task.priority).toBe("High");
  });

  it("commits selected AI tasks to appropriate existing lists, preserves order/dependencies, persists to MongoDB, and broadcasts sync", async () => {
    const seed = await seedTestBoard();
    const memberSocket = await connectSocket(ctx.baseUrl, seed.memberToken);

    const syncedTitles = [];
    memberSocket.on("board_sync", (evt) => {
      syncedTitles.push(evt.card.title);
    });

    const soonDeadline = new Date(Date.now() + 6 * 60 * 60 * 1000).toISOString();

    const commitResp = await request(ctx.app)
      .post(`/api/boards/${seed.boardId}/ai/commit-tasks`)
      .set("Authorization", `Bearer ${seed.ownerToken}`)
      .send({
        tasks: [
          {
            title: "Requirement Analysis",
            description: "Define core modules",
            priority: "High",
            estimatedTime: "4 hours",
            category: "Planning",
            suggestedAssignee: "owner@test.com",
            suggestedDeadline: "2026-12-20",
            requiredSkills: ["Analysis"],
            dependencies: [],
            targetListName: "To Do",
          },
          {
            title: "Database Design",
            description: "Create Mongoose collections",
            priority: "High",
            estimatedTime: "6 hours",
            category: "Database",
            suggestedAssignee: "member@test.com",
            suggestedDeadline: soonDeadline,
            requiredSkills: ["MongoDB"],
            dependencies: ["Requirement Analysis"],
            targetListName: "To Do",
          },
          {
            title: "UI Prototype",
            description: "Build React Kanban components",
            priority: "Medium",
            estimatedTime: "8 hours",
            category: "Frontend",
            requiredSkills: ["React", "Tailwind"],
            dependencies: ["Requirement Analysis"],
            targetListName: "In Progress",
          },
        ],
      });

    expect(commitResp.status).toBe(201);
    expect(commitResp.body.count).toBe(3);

    const todoCards = await Card.find({ listId: seed.list1Id }).sort({ position: 1 });
    // Initial Card (1024) + Requirement Analysis (2048) + Database Design (3072)
    expect(todoCards.map((c) => c.title)).toEqual([
      "Initial Card",
      "Requirement Analysis",
      "Database Design",
    ]);
    expect(todoCards[1].position).toBeLessThan(todoCards[2].position);
    expect(todoCards[2].dependencies).toEqual(["Requirement Analysis"]);
    expect(todoCards[2].priority).toBe("High");
    expect(todoCards[2].estimatedTime).toBe("6 hours");
    expect(String(todoCards[2].assigneeId)).toBe(seed.memberId);

    const inProgCards = await Card.find({ listId: seed.list2Id }).sort({ position: 1 });
    expect(inProgCards.map((c) => c.title)).toEqual(["UI Prototype"]);

    const logs = await ActivityLog.countDocuments({
      boardId: seed.boardId,
      actionType: "created_card",
    });
    expect(logs).toBe(3);

    await new Promise((r) => setTimeout(r, 120));
    expect(syncedTitles).toEqual([
      "Requirement Analysis",
      "Database Design",
      "UI Prototype",
    ]);

    memberSocket.disconnect();
  });

  it("enforces per-user AI generation rate limit (429)", async () => {
    const seed = await seedTestBoard();
    process.env.OPENAI_API_KEY = "sk-rate-limit-test";

    vi.spyOn(globalThis, "fetch").mockImplementation(() =>
      Promise.resolve(
        new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    tasks: [{ title: "Rate Check Task", priority: "Medium" }],
                  }),
                },
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        )
      )
    );

    let lastStatus = 200;
    for (let i = 0; i < 11; i += 1) {
      const r = await request(ctx.app)
        .post(`/api/boards/${seed.boardId}/ai/generate-tasks`)
        .set("Authorization", `Bearer ${seed.ownerToken}`)
        .send(VALID_PROJECT_PAYLOAD);
      lastStatus = r.status;
    }
    expect(lastStatus).toBe(429);
  });
});
