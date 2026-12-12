import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  Card,
  DailyGoal,
  Notification,
  PomodoroSession,
  Reminder,
  TimeEntry,
} from "../src/models.js";
import { createApp } from "../src/app.js";
import { connectDB, disconnectDB } from "../src/db.js";
import { ensureProductivityIndexes } from "../src/productivityService.js";
import {
  connectSocket,
  resetCollections,
  seedTestBoard,
  stopTestServer,
} from "./testHelpers.js";

describe("Productivity Suite: Calendar, Time Tracker, Pomodoro, Daily Goals & Reminders", () => {
  let ctx;

  beforeAll(async () => {
    await connectDB();
    await ensureProductivityIndexes();
    let failOnce = true;
    const { app, httpServer, io, reminderScheduler } = createApp({
      startReminderScheduler: false,
      onReminderDeliveryHook: async (rem) => {
        if (rem.notificationType === "custom" && failOnce) {
          failOnce = false;
          throw new Error("Simulated transient notification error");
        }
      },
    });
    await new Promise((resolve) => httpServer.listen(0, "127.0.0.1", resolve));
    const addr = httpServer.address();
    ctx = {
      app,
      httpServer,
      io,
      reminderScheduler,
      baseUrl: `http://127.0.0.1:${addr.port}`,
    };
  }, 60000);

  afterAll(async () => {
    if (ctx) {
      await stopTestServer(ctx.httpServer, ctx.io);
    } else {
      await disconnectDB();
    }
  });

  beforeEach(async () => {
    await resetCollections();
    await ensureProductivityIndexes();
  });

  it("supports Calendar tasks, filtering by ownership/status/priority, and updating due dates cleanly", async () => {
    const seed = await seedTestBoard();
    const pastDue = new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString();
    const futureDue = new Date(Date.now() + 36 * 60 * 60 * 1000).toISOString();

    const createOverdue = await request(ctx.app)
      .post(`/api/lists/${seed.list2Id}/cards`)
      .set("Authorization", `Bearer ${seed.ownerToken}`)
      .send({
        title: "API Auth Audit",
        priority: "High",
        assigneeId: seed.memberId,
        dueDate: pastDue,
      });
    expect(createOverdue.status).toBe(201);

    const createDone = await request(ctx.app)
      .post(`/api/lists/${seed.list3Id}/cards`)
      .set("Authorization", `Bearer ${seed.ownerToken}`)
      .send({
        title: "Ship CI Workflow",
        priority: "Low",
        assigneeId: seed.ownerId,
        dueDate: futureDue,
      });
    expect(createDone.status).toBe(201);

    // Filter assigned to member & status in_progress
    const memberCal = await request(ctx.app)
      .get(`/api/boards/${seed.boardId}/calendar?assignee=me&status=in_progress&priority=High`)
      .set("Authorization", `Bearer ${seed.memberToken}`);
    expect(memberCal.status).toBe(200);
    expect(memberCal.body.tasks).toHaveLength(1);
    expect(memberCal.body.tasks[0].title).toBe("API Auth Audit");
    expect(memberCal.body.tasks[0].isOverdue).toBe(true);
    expect(memberCal.body.tasks[0].calendarStatus).toBe("in_progress");

    // Viewer cannot update due date
    const viewerPatch = await request(ctx.app)
      .patch(`/api/cards/${createOverdue.body.card.id}/due-date`)
      .set("Authorization", `Bearer ${seed.viewerToken}`)
      .send({ dueDate: futureDue });
    expect(viewerPatch.status).toBe(403);

    // Member updates due date -> persists & increments version
    const updateRes = await request(ctx.app)
      .patch(`/api/cards/${createOverdue.body.card.id}/due-date`)
      .set("Authorization", `Bearer ${seed.memberToken}`)
      .send({ dueDate: futureDue });
    expect(updateRes.status).toBe(200);
    expect(updateRes.body.card.dueDate).toBe(futureDue);
    expect(updateRes.body.card.version).toBe(2);

    const completedCal = await request(ctx.app)
      .get(`/api/boards/${seed.boardId}/calendar?status=completed`)
      .set("Authorization", `Bearer ${seed.ownerToken}`);
    expect(completedCal.status).toBe(200);
    expect(completedCal.body.tasks.map((t) => t.title)).toContain("Ship CI Workflow");
  });

  it("enforces single active timer per user, server-timestamp pause/resume/stop, multi-user isolation, and reports", async () => {
    const seed = await seedTestBoard();

    // Viewer blocked from tracking time
    const viewerStart = await request(ctx.app)
      .post(`/api/cards/${seed.cardId}/timer/start`)
      .set("Authorization", `Bearer ${seed.viewerToken}`);
    expect(viewerStart.status).toBe(403);

    // Owner starts timer on initial card
    const startOwner = await request(ctx.app)
      .post(`/api/cards/${seed.cardId}/timer/start`)
      .set("Authorization", `Bearer ${seed.ownerToken}`);
    expect(startOwner.status).toBe(201);
    const ownerEntryId = startOwner.body.entry.id;

    // Starting a second timer for Owner is rejected (409 Conflict)
    const card2Res = await request(ctx.app)
      .post(`/api/lists/${seed.list1Id}/cards`)
      .set("Authorization", `Bearer ${seed.ownerToken}`)
      .send({ title: "Second Task" });
    const dupStart = await request(ctx.app)
      .post(`/api/cards/${card2Res.body.card.id}/timer/start`)
      .set("Authorization", `Bearer ${seed.ownerToken}`);
    expect(dupStart.status).toBe(409);

    // Separate user (Member) CAN run their own timer on the second task simultaneously
    const memberStart = await request(ctx.app)
      .post(`/api/cards/${card2Res.body.card.id}/timer/start`)
      .set("Authorization", `Bearer ${seed.memberToken}`);
    expect(memberStart.status).toBe(201);

    // Backdate Owner's lastResumedAt by 125 seconds to verify exact server-timestamp computation across refresh
    await TimeEntry.updateOne(
      { _id: ownerEntryId },
      { $set: { startTime: new Date(Date.now() - 125_000), lastResumedAt: new Date(Date.now() - 125_000) } }
    );

    const activeCheck = await request(ctx.app)
      .get("/api/timer/active")
      .set("Authorization", `Bearer ${seed.ownerToken}`);
    expect(activeCheck.status).toBe(200);
    expect(activeCheck.body.activeEntry.duration).toBeGreaterThanOrEqual(125);

    // Another user cannot pause/stop Owner's timer
    const unauthorizedPause = await request(ctx.app)
      .post(`/api/timer/${ownerEntryId}/pause`)
      .set("Authorization", `Bearer ${seed.memberToken}`);
    expect(unauthorizedPause.status).toBe(403);

    // Owner pauses, resumes, and stops
    const paused = await request(ctx.app)
      .post(`/api/timer/${ownerEntryId}/pause`)
      .set("Authorization", `Bearer ${seed.ownerToken}`);
    expect(paused.status).toBe(200);
    expect(paused.body.entry.status).toBe("paused");
    expect(paused.body.entry.duration).toBeGreaterThanOrEqual(125);

    const resumed = await request(ctx.app)
      .post(`/api/timer/${ownerEntryId}/resume`)
      .set("Authorization", `Bearer ${seed.ownerToken}`);
    expect(resumed.status).toBe(200);
    expect(resumed.body.entry.status).toBe("running");

    const stopped = await request(ctx.app)
      .post(`/api/timer/${ownerEntryId}/stop`)
      .set("Authorization", `Bearer ${seed.ownerToken}`);
    expect(stopped.status).toBe(200);
    expect(stopped.body.entry.status).toBe("stopped");
    expect(stopped.body.entry.endTime).toBeTruthy();

    await request(ctx.app)
      .post(`/api/timer/${memberStart.body.entry.id}/stop`)
      .set("Authorization", `Bearer ${seed.memberToken}`);

    // Reports aggregate accurately by task & member
    const reportRes = await request(ctx.app)
      .get(`/api/workspaces/${seed.workspaceId}/time-reports?period=weekly`)
      .set("Authorization", `Bearer ${seed.ownerToken}`);
    expect(reportRes.status).toBe(200);
    expect(reportRes.body.entries).toHaveLength(2);
    expect(reportRes.body.byTask.length).toBeGreaterThanOrEqual(2);
    expect(reportRes.body.byMember.length).toBe(2);
    expect(reportRes.body.summary.weeklyTotalSeconds).toBeGreaterThanOrEqual(125);
  });

  it("persists Pomodoro timer across refresh, handles auto-switch cycle (long break on 4th work), and records stats", async () => {
    const seed = await seedTestBoard();

    // Update user settings
    const settingsRes = await request(ctx.app)
      .put("/api/pomodoro/settings")
      .set("Authorization", `Bearer ${seed.ownerToken}`)
      .send({
        workMinutes: 30,
        shortBreakMinutes: 6,
        longBreakMinutes: 20,
        muted: true,
        autoSwitch: true,
      });
    expect(settingsRes.status).toBe(200);
    expect(settingsRes.body.settings.workMinutes).toBe(30);
    expect(settingsRes.body.settings.muted).toBe(true);

    // Start, pause, resume work session linked to task
    const startRes = await request(ctx.app)
      .post("/api/pomodoro/start")
      .set("Authorization", `Bearer ${seed.ownerToken}`)
      .send({ sessionType: "work", taskId: seed.cardId });
    expect(startRes.status).toBe(201);
    expect(startRes.body.session.plannedDuration).toBe(1800);

    const pauseRes = await request(ctx.app)
      .post(`/api/pomodoro/${startRes.body.session.id}/pause`)
      .set("Authorization", `Bearer ${seed.ownerToken}`);
    expect(pauseRes.status).toBe(200);
    expect(pauseRes.body.session.status).toBe("paused");

    const resumeRes = await request(ctx.app)
      .post(`/api/pomodoro/${startRes.body.session.id}/resume`)
      .set("Authorization", `Bearer ${seed.ownerToken}`);
    expect(resumeRes.status).toBe(200);
    expect(resumeRes.body.session.status).toBe("running");

    // Simulate expired endsAt (tab closed & reopened later) -> GET /api/pomodoro/state completes idempotently!
    await PomodoroSession.updateOne(
      { _id: startRes.body.session.id },
      { $set: { endsAt: new Date(Date.now() - 5000) } }
    );
    const stateAfterRefresh = await request(ctx.app)
      .get("/api/pomodoro/state")
      .set("Authorization", `Bearer ${seed.ownerToken}`);
    expect(stateAfterRefresh.status).toBe(200);
    expect(stateAfterRefresh.body.activeSession).toBeNull();
    expect(stateAfterRefresh.body.autoCompletedSession.status).toBe("completed");
    expect(stateAfterRefresh.body.todayStats.completedSessions).toBe(1);
    expect(stateAfterRefresh.body.settings.workCyclesCompleted).toBe(1);

    // Complete 3 more work sessions -> 4th work session recommends long_break!
    let nextType = "short_break";
    for (let i = 2; i <= 4; i += 1) {
      const s = await request(ctx.app)
        .post("/api/pomodoro/start")
        .set("Authorization", `Bearer ${seed.ownerToken}`)
        .send({ sessionType: "work", durationSeconds: 60 });
      const comp = await request(ctx.app)
        .post(`/api/pomodoro/${s.body.session.id}/complete`)
        .set("Authorization", `Bearer ${seed.ownerToken}`);
      expect(comp.status).toBe(200);
      nextType = comp.body.nextSessionType;
    }
    expect(nextType).toBe("long_break");
  });

  it("enforces Daily Goals privacy, calculates live progress, preserves history across daily reset, and aggregates Dashboard", async () => {
    const seed = await seedTestBoard();
    const todayKey = new Date().toISOString().slice(0, 10);
    const tomorrowDate = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString().slice(0, 10);

    // Owner updates today's private goal (shareWithTeam=false)
    const putGoal = await request(ctx.app)
      .put("/api/productivity/goals/today")
      .set("Authorization", `Bearer ${seed.ownerToken}`)
      .send({
        date: todayKey,
        tzOffsetMinutes: 0,
        taskTarget: 2,
        focusTimeTarget: 30,
        pomodoroTarget: 2,
        shareWithTeam: false,
      });
    expect(putGoal.status).toBe(200);
    expect(putGoal.body.goal.taskTarget).toBe(2);

    // Private goal must NOT leak to other workspace members!
    const sharedBefore = await request(ctx.app)
      .get(`/api/workspaces/${seed.workspaceId}/goals/shared?date=${todayKey}&tzOffsetMinutes=0`)
      .set("Authorization", `Bearer ${seed.memberToken}`);
    expect(sharedBefore.status).toBe(200);
    expect(sharedBefore.body.sharedGoals).toHaveLength(0);

    // Record real DB completions, focus time, and Pomodoro work sessions for Owner
    await Card.create({
      title: "Completed Today Card",
      listId: seed.list3Id,
      position: 2048,
      version: 1,
      isCompleted: true,
      completedBy: seed.ownerId,
      completedAt: new Date(),
    });
    const pom = await request(ctx.app)
      .post("/api/pomodoro/start")
      .set("Authorization", `Bearer ${seed.ownerToken}`)
      .send({ sessionType: "work", durationSeconds: 1800 }); // 30 minutes
    await request(ctx.app)
      .post(`/api/pomodoro/${pom.body.session.id}/complete`)
      .set("Authorization", `Bearer ${seed.ownerToken}`);

    const todayCheck = await request(ctx.app)
      .get(`/api/productivity/goals/today?date=${todayKey}&tzOffsetMinutes=0`)
      .set("Authorization", `Bearer ${seed.ownerToken}`);
    expect(todayCheck.status).toBe(200);
    expect(todayCheck.body.progress.completedTasks).toBe(1);
    expect(todayCheck.body.progress.pomodoroSessions).toBe(1);
    expect(todayCheck.body.progress.focusMinutes).toBe(30);
    expect(todayCheck.body.progress.focusPct).toBe(100);

    // Next day automatically carries over target rules while resetting daily achieved counts to 0
    const nextDayCheck = await request(ctx.app)
      .get(`/api/productivity/goals/today?date=${tomorrowDate}&tzOffsetMinutes=0`)
      .set("Authorization", `Bearer ${seed.ownerToken}`);
    expect(nextDayCheck.status).toBe(200);
    expect(nextDayCheck.body.goal.taskTarget).toBe(2);
    expect(nextDayCheck.body.progress.completedTasks).toBe(0);
    expect(nextDayCheck.body.progress.pomodoroSessions).toBe(0);

    // Opt-in sharing exposes ONLY shared goals
    await request(ctx.app)
      .put("/api/productivity/goals/today")
      .set("Authorization", `Bearer ${seed.ownerToken}`)
      .send({ date: todayKey, tzOffsetMinutes: 0, shareWithTeam: true });

    const sharedAfter = await request(ctx.app)
      .get(`/api/workspaces/${seed.workspaceId}/goals/shared?date=${todayKey}&tzOffsetMinutes=0`)
      .set("Authorization", `Bearer ${seed.memberToken}`);
    expect(sharedAfter.status).toBe(200);
    expect(sharedAfter.body.sharedGoals).toHaveLength(1);

    // History & Dashboard aggregator
    const histRes = await request(ctx.app)
      .get("/api/productivity/goals/history?days=7&tzOffsetMinutes=0")
      .set("Authorization", `Bearer ${seed.ownerToken}`);
    expect(histRes.status).toBe(200);
    expect(histRes.body.daily).toHaveLength(7);
    expect(histRes.body.weekly.completedTasks).toBeGreaterThanOrEqual(1);

    const dashRes = await request(ctx.app)
      .get(`/api/boards/${seed.boardId}/productivity-dashboard?date=${todayKey}&tzOffsetMinutes=0`)
      .set("Authorization", `Bearer ${seed.ownerToken}`);
    expect(dashRes.status).toBe(200);
    expect(dashRes.body.dailyGoal.progress.completedTasks).toBe(1);
    expect(dashRes.body.pomodoroStats.todayCompletedSessions).toBe(1);

    const goalCount = await DailyGoal.countDocuments({ userId: seed.ownerId });
    expect(goalCount).toBe(2); // today + tomorrow preserved cleanly
  });

  it("schedules, reschedules on dueDate change, cancels on completion/deletion, deduplicates, retries & delivers reminders via Socket.IO", async () => {
    const seed = await seedTestBoard();
    const memberSocket = await connectSocket(ctx.baseUrl, seed.memberToken);
    const ownerSocket = await connectSocket(ctx.baseUrl, seed.ownerToken);

    try {
      const receivedNotifs = [];
      memberSocket.on("new_notification", (n) => receivedNotifs.push(n));

      const initialDueMs = Date.now() + 3 * 60 * 60 * 1000; // +3 hours
      const cardRes = await request(ctx.app)
        .post(`/api/lists/${seed.list1Id}/cards`)
        .set("Authorization", `Bearer ${seed.ownerToken}`)
        .send({
          title: "Website Homepage Design",
          assigneeId: seed.memberId,
          dueDate: new Date(initialDueMs).toISOString(),
        });
      const cardId = cardRes.body.card.id;

      // Schedule before_1h reminder for assigned member
      const r1 = await request(ctx.app)
        .post(`/api/cards/${cardId}/reminders`)
        .set("Authorization", `Bearer ${seed.ownerToken}`)
        .send({ notificationType: "before_1h" });
      expect(r1.status).toBe(201);
      const rem1Id = r1.body.reminder.id;

      // Prevent duplicate reminder on same task & offset
      const dupR1 = await request(ctx.app)
        .post(`/api/cards/${cardId}/reminders`)
        .set("Authorization", `Bearer ${seed.ownerToken}`)
        .send({ notificationType: "before_1h" });
      expect(dupR1.status).toBe(409);

      // Update dueDate (+5 hours) -> relative before_1h reminder reschedules automatically!
      const shiftedDueIso = new Date(Date.now() + 5 * 60 * 60 * 1000).toISOString();
      await request(ctx.app)
        .patch(`/api/cards/${cardId}/due-date`)
        .set("Authorization", `Bearer ${seed.ownerToken}`)
        .send({ dueDate: shiftedDueIso });

      const updatedRemDoc = await Reminder.findById(rem1Id);
      expect(
        Math.abs(
          updatedRemDoc.reminderTime.getTime() -
            (new Date(shiftedDueIso).getTime() - 60 * 60 * 1000)
        )
      ).toBeLessThan(1000);

      // Trigger scheduler at rescheduled due trigger time -> delivers notification cleanly once!
      const triggerRun1 = await ctx.reminderScheduler.runOnce(
        new Date(new Date(shiftedDueIso).getTime() - 59 * 60 * 1000)
      );
      expect(triggerRun1.results.some((r) => r.id === rem1Id && r.action === "delivered")).toBe(true);

      // Re-running scheduler MUST NOT create a duplicate notification
      const triggerRun2 = await ctx.reminderScheduler.runOnce(
        new Date(new Date(shiftedDueIso).getTime() - 30 * 60 * 1000)
      );
      expect(triggerRun2.results.filter((r) => r.id === rem1Id)).toHaveLength(0);

      await new Promise((r) => setTimeout(r, 150));
      const remNotifs = receivedNotifs.filter((n) => n.type === "reminder");
      expect(remNotifs).toHaveLength(1);
      expect(remNotifs[0].message).toContain("Website Homepage Design is due in 1 hour.");

      // Test retry on transient delivery failure (custom reminder fails once on hook, then retries cleanly!)
      const customTimeIso = new Date(Date.now() + 10 * 60 * 1000).toISOString();
      const customRes = await request(ctx.app)
        .post(`/api/cards/${cardId}/reminders`)
        .set("Authorization", `Bearer ${seed.ownerToken}`)
        .send({ notificationType: "custom", customReminderTime: customTimeIso });
      expect(customRes.status).toBe(201);

      const failRun = await ctx.reminderScheduler.runOnce(new Date(Date.now() + 11 * 60 * 1000));
      expect(failRun.results.some((r) => r.action === "failed" && r.retryScheduled === true)).toBe(true);

      const retryRun = await ctx.reminderScheduler.runOnce(new Date(Date.now() + 12 * 60 * 1000));
      expect(retryRun.results.some((r) => r.action === "delivered")).toBe(true);

      // Mark notification read & dismiss cleanly
      const listNotifs = await request(ctx.app)
        .get("/api/notifications")
        .set("Authorization", `Bearer ${seed.memberToken}`);
      const notifId = listNotifs.body.notifications.find((n) => n.type === "reminder").id;

      await request(ctx.app)
        .patch(`/api/notifications/${notifId}/read`)
        .set("Authorization", `Bearer ${seed.memberToken}`);
      await request(ctx.app)
        .patch(`/api/notifications/${notifId}/dismiss`)
        .set("Authorization", `Bearer ${seed.memberToken}`);

      const afterDismiss = await request(ctx.app)
        .get("/api/notifications")
        .set("Authorization", `Bearer ${seed.memberToken}`);
      expect(afterDismiss.body.notifications.some((n) => n.id === notifId)).toBe(false);

      // Completed task cancels any remaining pending reminders
      const futureRem = await request(ctx.app)
        .post(`/api/cards/${cardId}/reminders`)
        .set("Authorization", `Bearer ${seed.ownerToken}`)
        .send({ notificationType: "before_15m" });
      expect(futureRem.status).toBe(201);

      const currentCard = await Card.findById(cardId);
      ownerSocket.emit("card_update", {
        cardId,
        version: currentCard.version,
        isCompleted: true,
      });
      await new Promise((r) => setTimeout(r, 150));

      const cancelledCheck = await Reminder.findById(futureRem.body.reminder.id);
      expect(cancelledCheck.status).toBe("cancelled");

      // Deleted task cancels pending reminders cleanly
      const card2Res = await request(ctx.app)
        .post(`/api/lists/${seed.list1Id}/cards`)
        .set("Authorization", `Bearer ${seed.ownerToken}`)
        .send({
          title: "To Be Deleted",
          assigneeId: seed.memberId,
          dueDate: shiftedDueIso,
        });
      const rDelRes = await request(ctx.app)
        .post(`/api/cards/${card2Res.body.card.id}/reminders`)
        .set("Authorization", `Bearer ${seed.ownerToken}`)
        .send({ notificationType: "before_1h" });
      expect(rDelRes.status).toBe(201);

      await request(ctx.app)
        .delete(`/api/cards/${card2Res.body.card.id}`)
        .set("Authorization", `Bearer ${seed.ownerToken}`);

      const deletedRemCheck = await Reminder.findById(rDelRes.body.reminder.id);
      expect(deletedRemCheck.status).toBe("cancelled");
      expect(await Notification.countDocuments({ reminderId: rDelRes.body.reminder.id })).toBe(0);
    } finally {
      memberSocket.disconnect();
      ownerSocket.disconnect();
    }
  });
});
