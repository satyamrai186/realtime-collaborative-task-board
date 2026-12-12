import mongoose from "mongoose";
import {
  ActivityLog,
  Board,
  Card,
  DailyGoal,
  EDITABLE_ROLES,
  List,
  PomodoroSession,
  REMINDER_TYPES,
  Reminder,
  TimeEntry,
  User,
  WorkspaceMember,
  serializeActivity,
  serializeCard,
  serializeDailyGoal,
  serializePomodoroSession,
  serializePomodoroSettings,
  serializeReminder,
  serializeTimeEntry,
} from "../models.js";
import {
  getAttachmentsForSingleCard,
  getAttachmentsMapForCards,
  getReactionsForSingleCard,
  getReactionsMapForCards,
} from "../collaborationService.js";
import {
  REMINDER_OFFSET_MINUTES,
  buildGoalWithProgress,
  buildGoalsHistory,
  buildWorkspaceTimeReports,
  computeUserWindowStats,
  deriveTaskCalendarStatus,
  formatDateKeyForOffset,
  getDayBoundsFromDateKey,
  getWeekStartDateKey,
  getSharedWorkspaceGoals,
  normalizeTzOffsetMinutes,
  parseDateKey,
  rescheduleRemindersForCardDueDate,
  addDaysToDateKey,
} from "../productivityService.js";

function computeNextPomodoroType(completedType, nextCycles) {
  if (completedType === "work") {
    return nextCycles % 4 === 0 ? "long_break" : "short_break";
  }
  return "work";
}

function getDurationSecondsForType(settings, sessionType) {
  if (sessionType === "short_break") return (settings.shortBreakMinutes || 5) * 60;
  if (sessionType === "long_break") return (settings.longBreakMinutes || 15) * 60;
  return (settings.workMinutes || 25) * 60;
}

export function registerProductivityRoutes({
  app,
  io,
  getWorkspaceRole,
  requireAuth,
  createAndEmitNotification,
  reminderScheduler,
}) {
  async function resolveCardAccess(cardId, userId) {
    if (!mongoose.isValidObjectId(cardId)) return null;
    const card = await Card.findById(cardId);
    if (!card) return null;
    const taskList = await List.findById(card.listId);
    const board = taskList ? await Board.findById(taskList.boardId) : null;
    if (!board) return null;
    const role = await getWorkspaceRole(userId, board.workspaceId);
    return { card, taskList, board, role };
  }

  async function finalizeExpiredPomodoroIfNeeded(user) {
    const active = await PomodoroSession.findOne({
      userId: user._id,
      status: { $in: ["running", "paused"] },
    }).populate("taskId", "title");

    if (!active) return { activeSession: null, autoCompletedSession: null };

    const nowMs = Date.now();
    if (
      active.status === "running" &&
      active.endsAt &&
      new Date(active.endsAt).getTime() <= nowMs
    ) {
      const completedAt = new Date(active.endsAt);
      const completed = await PomodoroSession.findOneAndUpdate(
        { _id: active._id, userId: user._id, status: "running" },
        {
          $set: {
            status: "completed",
            duration: active.plannedDuration,
            completedAt,
            elapsedBeforePause: active.plannedDuration,
            endsAt: null,
          },
        },
        { new: true }
      ).populate("taskId", "title");

      if (completed) {
        if (completed.sessionType === "work") {
          await User.updateOne(
            { _id: user._id },
            { $inc: { "pomodoroSettings.workCyclesCompleted": 1 } }
          );
        }
        return {
          activeSession: null,
          autoCompletedSession: serializePomodoroSession(completed, nowMs),
        };
      }
    }

    return {
      activeSession: serializePomodoroSession(active, nowMs),
      autoCompletedSession: null,
    };
  }

  // -------------------------------------------------------------------------
  // 1. CALENDAR VIEW ROUTES
  // -------------------------------------------------------------------------
  app.get("/api/boards/:boardId/calendar", requireAuth, async (req, res) => {
    const { boardId } = req.params;
    if (!mongoose.isValidObjectId(boardId)) {
      return res.status(404).json({ error: "Board not found" });
    }
    const board = await Board.findById(boardId);
    if (!board) return res.status(404).json({ error: "Board not found" });

    const role = await getWorkspaceRole(req.user._id, board.workspaceId);
    if (!role) {
      return res.status(403).json({ error: "Forbidden: not a workspace member" });
    }

    const lists = await List.find({ boardId: board._id }).sort({ position: 1 }).lean();
    const listMap = new Map(lists.map((l) => [String(l._id), l]));
    const cards = await Card.find({ listId: { $in: lists.map((l) => l._id) } })
      .sort({ dueDate: 1, position: 1 })
      .populate("assigneeId", "email name avatarColor");

    const [reactionsMap, attachmentsMap] = await Promise.all([
      getReactionsMapForCards(cards.map((c) => c._id)),
      getAttachmentsMapForCards(cards.map((c) => c._id)),
    ]);

    const assigneeFilter = String(req.query.assignee || "all");
    const statusFilter = String(req.query.status || "all");
    const priorityFilter = String(req.query.priority || "all");
    const fromDate = req.query.from ? new Date(String(req.query.from)) : null;
    const toDate = req.query.to ? new Date(String(req.query.to)) : null;
    const nowMs = Date.now();

    const tasks = [];
    for (const card of cards) {
      const lst = listMap.get(String(card.listId));
      const calendarStatus = deriveTaskCalendarStatus(card, lst?.title || "");
      const dto = serializeCard(
        card,
        reactionsMap.get(String(card._id)) || [],
        attachmentsMap.get(String(card._id)) || []
      );
      const isOverdue =
        Boolean(dto.dueDate) &&
        calendarStatus !== "completed" &&
        new Date(dto.dueDate).getTime() < nowMs;

      if (assigneeFilter === "me" && dto.assigneeId !== String(req.user._id)) continue;
      if (
        assigneeFilter !== "all" &&
        assigneeFilter !== "me" &&
        dto.assigneeId !== assigneeFilter
      ) {
        continue;
      }
      if (statusFilter === "completed" && calendarStatus !== "completed") continue;
      if (statusFilter === "pending" && calendarStatus === "completed") continue;
      if (statusFilter === "in_progress" && calendarStatus !== "in_progress") continue;
      if (priorityFilter !== "all") {
        if (priorityFilter === "none" && dto.priority !== null) continue;
        if (priorityFilter !== "none" && dto.priority !== priorityFilter) continue;
      }

      if (fromDate && !Number.isNaN(fromDate.getTime()) && dto.dueDate) {
        if (new Date(dto.dueDate).getTime() < fromDate.getTime()) continue;
      }
      if (toDate && !Number.isNaN(toDate.getTime()) && dto.dueDate) {
        if (new Date(dto.dueDate).getTime() > toDate.getTime()) continue;
      }

      tasks.push({
        ...dto,
        listTitle: lst?.title || "",
        calendarStatus,
        isOverdue,
      });
    }

    return res.json({
      boardId: String(board._id),
      workspaceId: String(board.workspaceId),
      tasks,
      serverNow: new Date(nowMs).toISOString(),
    });
  });

  app.patch("/api/cards/:cardId/due-date", requireAuth, async (req, res) => {
    const access = await resolveCardAccess(req.params.cardId, req.user._id);
    if (!access) return res.status(404).json({ error: "Card not found" });
    if (!access.role || !EDITABLE_ROLES.has(access.role)) {
      return res.status(403).json({ error: "Forbidden: Viewers cannot modify due dates" });
    }

    const { dueDate } = req.body ?? {};
    let parsedDue = null;
    if (dueDate !== null && dueDate !== undefined && dueDate !== "") {
      parsedDue = new Date(dueDate);
      if (Number.isNaN(parsedDue.getTime())) {
        return res.status(400).json({ error: "Invalid dueDate value" });
      }
    }

    const prevSnapshot = serializeCard(
      access.card,
      await getReactionsForSingleCard(access.card._id),
      await getAttachmentsForSingleCard(access.card._id)
    );

    const updated = await Card.findByIdAndUpdate(
      access.card._id,
      { $set: { dueDate: parsedDue }, $inc: { version: 1 } },
      { new: true }
    ).populate("assigneeId", "email name avatarColor");

    await rescheduleRemindersForCardDueDate({ card: updated });

    const [reactions, attachments] = await Promise.all([
      getReactionsForSingleCard(updated._id),
      getAttachmentsForSingleCard(updated._id),
    ]);
    const cardDto = serializeCard(updated, reactions, attachments);

    const logEntry = await ActivityLog.create({
      workspaceId: access.board.workspaceId,
      boardId: access.board._id,
      cardId: updated._id,
      userId: req.user._id,
      actionType: "edited_card",
      details: parsedDue
        ? `Updated deadline for "${updated.title}" to ${parsedDue.toISOString()}`
        : `Cleared deadline for "${updated.title}"`,
      previousState: prevSnapshot,
      newState: cardDto,
    });
    await logEntry.populate("userId", "email name avatarColor");

    if (parsedDue) {
      const nowMs = Date.now();
      const dueMs = parsedDue.getTime();
      if (!updated.isCompleted && dueMs >= nowMs && dueMs <= nowMs + 24 * 60 * 60 * 1000) {
        const targetUid = cardDto.assigneeId || String(req.user._id);
        const targetUser = await User.findById(targetUid)
          .select("notificationPreferences")
          .lean();
        if (targetUser?.notificationPreferences?.dueSoon !== false && createAndEmitNotification) {
          await createAndEmitNotification(
            targetUid,
            updated._id,
            "due_soon",
            `Card '${updated.title}' is due within 24 hours.`
          );
        }
      }
    }

    io.emit("board_sync", {
      event: "board_sync",
      sourceSid: null,
      serverTimestamp: new Date().toISOString(),
      card: cardDto,
    });
    io.to(`workspace_${String(access.board.workspaceId)}`).emit(
      "activity_logged",
      serializeActivity(logEntry)
    );
    io.to(`workspace_${String(access.board.workspaceId)}`).emit("reminders_updated", {
      workspaceId: String(access.board.workspaceId),
      taskId: String(updated._id),
    });

    return res.json({ card: cardDto });
  });

  // -------------------------------------------------------------------------
  // 2. TIME TRACKER ROUTES
  // -------------------------------------------------------------------------
  app.get("/api/timer/active", requireAuth, async (req, res) => {
    const active = await TimeEntry.findOne({
      userId: req.user._id,
      status: { $in: ["running", "paused"] },
    })
      .populate("userId", "email name avatarColor")
      .populate("taskId", "title");

    const nowMs = Date.now();
    return res.json({
      activeEntry: active ? serializeTimeEntry(active, nowMs) : null,
      serverNow: new Date(nowMs).toISOString(),
    });
  });

  app.get("/api/cards/:cardId/time-entries", requireAuth, async (req, res) => {
    const access = await resolveCardAccess(req.params.cardId, req.user._id);
    if (!access) return res.status(404).json({ error: "Task not found" });
    if (!access.role) {
      return res.status(403).json({ error: "Forbidden: not a workspace member" });
    }

    const nowMs = Date.now();
    const [entries, activeForUser] = await Promise.all([
      TimeEntry.find({ taskId: access.card._id })
        .sort({ startTime: -1, _id: -1 })
        .limit(100)
        .populate("userId", "email name avatarColor")
        .populate("taskId", "title"),
      TimeEntry.findOne({
        userId: req.user._id,
        status: { $in: ["running", "paused"] },
      })
        .populate("userId", "email name avatarColor")
        .populate("taskId", "title"),
    ]);

    const serialized = entries.map((e) => serializeTimeEntry(e, nowMs));
    const totalSeconds = serialized.reduce((sum, item) => sum + item.duration, 0);

    return res.json({
      entries: serialized,
      totalSeconds,
      activeEntryForUser: activeForUser ? serializeTimeEntry(activeForUser, nowMs) : null,
      serverNow: new Date(nowMs).toISOString(),
    });
  });

  app.post("/api/cards/:cardId/timer/start", requireAuth, async (req, res) => {
    const access = await resolveCardAccess(req.params.cardId, req.user._id);
    if (!access) return res.status(404).json({ error: "Task not found" });
    if (!access.role || !EDITABLE_ROLES.has(access.role)) {
      return res.status(403).json({ error: "Forbidden: Viewers cannot track task time" });
    }

    const existingActive = await TimeEntry.findOne({
      userId: req.user._id,
      status: { $in: ["running", "paused"] },
    }).populate("taskId", "title");

    if (existingActive) {
      const activeTitle =
        existingActive.taskId?.title || existingActive.taskTitleSnapshot || "another task";
      return res.status(409).json({
        error: `You already have an active timer on "${activeTitle}". Stop it before starting a new timer.`,
        activeEntry: serializeTimeEntry(existingActive),
      });
    }

    const now = new Date();
    try {
      const created = await TimeEntry.create({
        taskId: access.card._id,
        taskTitleSnapshot: access.card.title,
        boardId: access.board._id,
        workspaceId: access.board.workspaceId,
        userId: req.user._id,
        startTime: now,
        lastResumedAt: now,
        duration: 0,
        status: "running",
      });
      await created.populate("userId", "email name avatarColor");
      await created.populate("taskId", "title");
      const dto = serializeTimeEntry(created, now.getTime());

      io.to(`workspace_${String(access.board.workspaceId)}`).emit("time_entry_updated", {
        workspaceId: String(access.board.workspaceId),
        taskId: String(access.card._id),
        entry: dto,
      });
      io.to(`user_${String(req.user._id)}`).emit("productivity_updated", {
        scope: "timer",
      });

      return res.status(201).json({
        entry: dto,
        serverNow: now.toISOString(),
      });
    } catch (err) {
      if (err?.code === 11000) {
        return res.status(409).json({
          error: "Another active timer is already running for your account.",
        });
      }
      throw err;
    }
  });

  app.post("/api/timer/:entryId/pause", requireAuth, async (req, res) => {
    const { entryId } = req.params;
    if (!mongoose.isValidObjectId(entryId)) {
      return res.status(404).json({ error: "Time entry not found" });
    }
    const entry = await TimeEntry.findById(entryId);
    if (!entry) return res.status(404).json({ error: "Time entry not found" });
    if (String(entry.userId) !== String(req.user._id)) {
      return res.status(403).json({ error: "Forbidden: cannot modify another user's timer" });
    }
    if (entry.status !== "running") {
      return res.status(400).json({ error: "Timer is not currently running" });
    }

    const now = new Date();
    const delta = entry.lastResumedAt
      ? Math.max(0, Math.floor((now.getTime() - new Date(entry.lastResumedAt).getTime()) / 1000))
      : 0;
    entry.duration = (Number(entry.duration) || 0) + delta;
    entry.lastResumedAt = null;
    entry.status = "paused";
    await entry.save();
    await entry.populate("userId", "email name avatarColor");
    await entry.populate("taskId", "title");

    const dto = serializeTimeEntry(entry, now.getTime());
    io.to(`workspace_${String(entry.workspaceId)}`).emit("time_entry_updated", {
      workspaceId: String(entry.workspaceId),
      taskId: dto.taskId,
      entry: dto,
    });
    io.to(`user_${String(req.user._id)}`).emit("productivity_updated", { scope: "timer" });

    return res.json({ entry: dto, serverNow: now.toISOString() });
  });

  app.post("/api/timer/:entryId/resume", requireAuth, async (req, res) => {
    const { entryId } = req.params;
    if (!mongoose.isValidObjectId(entryId)) {
      return res.status(404).json({ error: "Time entry not found" });
    }
    const entry = await TimeEntry.findById(entryId);
    if (!entry) return res.status(404).json({ error: "Time entry not found" });
    if (String(entry.userId) !== String(req.user._id)) {
      return res.status(403).json({ error: "Forbidden: cannot modify another user's timer" });
    }
    if (entry.status !== "paused") {
      return res.status(400).json({ error: "Timer is not paused" });
    }

    const now = new Date();
    entry.lastResumedAt = now;
    entry.status = "running";
    await entry.save();
    await entry.populate("userId", "email name avatarColor");
    await entry.populate("taskId", "title");

    const dto = serializeTimeEntry(entry, now.getTime());
    io.to(`workspace_${String(entry.workspaceId)}`).emit("time_entry_updated", {
      workspaceId: String(entry.workspaceId),
      taskId: dto.taskId,
      entry: dto,
    });
    io.to(`user_${String(req.user._id)}`).emit("productivity_updated", { scope: "timer" });

    return res.json({ entry: dto, serverNow: now.toISOString() });
  });

  app.post("/api/timer/:entryId/stop", requireAuth, async (req, res) => {
    const { entryId } = req.params;
    if (!mongoose.isValidObjectId(entryId)) {
      return res.status(404).json({ error: "Time entry not found" });
    }
    const entry = await TimeEntry.findById(entryId);
    if (!entry) return res.status(404).json({ error: "Time entry not found" });
    if (String(entry.userId) !== String(req.user._id)) {
      return res.status(403).json({ error: "Forbidden: cannot modify another user's timer" });
    }
    if (entry.status === "stopped") {
      return res.status(400).json({ error: "Timer is already stopped" });
    }

    const now = new Date();
    if (entry.status === "running" && entry.lastResumedAt) {
      const delta = Math.max(
        0,
        Math.floor((now.getTime() - new Date(entry.lastResumedAt).getTime()) / 1000)
      );
      entry.duration = (Number(entry.duration) || 0) + delta;
    }
    entry.lastResumedAt = null;
    entry.endTime = now;
    entry.status = "stopped";
    await entry.save();
    await entry.populate("userId", "email name avatarColor");
    await entry.populate("taskId", "title");

    const dto = serializeTimeEntry(entry, now.getTime());
    io.to(`workspace_${String(entry.workspaceId)}`).emit("time_entry_updated", {
      workspaceId: String(entry.workspaceId),
      taskId: dto.taskId,
      entry: dto,
    });
    io.to(`user_${String(req.user._id)}`).emit("productivity_updated", { scope: "timer" });

    return res.json({ entry: dto, serverNow: now.toISOString() });
  });

  app.get("/api/workspaces/:workspaceId/time-reports", requireAuth, async (req, res) => {
    const { workspaceId } = req.params;
    if (!mongoose.isValidObjectId(workspaceId)) {
      return res.status(404).json({ error: "Workspace not found" });
    }
    const role = await getWorkspaceRole(req.user._id, workspaceId);
    if (!role) {
      return res.status(403).json({ error: "Forbidden: not a workspace member" });
    }

    const tzOffsetMinutes = normalizeTzOffsetMinutes(req.query.tzOffsetMinutes);
    const periodRaw = String(req.query.period || "weekly");
    const period = ["daily", "weekly", "all"].includes(periodRaw) ? periodRaw : "weekly";

    const report = await buildWorkspaceTimeReports({
      workspaceId,
      period,
      dateKey: req.query.date ? String(req.query.date) : undefined,
      tzOffsetMinutes,
      filterUserId: req.query.userId ? String(req.query.userId) : null,
      filterTaskId: req.query.taskId ? String(req.query.taskId) : null,
    });

    return res.json({
      ...report,
      serverNow: new Date().toISOString(),
    });
  });

  // -------------------------------------------------------------------------
  // 3. POMODORO TIMER ROUTES
  // -------------------------------------------------------------------------
  app.get("/api/pomodoro/state", requireAuth, async (req, res) => {
    const tzOffsetMinutes = normalizeTzOffsetMinutes(req.query.tzOffsetMinutes);
    const { activeSession, autoCompletedSession } =
      await finalizeExpiredPomodoroIfNeeded(req.user);

    const freshUser = await User.findById(req.user._id).lean();
    const settings = serializePomodoroSettings(freshUser);

    const todayKey = formatDateKeyForOffset(Date.now(), tzOffsetMinutes);
    const { dayStart: todayStart, dayEnd: todayEnd } = getDayBoundsFromDateKey(
      todayKey,
      tzOffsetMinutes
    );
    const weekStartKey = getWeekStartDateKey(todayKey);
    const { dayStart: weekStart } = getDayBoundsFromDateKey(weekStartKey, tzOffsetMinutes);

    const [todayCompleted, weekCompleted, recent] = await Promise.all([
      PomodoroSession.find({
        userId: req.user._id,
        sessionType: "work",
        status: "completed",
        completedAt: { $gte: todayStart, $lt: todayEnd },
      }).lean(),
      PomodoroSession.find({
        userId: req.user._id,
        sessionType: "work",
        status: "completed",
        completedAt: { $gte: weekStart, $lt: todayEnd },
      }).lean(),
      PomodoroSession.find({
        userId: req.user._id,
        status: "completed",
      })
        .sort({ completedAt: -1 })
        .limit(15)
        .populate("taskId", "title"),
    ]);

    return res.json({
      activeSession,
      autoCompletedSession,
      settings,
      todayStats: {
        completedSessions: todayCompleted.length,
        focusSeconds: todayCompleted.reduce((s, x) => s + (Number(x.duration) || 0), 0),
      },
      weekStats: {
        completedSessions: weekCompleted.length,
        focusSeconds: weekCompleted.reduce((s, x) => s + (Number(x.duration) || 0), 0),
      },
      recentSessions: recent.map((s) => serializePomodoroSession(s)),
      serverNow: new Date().toISOString(),
    });
  });

  app.put("/api/pomodoro/settings", requireAuth, async (req, res) => {
    const { workMinutes, shortBreakMinutes, longBreakMinutes, autoSwitch, muted } =
      req.body ?? {};
    const update = {};

    if (workMinutes !== undefined) {
      const val = Number(workMinutes);
      if (!Number.isFinite(val) || val < 1 || val > 120) {
        return res.status(400).json({ error: "workMinutes must be between 1 and 120" });
      }
      update["pomodoroSettings.workMinutes"] = Math.round(val);
    }
    if (shortBreakMinutes !== undefined) {
      const val = Number(shortBreakMinutes);
      if (!Number.isFinite(val) || val < 1 || val > 60) {
        return res
          .status(400)
          .json({ error: "shortBreakMinutes must be between 1 and 60" });
      }
      update["pomodoroSettings.shortBreakMinutes"] = Math.round(val);
    }
    if (longBreakMinutes !== undefined) {
      const val = Number(longBreakMinutes);
      if (!Number.isFinite(val) || val < 1 || val > 90) {
        return res
          .status(400)
          .json({ error: "longBreakMinutes must be between 1 and 90" });
      }
      update["pomodoroSettings.longBreakMinutes"] = Math.round(val);
    }
    if (autoSwitch !== undefined) {
      update["pomodoroSettings.autoSwitch"] = Boolean(autoSwitch);
    }
    if (muted !== undefined) {
      update["pomodoroSettings.muted"] = Boolean(muted);
    }

    const updatedUser = await User.findByIdAndUpdate(
      req.user._id,
      { $set: update },
      { new: true }
    );
    const settings = serializePomodoroSettings(updatedUser);
    io.to(`user_${String(req.user._id)}`).emit("pomodoro_updated", {
      type: "settings",
      settings,
    });
    return res.json({ settings });
  });

  app.post("/api/pomodoro/start", requireAuth, async (req, res) => {
    await finalizeExpiredPomodoroIfNeeded(req.user);

    const existing = await PomodoroSession.findOne({
      userId: req.user._id,
      status: { $in: ["running", "paused"] },
    });
    if (existing) {
      return res.status(409).json({
        error: "A Pomodoro session is already active. Reset or finish it first.",
        activeSession: serializePomodoroSession(existing),
      });
    }

    const rawType = String(req.body?.sessionType || "work");
    if (!["work", "short_break", "long_break"].includes(rawType)) {
      return res.status(400).json({ error: "Invalid sessionType" });
    }

    let taskDoc = null;
    let workspaceId = req.body?.workspaceId || null;
    if (req.body?.taskId) {
      const access = await resolveCardAccess(req.body.taskId, req.user._id);
      if (!access || !access.role) {
        return res.status(403).json({ error: "Forbidden or invalid taskId" });
      }
      taskDoc = access.card;
      workspaceId = access.board.workspaceId;
    } else if (workspaceId) {
      if (!mongoose.isValidObjectId(workspaceId)) {
        return res.status(400).json({ error: "Invalid workspaceId" });
      }
      const role = await getWorkspaceRole(req.user._id, workspaceId);
      if (!role) return res.status(403).json({ error: "Forbidden workspace" });
    }

    const freshUser = await User.findById(req.user._id).lean();
    const settings = serializePomodoroSettings(freshUser);

    let plannedDuration = getDurationSecondsForType(settings, rawType);
    if (req.body?.durationSeconds !== undefined) {
      const overrideSec = Number(req.body.durationSeconds);
      if (!Number.isFinite(overrideSec) || overrideSec < 1 || overrideSec > 7200) {
        return res.status(400).json({ error: "durationSeconds must be between 1 and 7200" });
      }
      plannedDuration = Math.floor(overrideSec);
    }

    const now = new Date();
    const endsAt = new Date(now.getTime() + plannedDuration * 1000);
    const created = await PomodoroSession.create({
      userId: req.user._id,
      workspaceId: workspaceId || null,
      taskId: taskDoc ? taskDoc._id : null,
      taskTitleSnapshot: taskDoc ? taskDoc.title : null,
      sessionType: rawType,
      plannedDuration,
      duration: 0,
      startedAt: now,
      pausedAt: null,
      elapsedBeforePause: 0,
      endsAt,
      status: "running",
    });
    await created.populate("taskId", "title");

    const dto = serializePomodoroSession(created, now.getTime());
    io.to(`user_${String(req.user._id)}`).emit("pomodoro_updated", {
      type: "started",
      session: dto,
    });
    return res.status(201).json({
      session: dto,
      serverNow: now.toISOString(),
    });
  });

  app.post("/api/pomodoro/:sessionId/pause", requireAuth, async (req, res) => {
    const { sessionId } = req.params;
    if (!mongoose.isValidObjectId(sessionId)) {
      return res.status(404).json({ error: "Pomodoro session not found" });
    }
    const session = await PomodoroSession.findById(sessionId);
    if (!session) return res.status(404).json({ error: "Pomodoro session not found" });
    if (String(session.userId) !== String(req.user._id)) {
      return res.status(403).json({ error: "Forbidden" });
    }
    if (session.status !== "running") {
      return res.status(400).json({ error: "Pomodoro session is not running" });
    }

    const now = new Date();
    const remainingSec = session.endsAt
      ? Math.max(0, Math.ceil((new Date(session.endsAt).getTime() - now.getTime()) / 1000))
      : 0;
    const elapsedBeforePause = Math.max(
      0,
      Math.min(session.plannedDuration, session.plannedDuration - remainingSec)
    );

    session.elapsedBeforePause = elapsedBeforePause;
    session.pausedAt = now;
    session.endsAt = null;
    session.status = "paused";
    await session.save();
    await session.populate("taskId", "title");

    const dto = serializePomodoroSession(session, now.getTime());
    io.to(`user_${String(req.user._id)}`).emit("pomodoro_updated", {
      type: "paused",
      session: dto,
    });
    return res.json({ session: dto, serverNow: now.toISOString() });
  });

  app.post("/api/pomodoro/:sessionId/resume", requireAuth, async (req, res) => {
    const { sessionId } = req.params;
    if (!mongoose.isValidObjectId(sessionId)) {
      return res.status(404).json({ error: "Pomodoro session not found" });
    }
    const session = await PomodoroSession.findById(sessionId);
    if (!session) return res.status(404).json({ error: "Pomodoro session not found" });
    if (String(session.userId) !== String(req.user._id)) {
      return res.status(403).json({ error: "Forbidden" });
    }
    if (session.status !== "paused") {
      return res.status(400).json({ error: "Pomodoro session is not paused" });
    }

    const now = new Date();
    const remainingSec = Math.max(
      1,
      Number(session.plannedDuration) - (Number(session.elapsedBeforePause) || 0)
    );
    session.endsAt = new Date(now.getTime() + remainingSec * 1000);
    session.pausedAt = null;
    session.status = "running";
    await session.save();
    await session.populate("taskId", "title");

    const dto = serializePomodoroSession(session, now.getTime());
    io.to(`user_${String(req.user._id)}`).emit("pomodoro_updated", {
      type: "resumed",
      session: dto,
    });
    return res.json({ session: dto, serverNow: now.toISOString() });
  });

  app.post("/api/pomodoro/:sessionId/complete", requireAuth, async (req, res) => {
    const { sessionId } = req.params;
    if (!mongoose.isValidObjectId(sessionId)) {
      return res.status(404).json({ error: "Pomodoro session not found" });
    }

    const now = new Date();
    const current = await PomodoroSession.findById(sessionId);
    if (!current) return res.status(404).json({ error: "Pomodoro session not found" });
    if (String(current.userId) !== String(req.user._id)) {
      return res.status(403).json({ error: "Forbidden" });
    }

    // If session already finished earlier, return idempotent result
    if (current.status === "completed") {
      const freshUser = await User.findById(req.user._id).lean();
      const settings = serializePomodoroSettings(freshUser);
      await current.populate("taskId", "title");
      return res.json({
        completedSession: serializePomodoroSession(current, now.getTime()),
        nextSessionType: computeNextPomodoroType(
          current.sessionType,
          settings.workCyclesCompleted
        ),
        settings,
        serverNow: now.toISOString(),
      });
    }

    if (!["running", "paused"].includes(current.status)) {
      return res.status(400).json({ error: "Pomodoro session was already cancelled" });
    }

    const completed = await PomodoroSession.findOneAndUpdate(
      { _id: current._id, userId: req.user._id, status: { $in: ["running", "paused"] } },
      {
        $set: {
          status: "completed",
          duration: current.plannedDuration,
          completedAt: now,
          elapsedBeforePause: current.plannedDuration,
          endsAt: null,
          pausedAt: null,
        },
      },
      { new: true }
    ).populate("taskId", "title");

    let updatedUser = await User.findById(req.user._id);
    if (completed && completed.sessionType === "work") {
      updatedUser = await User.findByIdAndUpdate(
        req.user._id,
        { $inc: { "pomodoroSettings.workCyclesCompleted": 1 } },
        { new: true }
      );
    }

    const settings = serializePomodoroSettings(updatedUser);
    const nextSessionType = computeNextPomodoroType(
      completed.sessionType,
      settings.workCyclesCompleted
    );

    const dto = serializePomodoroSession(completed, now.getTime());
    io.to(`user_${String(req.user._id)}`).emit("pomodoro_updated", {
      type: "completed",
      session: dto,
      nextSessionType,
      settings,
    });
    io.to(`user_${String(req.user._id)}`).emit("productivity_updated", {
      scope: "pomodoro",
    });

    return res.json({
      completedSession: dto,
      nextSessionType,
      settings,
      serverNow: now.toISOString(),
    });
  });

  app.post("/api/pomodoro/:sessionId/reset", requireAuth, async (req, res) => {
    const { sessionId } = req.params;
    if (!mongoose.isValidObjectId(sessionId)) {
      return res.status(404).json({ error: "Pomodoro session not found" });
    }
    const session = await PomodoroSession.findById(sessionId);
    if (!session) return res.status(404).json({ error: "Pomodoro session not found" });
    if (String(session.userId) !== String(req.user._id)) {
      return res.status(403).json({ error: "Forbidden" });
    }
    if (!["running", "paused"].includes(session.status)) {
      return res.json({ ok: true });
    }

    session.status = "cancelled";
    session.endsAt = null;
    session.pausedAt = null;
    await session.save();

    io.to(`user_${String(req.user._id)}`).emit("pomodoro_updated", {
      type: "reset",
      sessionId: String(session._id),
    });

    return res.json({ ok: true, sessionId: String(session._id) });
  });

  // -------------------------------------------------------------------------
  // 4. DAILY GOALS ROUTES (Strict Private Default + Historical Records)
  // -------------------------------------------------------------------------
  app.get("/api/productivity/goals/today", requireAuth, async (req, res) => {
    const tzOffsetMinutes = normalizeTzOffsetMinutes(req.query.tzOffsetMinutes);
    const dateKey = parseDateKey(req.query.date, tzOffsetMinutes);
    const data = await buildGoalWithProgress({
      userId: req.user._id,
      dateKey,
      tzOffsetMinutes,
    });
    return res.json({ ...data, serverNow: new Date().toISOString() });
  });

  app.put("/api/productivity/goals/today", requireAuth, async (req, res) => {
    const tzOffsetMinutes = normalizeTzOffsetMinutes(req.body?.tzOffsetMinutes);
    const dateKey = parseDateKey(req.body?.date, tzOffsetMinutes);
    const { taskTarget, focusTimeTarget, pomodoroTarget, shareWithTeam } = req.body ?? {};

    const update = {};
    if (taskTarget !== undefined) {
      const val = Number(taskTarget);
      if (!Number.isFinite(val) || val < 1 || val > 100) {
        return res.status(400).json({ error: "taskTarget must be between 1 and 100" });
      }
      update.taskTarget = Math.round(val);
    }
    if (focusTimeTarget !== undefined) {
      const val = Number(focusTimeTarget);
      if (!Number.isFinite(val) || val < 10 || val > 1440) {
        return res
          .status(400)
          .json({ error: "focusTimeTarget must be between 10 and 1440 minutes" });
      }
      update.focusTimeTarget = Math.round(val);
    }
    if (pomodoroTarget !== undefined) {
      const val = Number(pomodoroTarget);
      if (!Number.isFinite(val) || val < 1 || val > 60) {
        return res.status(400).json({ error: "pomodoroTarget must be between 1 and 60" });
      }
      update.pomodoroTarget = Math.round(val);
    }
    if (shareWithTeam !== undefined) {
      update.shareWithTeam = Boolean(shareWithTeam);
    }

    const existing = await DailyGoal.findOne({ userId: req.user._id, date: dateKey });
    if (existing) {
      Object.assign(existing, update);
      await existing.save();
    } else {
      const previous = await DailyGoal.findOne({ userId: req.user._id })
        .sort({ date: -1 })
        .lean();
      await DailyGoal.create({
        userId: req.user._id,
        date: dateKey,
        taskTarget: update.taskTarget ?? previous?.taskTarget ?? 5,
        focusTimeTarget: update.focusTimeTarget ?? previous?.focusTimeTarget ?? 240,
        pomodoroTarget: update.pomodoroTarget ?? previous?.pomodoroTarget ?? 8,
        shareWithTeam:
          update.shareWithTeam !== undefined
            ? update.shareWithTeam
            : Boolean(previous?.shareWithTeam),
      });
    }

    const data = await buildGoalWithProgress({
      userId: req.user._id,
      dateKey,
      tzOffsetMinutes,
    });
    io.to(`user_${String(req.user._id)}`).emit("productivity_updated", {
      scope: "goals",
      goal: data.goal,
      progress: data.progress,
    });
    return res.json({ ...data, serverNow: new Date().toISOString() });
  });

  app.get("/api/productivity/goals/history", requireAuth, async (req, res) => {
    const tzOffsetMinutes = normalizeTzOffsetMinutes(req.query.tzOffsetMinutes);
    const days = Number(req.query.days || 14);
    const history = await buildGoalsHistory({
      userId: req.user._id,
      tzOffsetMinutes,
      days,
    });
    return res.json(history);
  });

  app.get("/api/workspaces/:workspaceId/goals/shared", requireAuth, async (req, res) => {
    const { workspaceId } = req.params;
    if (!mongoose.isValidObjectId(workspaceId)) {
      return res.status(404).json({ error: "Workspace not found" });
    }
    const role = await getWorkspaceRole(req.user._id, workspaceId);
    if (!role) {
      return res.status(403).json({ error: "Forbidden: not a workspace member" });
    }
    const tzOffsetMinutes = normalizeTzOffsetMinutes(req.query.tzOffsetMinutes);
    const dateKey = parseDateKey(req.query.date, tzOffsetMinutes);
    const sharedGoals = await getSharedWorkspaceGoals({
      workspaceId,
      dateKey,
      tzOffsetMinutes,
    });
    return res.json({ sharedGoals });
  });

  // -------------------------------------------------------------------------
  // 5. AUTOMATIC REMINDER SYSTEM ROUTES
  // -------------------------------------------------------------------------
  app.get("/api/cards/:cardId/reminders", requireAuth, async (req, res) => {
    const access = await resolveCardAccess(req.params.cardId, req.user._id);
    if (!access) return res.status(404).json({ error: "Task not found" });
    if (!access.role) {
      return res.status(403).json({ error: "Forbidden: not a workspace member" });
    }

    const reminders = await Reminder.find({
      taskId: access.card._id,
      status: { $ne: "cancelled" },
    })
      .sort({ reminderTime: 1 })
      .populate("userId", "email name avatarColor")
      .populate("taskId", "title dueDate isCompleted");

    return res.json({ reminders: reminders.map(serializeReminder) });
  });

  app.post("/api/cards/:cardId/reminders", requireAuth, async (req, res) => {
    const access = await resolveCardAccess(req.params.cardId, req.user._id);
    if (!access) return res.status(404).json({ error: "Task not found" });
    if (!access.role || !EDITABLE_ROLES.has(access.role)) {
      return res.status(403).json({ error: "Forbidden: Viewers cannot configure reminders" });
    }

    if (access.card.isCompleted) {
      return res
        .status(400)
        .json({ error: "Completed tasks cannot have active reminders scheduled" });
    }

    const notificationType = String(req.body?.notificationType || "");
    if (!REMINDER_TYPES.includes(notificationType)) {
      return res.status(400).json({ error: "Invalid reminder notificationType" });
    }

    let reminderTime = null;
    const offsetMinutes = REMINDER_OFFSET_MINUTES[notificationType] ?? null;

    if (notificationType === "custom") {
      if (!req.body?.customReminderTime) {
        return res
          .status(400)
          .json({ error: "customReminderTime is required for custom reminders" });
      }
      const parsed = new Date(req.body.customReminderTime);
      if (Number.isNaN(parsed.getTime())) {
        return res.status(400).json({ error: "Invalid customReminderTime format" });
      }
      reminderTime = parsed;
    } else {
      if (!access.card.dueDate) {
        return res
          .status(400)
          .json({ error: "Task must have a due date before scheduling a relative reminder" });
      }
      reminderTime = new Date(
        new Date(access.card.dueDate).getTime() - offsetMinutes * 60_000
      );
    }

    if (reminderTime.getTime() < Date.now() - 60_000) {
      return res.status(400).json({
        error: "Reminder time is already in the past. Choose a closer reminder or custom time.",
      });
    }

    // Deliver to assigned workspace member if present, otherwise the creator
    const recipientUserId = access.card.assigneeId || req.user._id;
    const recipientIsMember = await WorkspaceMember.exists({
      workspaceId: access.board.workspaceId,
      userId: recipientUserId,
    });
    if (!recipientIsMember) {
      return res.status(400).json({ error: "Assigned recipient is not a workspace member" });
    }

    try {
      const created = await Reminder.create({
        taskId: access.card._id,
        boardId: access.board._id,
        workspaceId: access.board.workspaceId,
        userId: recipientUserId,
        createdBy: req.user._id,
        reminderTime,
        offsetMinutes,
        notificationType,
        status: "pending",
      });
      await created.populate("userId", "email name avatarColor");
      await created.populate("taskId", "title dueDate isCompleted");

      const dto = serializeReminder(created);
      io.to(`workspace_${String(access.board.workspaceId)}`).emit("reminders_updated", {
        workspaceId: String(access.board.workspaceId),
        taskId: String(access.card._id),
        reminder: dto,
      });
      return res.status(201).json({ reminder: dto });
    } catch (err) {
      if (err?.code === 11000) {
        return res
          .status(409)
          .json({ error: "This reminder is already configured for the task." });
      }
      throw err;
    }
  });

  app.delete("/api/reminders/:reminderId", requireAuth, async (req, res) => {
    const { reminderId } = req.params;
    if (!mongoose.isValidObjectId(reminderId)) {
      return res.status(404).json({ error: "Reminder not found" });
    }
    const rem = await Reminder.findById(reminderId);
    if (!rem) return res.status(404).json({ error: "Reminder not found" });

    const role = await getWorkspaceRole(req.user._id, rem.workspaceId);
    if (!role || !EDITABLE_ROLES.has(role)) {
      return res.status(403).json({ error: "Forbidden: Viewers cannot remove reminders" });
    }

    rem.status = "cancelled";
    await rem.save();

    io.to(`workspace_${String(rem.workspaceId)}`).emit("reminders_updated", {
      workspaceId: String(rem.workspaceId),
      taskId: String(rem.taskId),
      reminderId: String(rem._id),
      status: "cancelled",
    });

    return res.json({ deletedId: String(rem._id) });
  });

  app.get("/api/workspaces/:workspaceId/reminders/upcoming", requireAuth, async (req, res) => {
    const { workspaceId } = req.params;
    if (!mongoose.isValidObjectId(workspaceId)) {
      return res.status(404).json({ error: "Workspace not found" });
    }
    const role = await getWorkspaceRole(req.user._id, workspaceId);
    if (!role) return res.status(403).json({ error: "Forbidden" });

    const scope = String(req.query.scope || "mine");
    const filter = {
      workspaceId,
      status: { $in: ["pending", "failed"] },
    };
    if (scope !== "all") {
      filter.userId = req.user._id;
    }

    const reminders = await Reminder.find(filter)
      .sort({ reminderTime: 1 })
      .limit(50)
      .populate("userId", "email name avatarColor")
      .populate("taskId", "title dueDate isCompleted");

    return res.json({
      reminders: reminders
        .filter((r) => !r.taskId?.isCompleted)
        .map(serializeReminder),
    });
  });

  app.post("/api/reminders/process-due", requireAuth, async (_req, res) => {
    if (!reminderScheduler) {
      return res.status(503).json({ error: "Reminder scheduler unavailable" });
    }
    const summary = await reminderScheduler.runOnce();
    return res.json(summary);
  });

  // -------------------------------------------------------------------------
  // 6. PRODUCTIVITY DASHBOARD AGGREGATOR
  // -------------------------------------------------------------------------
  app.get("/api/boards/:boardId/productivity-dashboard", requireAuth, async (req, res) => {
    const { boardId } = req.params;
    if (!mongoose.isValidObjectId(boardId)) {
      return res.status(404).json({ error: "Board not found" });
    }
    const board = await Board.findById(boardId);
    if (!board) return res.status(404).json({ error: "Board not found" });
    const role = await getWorkspaceRole(req.user._id, board.workspaceId);
    if (!role) return res.status(403).json({ error: "Forbidden" });

    const tzOffsetMinutes = normalizeTzOffsetMinutes(req.query.tzOffsetMinutes);
    const todayKey = parseDateKey(req.query.date, tzOffsetMinutes);
    const { dayStart: todayStart, dayEnd: todayEnd } = getDayBoundsFromDateKey(
      todayKey,
      tzOffsetMinutes
    );
    const weekStartKey = getWeekStartDateKey(todayKey);
    const { dayStart: weekStart } = getDayBoundsFromDateKey(weekStartKey, tzOffsetMinutes);
    const { dayEnd: next7End } = getDayBoundsFromDateKey(
      addDaysToDateKey(todayKey, 7),
      tzOffsetMinutes
    );

    const lists = await List.find({ boardId: board._id }).sort({ position: 1 }).lean();
    const listMap = new Map(lists.map((l) => [String(l._id), l]));
    const cards = await Card.find({ listId: { $in: lists.map((l) => l._id) } })
      .sort({ dueDate: 1, position: 1 })
      .populate("assigneeId", "email name avatarColor");

    const nowMs = Date.now();
    const todaysTasks = [];
    const upcomingDeadlines = [];
    const overdueTasks = [];

    for (const c of cards) {
      const lst = listMap.get(String(c.listId));
      const status = deriveTaskCalendarStatus(c, lst?.title || "");
      const dto = serializeCard(c);
      const enriched = { ...dto, listTitle: lst?.title || "", calendarStatus: status };

      const dueMs = c.dueDate ? new Date(c.dueDate).getTime() : null;
      const completedToday =
        status === "completed" &&
        c.completedAt &&
        new Date(c.completedAt).getTime() >= todayStart.getTime() &&
        new Date(c.completedAt).getTime() < todayEnd.getTime();
      const dueToday =
        dueMs !== null && dueMs >= todayStart.getTime() && dueMs < todayEnd.getTime();

      if (dueToday || completedToday) {
        todaysTasks.push(enriched);
      }

      if (status !== "completed" && dueMs !== null) {
        if (dueMs < nowMs) {
          overdueTasks.push(enriched);
        } else if (dueMs >= todayEnd.getTime() && dueMs < next7End.getTime()) {
          upcomingDeadlines.push(enriched);
        }
      }
    }

    const [
      todayStats,
      weekStats,
      goalSummary,
      upcomingRemindersDocs,
      activeTimerDoc,
      pomodoroCheck,
    ] = await Promise.all([
      computeUserWindowStats({ userId: req.user._id, startDate: todayStart, endDate: todayEnd, nowMs }),
      computeUserWindowStats({ userId: req.user._id, startDate: weekStart, endDate: todayEnd, nowMs }),
      buildGoalWithProgress({ userId: req.user._id, dateKey: todayKey, tzOffsetMinutes }),
      Reminder.find({
        workspaceId: board.workspaceId,
        userId: req.user._id,
        status: { $in: ["pending", "failed"] },
      })
        .sort({ reminderTime: 1 })
        .limit(12)
        .populate("userId", "email name avatarColor")
        .populate("taskId", "title dueDate isCompleted"),
      TimeEntry.findOne({
        userId: req.user._id,
        status: { $in: ["running", "paused"] },
      })
        .populate("userId", "email name avatarColor")
        .populate("taskId", "title"),
      finalizeExpiredPomodoroIfNeeded(req.user),
    ]);

    return res.json({
      date: todayKey,
      todaysTasks,
      upcomingDeadlines,
      overdueTasks,
      focusStats: {
        todayFocusSeconds: todayStats.totalFocusSeconds,
        todayTimeTrackerSeconds: todayStats.timeTrackerSeconds,
        todayPomodoroSeconds: todayStats.pomodoroFocusSeconds,
        weekFocusSeconds: weekStats.totalFocusSeconds,
      },
      pomodoroStats: {
        todayCompletedSessions: todayStats.pomodoroSessions,
        weekCompletedSessions: weekStats.pomodoroSessions,
        activeSession: pomodoroCheck.activeSession,
      },
      dailyGoal: goalSummary,
      upcomingReminders: upcomingRemindersDocs
        .filter((r) => !r.taskId?.isCompleted)
        .map(serializeReminder),
      activeTimer: activeTimerDoc ? serializeTimeEntry(activeTimerDoc, nowMs) : null,
      serverNow: new Date(nowMs).toISOString(),
    });
  });
}
