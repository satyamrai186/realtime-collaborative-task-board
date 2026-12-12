import mongoose from "mongoose";
import {
  Board,
  Card,
  DailyGoal,
  List,
  PomodoroSession,
  Reminder,
  TimeEntry,
  WorkspaceMember,
  computeLiveTimeEntryDuration,
  deriveAvatarColor,
  deriveDisplayName,
  serializeDailyGoal,
  serializeTimeEntry,
} from "./models.js";

export const REMINDER_OFFSET_MINUTES = {
  before_24h: 24 * 60,
  before_12h: 12 * 60,
  before_1h: 60,
  before_15m: 15,
  custom: null,
};

export function isDoneListTitle(title = "") {
  return /\b(done|completed?|finished|closed)\b/i.test(String(title));
}

export function deriveTaskCalendarStatus(card, listTitle = "") {
  if (card?.isCompleted || isDoneListTitle(listTitle)) {
    return "completed";
  }
  if (/\b(in\s*progress|doing|active|working|review)\b/i.test(String(listTitle))) {
    return "in_progress";
  }
  return "pending";
}

export function normalizeTzOffsetMinutes(raw) {
  if (raw === undefined || raw === null || raw === "") return 0;
  const num = Number(raw);
  if (!Number.isFinite(num)) return 0;
  return Math.max(-840, Math.min(840, Math.trunc(num)));
}

export function formatDateKeyForOffset(dateInput = Date.now(), tzOffsetMinutes = 0) {
  const ms = typeof dateInput === "number" ? dateInput : new Date(dateInput).getTime();
  const offset = normalizeTzOffsetMinutes(tzOffsetMinutes);
  return new Date(ms - offset * 60_000).toISOString().slice(0, 10);
}

export function parseDateKey(dateStr, tzOffsetMinutes = 0) {
  if (typeof dateStr === "string" && /^\d{4}-\d{2}-\d{2}$/.test(dateStr.trim())) {
    return dateStr.trim();
  }
  return formatDateKeyForOffset(Date.now(), tzOffsetMinutes);
}

export function getDayBoundsFromDateKey(dateKey, tzOffsetMinutes = 0) {
  const [y, m, d] = dateKey.split("-").map(Number);
  const offset = normalizeTzOffsetMinutes(tzOffsetMinutes);
  const startMs = Date.UTC(y, m - 1, d, 0, 0, 0, 0) + offset * 60_000;
  return {
    dateKey,
    dayStart: new Date(startMs),
    dayEnd: new Date(startMs + 24 * 60 * 60 * 1000),
  };
}

export function addDaysToDateKey(dateKey, deltaDays) {
  const [y, m, d] = dateKey.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays, 0, 0, 0, 0));
  return dt.toISOString().slice(0, 10);
}

export function getWeekStartDateKey(dateKey) {
  const [y, m, d] = dateKey.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d, 0, 0, 0, 0));
  const dayOfWeek = dt.getUTCDay(); // 0=Sun..6=Sat
  const diffToMonday = dayOfWeek === 0 ? -6 : 1 - dayOfWeek;
  return addDaysToDateKey(dateKey, diffToMonday);
}

export async function ensureProductivityIndexes() {
  await Promise.all([
    TimeEntry.syncIndexes(),
    PomodoroSession.syncIndexes(),
    DailyGoal.syncIndexes(),
    Reminder.syncIndexes(),
  ]);
}

export async function getUserWorkspaceIds(userId) {
  const memberships = await WorkspaceMember.find({ userId })
    .select("workspaceId")
    .lean();
  return memberships.map((m) => m.workspaceId);
}

export async function computeUserWindowStats({
  userId,
  startDate,
  endDate,
  nowMs = Date.now(),
}) {
  const workspaceIds = await getUserWorkspaceIds(userId);
  const boards =
    workspaceIds.length > 0
      ? await Board.find({ workspaceId: { $in: workspaceIds } }).select("_id").lean()
      : [];
  const boardIds = boards.map((b) => b._id);
  const lists =
    boardIds.length > 0
      ? await List.find({ boardId: { $in: boardIds } }).select("_id").lean()
      : [];
  const listIds = lists.map((l) => l._id);

  const [completedTasksCount, timeEntries, completedPomodoros] = await Promise.all([
    listIds.length > 0
      ? Card.countDocuments({
          listId: { $in: listIds },
          isCompleted: true,
          completedBy: userId,
          completedAt: { $gte: startDate, $lt: endDate },
        })
      : 0,
    TimeEntry.find({
      userId,
      $or: [
        { endTime: { $gte: startDate, $lt: endDate } },
        { status: { $in: ["running", "paused"] }, startTime: { $lt: endDate } },
      ],
    }).lean(),
    PomodoroSession.find({
      userId,
      sessionType: "work",
      status: "completed",
      completedAt: { $gte: startDate, $lt: endDate },
    }).lean(),
  ]);

  let timeTrackerSeconds = 0;
  for (const entry of timeEntries) {
    if (entry.status === "stopped") {
      timeTrackerSeconds += Number(entry.duration) || 0;
    } else if (
      new Date(entry.startTime).getTime() >= startDate.getTime() &&
      new Date(entry.startTime).getTime() < endDate.getTime()
    ) {
      timeTrackerSeconds += computeLiveTimeEntryDuration(entry, nowMs);
    }
  }

  let pomodoroFocusSeconds = 0;
  for (const sess of completedPomodoros) {
    pomodoroFocusSeconds += Number(sess.duration) || 0;
  }

  const totalFocusSeconds = timeTrackerSeconds + pomodoroFocusSeconds;
  return {
    completedTasks: Number(completedTasksCount) || 0,
    timeTrackerSeconds,
    pomodoroFocusSeconds,
    totalFocusSeconds,
    focusMinutes: Math.round((totalFocusSeconds / 60) * 10) / 10,
    pomodoroSessions: completedPomodoros.length,
  };
}

export async function getOrCreateDailyGoal({ userId, dateKey }) {
  let goal = await DailyGoal.findOne({ userId, date: dateKey });
  if (goal) return goal;

  const previous = await DailyGoal.findOne({ userId }).sort({ date: -1 }).lean();
  const defaults = {
    taskTarget: previous?.taskTarget ?? 5,
    focusTimeTarget: previous?.focusTimeTarget ?? 240,
    pomodoroTarget: previous?.pomodoroTarget ?? 8,
    shareWithTeam: Boolean(previous?.shareWithTeam),
  };

  try {
    goal = await DailyGoal.create({
      userId,
      date: dateKey,
      ...defaults,
    });
    return goal;
  } catch (err) {
    if (err?.code === 11000) {
      return DailyGoal.findOne({ userId, date: dateKey });
    }
    throw err;
  }
}

export async function buildGoalWithProgress({ userId, dateKey, tzOffsetMinutes = 0 }) {
  const goal = await getOrCreateDailyGoal({ userId, dateKey });
  const { dayStart, dayEnd } = getDayBoundsFromDateKey(dateKey, tzOffsetMinutes);
  const progress = await computeUserWindowStats({
    userId,
    startDate: dayStart,
    endDate: dayEnd,
  });

  const taskPct = Math.min(100, Math.round((progress.completedTasks / goal.taskTarget) * 100));
  const focusPct = Math.min(100, Math.round((progress.focusMinutes / goal.focusTimeTarget) * 100));
  const pomodoroPct = Math.min(
    100,
    Math.round((progress.pomodoroSessions / goal.pomodoroTarget) * 100)
  );
  const overallPct = Math.round((taskPct + focusPct + pomodoroPct) / 3);
  const allAchieved = taskPct >= 100 && focusPct >= 100 && pomodoroPct >= 100;

  return {
    goal: serializeDailyGoal(goal),
    progress: {
      ...progress,
      taskPct,
      focusPct,
      pomodoroPct,
      overallPct,
      allAchieved,
    },
  };
}

export async function buildGoalsHistory({ userId, tzOffsetMinutes = 0, days = 14 }) {
  const todayKey = formatDateKeyForOffset(Date.now(), tzOffsetMinutes);
  const count = Math.max(1, Math.min(30, Number(days) || 14));
  const startKey = addDaysToDateKey(todayKey, -(count - 1));

  const savedGoals = await DailyGoal.find({
    userId,
    date: { $gte: startKey, $lte: todayKey },
  }).lean();
  const goalByDate = new Map(savedGoals.map((g) => [g.date, g]));
  const latestGoal =
    (await DailyGoal.findOne({ userId }).sort({ date: -1 }).lean()) || {
      taskTarget: 5,
      focusTimeTarget: 240,
      pomodoroTarget: 8,
    };

  const daily = [];
  for (let i = 0; i < count; i += 1) {
    const dKey = addDaysToDateKey(todayKey, -i);
    const { dayStart, dayEnd } = getDayBoundsFromDateKey(dKey, tzOffsetMinutes);
    const stats = await computeUserWindowStats({ userId, startDate: dayStart, endDate: dayEnd });
    const g = goalByDate.get(dKey) || latestGoal;
    const taskTarget = Number(g.taskTarget) || 5;
    const focusTimeTarget = Number(g.focusTimeTarget) || 240;
    const pomodoroTarget = Number(g.pomodoroTarget) || 8;
    const taskPct = Math.min(100, Math.round((stats.completedTasks / taskTarget) * 100));
    const focusPct = Math.min(100, Math.round((stats.focusMinutes / focusTimeTarget) * 100));
    const pomodoroPct = Math.min(100, Math.round((stats.pomodoroSessions / pomodoroTarget) * 100));
    daily.push({
      date: dKey,
      taskTarget,
      focusTimeTarget,
      pomodoroTarget,
      ...stats,
      overallPct: Math.round((taskPct + focusPct + pomodoroPct) / 3),
      achieved: taskPct >= 100 && focusPct >= 100 && pomodoroPct >= 100,
    });
  }

  const weekStartKey = getWeekStartDateKey(todayKey);
  const { dayStart: weekStart } = getDayBoundsFromDateKey(weekStartKey, tzOffsetMinutes);
  const { dayEnd: todayEnd } = getDayBoundsFromDateKey(todayKey, tzOffsetMinutes);
  const weekStats = await computeUserWindowStats({ userId, startDate: weekStart, endDate: todayEnd });

  const monthStartKey = `${todayKey.slice(0, 8)}01`;
  const { dayStart: monthStart } = getDayBoundsFromDateKey(monthStartKey, tzOffsetMinutes);
  const monthStats = await computeUserWindowStats({
    userId,
    startDate: monthStart,
    endDate: todayEnd,
  });

  const daysInWeekSoFar = daily.filter((d) => d.date >= weekStartKey).length || 1;
  const daysInMonthSoFar = Number(todayKey.slice(8, 10)) || 1;

  return {
    daily,
    weekly: {
      startDate: weekStartKey,
      endDate: todayKey,
      ...weekStats,
      goalsMetDays: daily.filter((d) => d.date >= weekStartKey && d.achieved).length,
      taskTarget: (Number(latestGoal.taskTarget) || 5) * daysInWeekSoFar,
      focusTimeTarget: (Number(latestGoal.focusTimeTarget) || 240) * daysInWeekSoFar,
      pomodoroTarget: (Number(latestGoal.pomodoroTarget) || 8) * daysInWeekSoFar,
    },
    monthly: {
      startDate: monthStartKey,
      endDate: todayKey,
      ...monthStats,
      goalsMetDays: daily.filter((d) => d.date >= monthStartKey && d.achieved).length,
      taskTarget: (Number(latestGoal.taskTarget) || 5) * daysInMonthSoFar,
      focusTimeTarget: (Number(latestGoal.focusTimeTarget) || 240) * daysInMonthSoFar,
      pomodoroTarget: (Number(latestGoal.pomodoroTarget) || 8) * daysInMonthSoFar,
    },
  };
}

export async function buildWorkspaceTimeReports({
  workspaceId,
  period = "weekly",
  dateKey,
  tzOffsetMinutes = 0,
  filterUserId = null,
  filterTaskId = null,
}) {
  const effectiveDateKey = parseDateKey(dateKey, tzOffsetMinutes);
  const { dayStart: todayStart, dayEnd: todayEnd } = getDayBoundsFromDateKey(
    effectiveDateKey,
    tzOffsetMinutes
  );
  const weekStartKey = getWeekStartDateKey(effectiveDateKey);
  const { dayStart: weekStart } = getDayBoundsFromDateKey(weekStartKey, tzOffsetMinutes);
  const { dayEnd: weekEnd } = getDayBoundsFromDateKey(
    addDaysToDateKey(weekStartKey, 6),
    tzOffsetMinutes
  );

  const query = { workspaceId };
  if (filterUserId && mongoose.isValidObjectId(filterUserId)) {
    query.userId = filterUserId;
  }
  if (filterTaskId && mongoose.isValidObjectId(filterTaskId)) {
    query.taskId = filterTaskId;
  }
  if (period === "daily") {
    query.startTime = { $gte: todayStart, $lt: todayEnd };
  } else if (period === "weekly") {
    query.startTime = { $gte: weekStart, $lt: weekEnd };
  }

  const nowMs = Date.now();
  const docs = await TimeEntry.find(query)
    .sort({ startTime: -1, _id: -1 })
    .limit(300)
    .populate("userId", "email name avatarColor")
    .populate("taskId", "title");

  const entries = docs.map((d) => serializeTimeEntry(d, nowMs));

  const taskTotalsMap = new Map();
  const memberTotalsMap = new Map();
  let periodSeconds = 0;

  for (const e of entries) {
    periodSeconds += e.duration;

    if (!taskTotalsMap.has(e.taskId)) {
      taskTotalsMap.set(e.taskId, {
        taskId: e.taskId,
        taskTitle: e.taskTitle,
        totalDuration: 0,
        entryCount: 0,
      });
    }
    const tAcc = taskTotalsMap.get(e.taskId);
    tAcc.totalDuration += e.duration;
    tAcc.entryCount += 1;

    if (!memberTotalsMap.has(e.userId)) {
      memberTotalsMap.set(e.userId, {
        userId: e.userId,
        memberName: e.memberName,
        memberEmail: e.memberEmail,
        memberAvatarColor: e.memberAvatarColor,
        totalDuration: 0,
        entryCount: 0,
      });
    }
    const mAcc = memberTotalsMap.get(e.userId);
    mAcc.totalDuration += e.duration;
    mAcc.entryCount += 1;
  }

  const allWorkspaceEntries = await TimeEntry.find({ workspaceId })
    .select("startTime duration status lastResumedAt")
    .lean();

  let dailyTotalSeconds = 0;
  let weeklyTotalSeconds = 0;
  for (const row of allWorkspaceEntries) {
    const startMs = new Date(row.startTime).getTime();
    const sec = computeLiveTimeEntryDuration(row, nowMs);
    if (startMs >= todayStart.getTime() && startMs < todayEnd.getTime()) {
      dailyTotalSeconds += sec;
    }
    if (startMs >= weekStart.getTime() && startMs < weekEnd.getTime()) {
      weeklyTotalSeconds += sec;
    }
  }

  return {
    period,
    date: effectiveDateKey,
    entries,
    byTask: Array.from(taskTotalsMap.values()).sort(
      (a, b) => b.totalDuration - a.totalDuration
    ),
    byMember: Array.from(memberTotalsMap.values()).sort(
      (a, b) => b.totalDuration - a.totalDuration
    ),
    summary: {
      periodSeconds,
      dailyTotalSeconds,
      weeklyTotalSeconds,
      entryCount: entries.length,
    },
  };
}

export async function getSharedWorkspaceGoals({ workspaceId, dateKey, tzOffsetMinutes = 0 }) {
  const members = await WorkspaceMember.find({ workspaceId })
    .populate("userId", "email name avatarColor")
    .lean();
  const memberIds = members.filter((m) => m.userId).map((m) => m.userId._id);
  const sharedGoals = await DailyGoal.find({
    userId: { $in: memberIds },
    date: dateKey,
    shareWithTeam: true,
  }).populate("userId", "email name avatarColor");

  const { dayStart, dayEnd } = getDayBoundsFromDateKey(dateKey, tzOffsetMinutes);
  const results = [];
  for (const goal of sharedGoals) {
    const stats = await computeUserWindowStats({
      userId: goal.userId._id,
      startDate: dayStart,
      endDate: dayEnd,
    });
    results.push({
      goal: serializeDailyGoal(goal),
      progress: {
        ...stats,
        taskPct: Math.min(100, Math.round((stats.completedTasks / goal.taskTarget) * 100)),
        focusPct: Math.min(100, Math.round((stats.focusMinutes / goal.focusTimeTarget) * 100)),
        pomodoroPct: Math.min(
          100,
          Math.round((stats.pomodoroSessions / goal.pomodoroTarget) * 100)
        ),
      },
      member: {
        userId: String(goal.userId._id),
        name: deriveDisplayName(goal.userId),
        email: goal.userId.email,
        avatarColor: goal.userId.avatarColor || deriveAvatarColor(goal.userId.email),
      },
    });
  }
  return results;
}

export async function cancelRemindersForCompletedOrDeletedCard(cardId) {
  await Reminder.updateMany(
    {
      taskId: cardId,
      status: { $in: ["pending", "processing", "failed"] },
    },
    { $set: { status: "cancelled" } }
  );
}

export async function rescheduleRemindersForCardDueDate({ card }) {
  if (!card) return;
  if (card.isCompleted) {
    await cancelRemindersForCompletedOrDeletedCard(card._id);
    return;
  }

  const relativeTypes = ["before_24h", "before_12h", "before_1h", "before_15m"];
  if (!card.dueDate) {
    await Reminder.updateMany(
      {
        taskId: card._id,
        notificationType: { $in: relativeTypes },
        status: { $in: ["pending", "processing", "failed"] },
      },
      { $set: { status: "cancelled" } }
    );
    return;
  }

  const dueMs = new Date(card.dueDate).getTime();
  const nowMs = Date.now();
  const reminders = await Reminder.find({
    taskId: card._id,
    notificationType: { $in: relativeTypes },
    status: { $in: ["pending", "failed", "delivered"] },
  });

  for (const rem of reminders) {
    const offsetMins = REMINDER_OFFSET_MINUTES[rem.notificationType];
    if (!offsetMins) continue;
    const newTriggerMs = dueMs - offsetMins * 60_000;
    const newTriggerDate = new Date(newTriggerMs);

    if (newTriggerMs === new Date(rem.reminderTime).getTime()) {
      continue;
    }

    if (newTriggerMs <= nowMs - 60_000) {
      if (rem.status !== "delivered") {
        rem.status = "cancelled";
        await rem.save();
      }
      continue;
    }

    // Due date was postponed or updated into a valid future trigger window:
    // check for duplicate active/delivered row with identical key before updating.
    const dupExists = await Reminder.exists({
      _id: { $ne: rem._id },
      taskId: rem.taskId,
      userId: card.assigneeId || rem.userId,
      notificationType: rem.notificationType,
      reminderTime: newTriggerDate,
      status: { $in: ["pending", "processing", "delivered", "failed"] },
    });
    if (dupExists) {
      if (rem.status !== "delivered") {
        rem.status = "cancelled";
        await rem.save();
      }
      continue;
    }

    rem.reminderTime = newTriggerDate;
    rem.userId = card.assigneeId || rem.userId;
    rem.status = "pending";
    rem.deliveredAt = null;
    rem.attempts = 0;
    rem.lastError = null;
    rem.nextRetryAt = null;
    await rem.save();
  }
}

export async function reassignPendingRemindersForCard({ cardId, newAssigneeId }) {
  if (!newAssigneeId) return;
  const pending = await Reminder.find({
    taskId: cardId,
    status: { $in: ["pending", "failed"] },
  });
  for (const rem of pending) {
    if (String(rem.userId) === String(newAssigneeId)) continue;
    const conflict = await Reminder.exists({
      _id: { $ne: rem._id },
      taskId: rem.taskId,
      userId: newAssigneeId,
      notificationType: rem.notificationType,
      reminderTime: rem.reminderTime,
      status: { $in: ["pending", "processing", "delivered", "failed"] },
    });
    if (conflict) {
      rem.status = "cancelled";
    } else {
      rem.userId = newAssigneeId;
    }
    await rem.save();
  }
}
