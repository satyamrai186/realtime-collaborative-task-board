import {
  Achievement,
  Board,
  Card,
  Comment,
  Conversation,
  List,
  TaskAttachment,
  TaskCompletion,
  TaskReaction,
  UploadedFile,
  User,
  UserAchievement,
  UserPoints,
  WorkspaceMember,
  ALLOWED_REACTIONS,
  deriveAvatarColor,
  deriveDisplayName,
  serializeTaskAttachment,
} from "./models.js";
import { deleteAttachmentFromDisk } from "./storage/attachmentStorage.js";

export const ACHIEVEMENT_CATALOG = [
  {
    code: "first_task",
    name: "First Task Completed",
    description: "Completed your first task in a workspace.",
    icon: "🎯",
    criteria: "Complete 1 task",
  },
  {
    code: "ten_tasks",
    name: "10 Tasks Completed",
    description: "Completed 10 tasks in this workspace.",
    icon: "⚡",
    criteria: "Complete 10 tasks",
  },
  {
    code: "fifty_tasks",
    name: "50 Tasks Completed",
    description: "Completed 50 tasks in this workspace.",
    icon: "🏆",
    criteria: "Complete 50 tasks",
  },
  {
    code: "deadline_champion",
    name: "Deadline Champion",
    description: "Completed 5 tasks on or before their deadlines.",
    icon: "⏱️",
    criteria: "Complete 5 tasks before due date",
  },
  {
    code: "team_player",
    name: "Team Player",
    description: "Actively collaborated through tasks, comments, and reactions.",
    icon: "🤝",
    criteria: "2+ completed tasks & 3+ comments/reactions",
  },
  {
    code: "productivity_master",
    name: "Productivity Master",
    description: "Reached 250+ productivity points in this workspace.",
    icon: "👑",
    criteria: "Earn 250+ productivity points",
  },
];

const SAFE_UPLOAD_MIME_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/jpg",
  "image/gif",
  "image/webp",
  "application/pdf",
  "text/plain",
  "text/csv",
  "text/markdown",
  "application/json",
  "application/zip",
  "application/x-zip-compressed",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
]);

const MAX_UPLOAD_BYTES = 5 * 1024 * 1024; // 5 MB

export function isDoneListTitle(title) {
  const norm = String(title ?? "").trim().toLowerCase();
  return norm === "done" || norm === "completed" || norm === "complete";
}

export async function ensureAchievementsSeeded() {
  for (const item of ACHIEVEMENT_CATALOG) {
    await Achievement.updateOne(
      { code: item.code },
      { $setOnInsert: item },
      { upsert: true }
    );
  }
}

export async function ensureWorkspaceGroupConversation(workspaceId, createdBy = null) {
  let group = await Conversation.findOne({ workspaceId, type: "group" });
  if (!group) {
    group = await Conversation.create({
      workspaceId,
      type: "group",
      name: "# general",
      participants: [],
      directKey: null,
      createdBy,
      lastMessageAt: new Date(),
    });
  }
  return group;
}

export function getStartOfWeekUTC(now = new Date()) {
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const day = d.getUTCDay(); // 0 = Sun, 1 = Mon
  const diffToMonday = day === 0 ? 6 : day - 1;
  d.setUTCDate(d.getUTCDate() - diffToMonday);
  return d;
}

export function getStartOfMonthUTC(now = new Date()) {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
}

export async function recalculateUserPointsAndBadges(userId, workspaceId) {
  if (!userId || !workspaceId) return null;
  await ensureAchievementsSeeded();

  const now = new Date();
  const weekStart = getStartOfWeekUTC(now);
  const monthStart = getStartOfMonthUTC(now);

  const completions = await TaskCompletion.find({
    workspaceId,
    userId,
    isActive: true,
  }).lean();

  let totalCompleted = 0;
  let weeklyCompleted = 0;
  let monthlyCompleted = 0;
  let onTimeCompleted = 0;
  let score = 0;
  let weeklyScore = 0;
  let monthlyScore = 0;

  for (const c of completions) {
    const completedAt = new Date(c.completedAt);
    const pts = Number(c.totalPoints || 0);
    totalCompleted += 1;
    score += pts;
    if (c.onTime) onTimeCompleted += 1;
    if (completedAt >= weekStart) {
      weeklyCompleted += 1;
      weeklyScore += pts;
    }
    if (completedAt >= monthStart) {
      monthlyCompleted += 1;
      monthlyScore += pts;
    }
  }

  const pointsDoc = await UserPoints.findOneAndUpdate(
    { workspaceId, userId },
    {
      $set: {
        totalCompleted,
        weeklyCompleted,
        monthlyCompleted,
        onTimeCompleted,
        score,
        weeklyScore,
        monthlyScore,
        updatedAt: now,
      },
    },
    { upsert: true, new: true }
  );

  // Determine Team Player eligibility from trusted DB engagement inside this workspace
  const wsBoardIds = await Board.find({ workspaceId }).distinct("_id");
  const wsListIds = wsBoardIds.length > 0 ? await List.find({ boardId: { $in: wsBoardIds } }).distinct("_id") : [];
  const reactionsGiven = await TaskReaction.countDocuments({ workspaceId, userId });

  let commentsPosted = 0;
  if (wsListIds.length > 0) {
    const wsCards = await Card.find({ listId: { $in: wsListIds } })
      .select("_id")
      .lean();
    if (wsCards.length > 0) {
      commentsPosted = await Comment.countDocuments({
        cardId: { $in: wsCards.map((c) => c._id) },
        userId,
      });
    }
  }

  const earnedCodes = new Set();
  if (totalCompleted >= 1) earnedCodes.add("first_task");
  if (totalCompleted >= 10) earnedCodes.add("ten_tasks");
  if (totalCompleted >= 50) earnedCodes.add("fifty_tasks");
  if (onTimeCompleted >= 5) earnedCodes.add("deadline_champion");
  if (totalCompleted >= 2 && commentsPosted + reactionsGiven >= 3) {
    earnedCodes.add("team_player");
  }
  if (score >= 250) earnedCodes.add("productivity_master");

  const catalogDocs = await Achievement.find().lean();
  const byCode = new Map(catalogDocs.map((a) => [a.code, a]));

  for (const code of earnedCodes) {
    const ach = byCode.get(code);
    if (!ach) continue;
    await UserAchievement.updateOne(
      { workspaceId, userId, achievementId: ach._id },
      {
        $setOnInsert: {
          workspaceId,
          userId,
          achievementId: ach._id,
          code,
          unlockedAt: now,
        },
      },
      { upsert: true }
    );
  }

  // Remove badges whose condition is no longer met if tasks were reopened
  await UserAchievement.deleteMany({
    workspaceId,
    userId,
    code: { $nin: Array.from(earnedCodes) },
  });

  return pointsDoc;
}

export async function syncCardCompletionPoints({
  card,
  workspaceId,
  boardId,
  actorUserId,
  isCompleted,
}) {
  const existing = await TaskCompletion.findOne({ cardId: card._id });
  const now = new Date();

  if (isCompleted) {
    // Do not recount or re-award points when card is already actively completed
    if (existing && existing.isActive) {
      return { changed: false, completion: existing };
    }

    const recipientUserId = card.assigneeId
      ? card.assigneeId._id || card.assigneeId
      : existing?.userId || actorUserId;

    const isAssigned = Boolean(card.assigneeId);
    const basePoints = isAssigned ? 15 : 10;
    const completedAt = existing?.completedAt || card.completedAt || now;
    const dueMs = card.dueDate ? new Date(card.dueDate).getTime() : null;
    const onTime = dueMs !== null && completedAt.getTime() <= dueMs;
    const bonusPoints = onTime ? 10 : 0;
    const totalPoints = basePoints + bonusPoints;

    const updated = await TaskCompletion.findOneAndUpdate(
      { cardId: card._id },
      {
        $set: {
          workspaceId,
          boardId,
          userId: recipientUserId,
          completedBy: actorUserId,
          basePoints,
          bonusPoints,
          totalPoints,
          onTime,
          isActive: true,
          completedAt,
          reopenedAt: null,
        },
      },
      { upsert: true, new: true }
    );

    await recalculateUserPointsAndBadges(recipientUserId, workspaceId);
    return { changed: true, recipientUserId, completion: updated };
  }

  // Card reopened or deleted -> deactivate completion & recalculate points
  if (existing && existing.isActive) {
    existing.isActive = false;
    existing.reopenedAt = now;
    await existing.save();
    await recalculateUserPointsAndBadges(existing.userId, workspaceId);
    return { changed: true, recipientUserId: existing.userId, completion: existing };
  }

  return { changed: false, completion: existing };
}

export async function getWorkspaceLeaderboard(workspaceId, period = "all") {
  await ensureAchievementsSeeded();

  const members = await WorkspaceMember.find({ workspaceId }).populate(
    "userId",
    "email name avatarColor"
  );
  const validMembers = members.filter((m) => m.userId);
  const memberIds = validMembers.map((m) => m.userId._id);

  // Ensure every member has an accurate UserPoints entry calculated if missing
  const [pointsRows, unlockedRows, catalogRows] = await Promise.all([
    UserPoints.find({ workspaceId, userId: { $in: memberIds } }).lean(),
    UserAchievement.find({ workspaceId, userId: { $in: memberIds } })
      .sort({ unlockedAt: 1 })
      .lean(),
    Achievement.find().lean(),
  ]);

  const pointsByUser = new Map(pointsRows.map((p) => [String(p.userId), p]));
  const achCatalogByCode = new Map(catalogRows.map((a) => [a.code, a]));
  const badgesByUser = new Map();

  for (const row of unlockedRows) {
    const uid = String(row.userId);
    const meta = achCatalogByCode.get(row.code);
    if (!meta) continue;
    if (!badgesByUser.has(uid)) badgesByUser.set(uid, []);
    badgesByUser.get(uid).push({
      code: meta.code,
      name: meta.name,
      description: meta.description,
      icon: meta.icon,
      criteria: meta.criteria,
      unlockedAt: new Date(row.unlockedAt).toISOString(),
    });
  }

  const entries = validMembers.map((m) => {
    const u = m.userId;
    const uid = String(u._id);
    const pts = pointsByUser.get(uid);
    const totalCompleted = pts?.totalCompleted ?? 0;
    const weeklyCompleted = pts?.weeklyCompleted ?? 0;
    const monthlyCompleted = pts?.monthlyCompleted ?? 0;
    const onTimeCompleted = pts?.onTimeCompleted ?? 0;
    const score = pts?.score ?? 0;
    const weeklyScore = pts?.weeklyScore ?? 0;
    const monthlyScore = pts?.monthlyScore ?? 0;

    return {
      userId: uid,
      email: u.email,
      name: deriveDisplayName(u),
      avatarColor: u.avatarColor || deriveAvatarColor(u.email),
      role: m.role,
      totalCompleted,
      weeklyCompleted,
      monthlyCompleted,
      onTimeCompleted,
      score,
      weeklyScore,
      monthlyScore,
      achievements: badgesByUser.get(uid) || [],
    };
  });

  entries.sort((a, b) => {
    if (period === "weekly") {
      return (
        b.weeklyScore - a.weeklyScore ||
        b.weeklyCompleted - a.weeklyCompleted ||
        b.score - a.score ||
        a.email.localeCompare(b.email)
      );
    }
    if (period === "monthly") {
      return (
        b.monthlyScore - a.monthlyScore ||
        b.monthlyCompleted - a.monthlyCompleted ||
        b.score - a.score ||
        a.email.localeCompare(b.email)
      );
    }
    return (
      b.score - a.score ||
      b.totalCompleted - a.totalCompleted ||
      b.onTimeCompleted - a.onTimeCompleted ||
      a.email.localeCompare(b.email)
    );
  });

  return {
    period,
    catalog: catalogRows.map((c) => ({
      code: c.code,
      name: c.name,
      description: c.description,
      icon: c.icon,
      criteria: c.criteria,
    })),
    rankings: entries.map((item, idx) => ({
      ...item,
      rank: idx + 1,
    })),
  };
}

export async function getReactionsMapForCards(cardIds) {
  if (!Array.isArray(cardIds) || cardIds.length === 0) return new Map();

  const rows = await TaskReaction.find({ cardId: { $in: cardIds } })
    .populate("userId", "email name avatarColor")
    .sort({ createdAt: 1 });

  const byCardEmoji = new Map();
  for (const row of rows) {
    const cid = String(row.cardId);
    if (!byCardEmoji.has(cid)) byCardEmoji.set(cid, new Map());
    const emojiMap = byCardEmoji.get(cid);
    if (!emojiMap.has(row.emoji)) emojiMap.set(row.emoji, []);

    const u = row.userId && typeof row.userId === "object" ? row.userId : null;
    if (u) {
      emojiMap.get(row.emoji).push({
        userId: String(u._id),
        email: u.email,
        name: deriveDisplayName(u),
        avatarColor: u.avatarColor || deriveAvatarColor(u.email),
      });
    }
  }

  const result = new Map();
  for (const cid of cardIds) {
    const key = String(cid);
    const emojiMap = byCardEmoji.get(key);
    if (!emojiMap) {
      result.set(key, []);
      continue;
    }
    const list = [];
    for (const emoji of ALLOWED_REACTIONS) {
      const users = emojiMap.get(emoji);
      if (users && users.length > 0) {
        list.push({ emoji, count: users.length, users });
      }
    }
    result.set(key, list);
  }
  return result;
}

export async function getReactionsForSingleCard(cardId) {
  const map = await getReactionsMapForCards([cardId]);
  return map.get(String(cardId)) || [];
}

export async function getAttachmentsMapForCards(cardIds) {
  if (!Array.isArray(cardIds) || cardIds.length === 0) return new Map();

  const rows = await TaskAttachment.find({ taskId: { $in: cardIds } })
    .populate("uploadedBy", "email name avatarColor")
    .sort({ createdAt: 1 });

  const result = new Map();
  for (const cid of cardIds) result.set(String(cid), []);
  for (const row of rows) {
    const key = String(row.taskId);
    if (!result.has(key)) result.set(key, []);
    result.get(key).push(serializeTaskAttachment(row));
  }
  return result;
}

export async function getAttachmentsForSingleCard(cardId) {
  const map = await getAttachmentsMapForCards([cardId]);
  return map.get(String(cardId)) || [];
}

export async function deleteTaskAttachmentsForCard(cardId) {
  const rows = await TaskAttachment.find({ taskId: cardId }).select("_id storagePath").lean();
  if (rows.length === 0) return 0;
  await TaskAttachment.deleteMany({ taskId: cardId });
  await Promise.all(rows.map((r) => deleteAttachmentFromDisk(r.storagePath)));
  return rows.length;
}

export function sanitizeFileName(rawName) {
  const base = String(rawName ?? "attachment")
    .replace(/[/\\?%*:|"<>]/g, "_")
    .trim();
  return (base || "attachment").slice(0, 120);
}

export async function validateAndSaveUploadedFile({
  workspaceId,
  uploadedBy,
  fileName,
  mimeType,
  contentBase64,
}) {
  const normalizedMime = String(mimeType ?? "").trim().toLowerCase();
  if (!SAFE_UPLOAD_MIME_TYPES.has(normalizedMime)) {
    const err = new Error(
      "Unsupported file type. Allowed: images (PNG/JPEG/GIF/WEBP), PDF, TXT, CSV, MD, JSON, ZIP, and Office docs."
    );
    err.statusCode = 400;
    throw err;
  }

  const rawB64 = String(contentBase64 ?? "").replace(/^data:[^;]+;base64,/, "").trim();
  if (!rawB64) {
    const err = new Error("File payload is empty.");
    err.statusCode = 400;
    throw err;
  }

  let buffer;
  try {
    buffer = Buffer.from(rawB64, "base64");
  } catch {
    const err = new Error("Invalid base64 file content.");
    err.statusCode = 400;
    throw err;
  }

  if (!buffer || buffer.length === 0) {
    const err = new Error("File payload is empty.");
    err.statusCode = 400;
    throw err;
  }
  if (buffer.length > MAX_UPLOAD_BYTES) {
    const err = new Error("File exceeds the 5 MB upload limit.");
    err.statusCode = 413;
    throw err;
  }

  const doc = await UploadedFile.create({
    workspaceId,
    uploadedBy,
    originalName: sanitizeFileName(fileName),
    mimeType: normalizedMime,
    size: buffer.length,
    data: buffer,
  });

  return doc;
}

export function getIceServersConfig() {
  const iceServers = [
    { urls: "stun:stun.l.google.com:19302" },
    { urls: "stun:stun1.l.google.com:19302" },
  ];

  const turnUrl = process.env.TURN_URL?.trim();
  if (turnUrl) {
    const turnEntry = { urls: turnUrl.split(",").map((s) => s.trim()).filter(Boolean) };
    if (process.env.TURN_USERNAME?.trim()) {
      turnEntry.username = process.env.TURN_USERNAME.trim();
    }
    if (process.env.TURN_CREDENTIAL?.trim()) {
      turnEntry.credential = process.env.TURN_CREDENTIAL.trim();
    }
    iceServers.push(turnEntry);
  }

  return iceServers;
}

export async function ensureDoneCardsHavePointsInitialized(workspaceId, boardIds) {
  const existingPoints = await UserPoints.countDocuments({ workspaceId });
  if (existingPoints > 0) return;

  const doneLists = await List.find({ boardId: { $in: boardIds } }).lean();
  const doneListById = new Map(
    doneLists.filter((l) => isDoneListTitle(l.title)).map((l) => [String(l._id), l])
  );
  if (doneListById.size === 0) return;

  const doneCards = await Card.find({
    listId: { $in: Array.from(doneListById.keys()) },
  });
  for (const c of doneCards) {
    const listObj = doneListById.get(String(c.listId));
    if (!c.isCompleted) {
      c.isCompleted = true;
      c.completedAt = c.completedAt || new Date();
      c.completedBy = c.completedBy || c.assigneeId || null;
      await c.save();
    }
    if (c.assigneeId && listObj) {
      await syncCardCompletionPoints({
        card: c,
        workspaceId,
        boardId: listObj.boardId,
        actorUserId: c.assigneeId,
        isCompleted: true,
      });
    }
  }
}
