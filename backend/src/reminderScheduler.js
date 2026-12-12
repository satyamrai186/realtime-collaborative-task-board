import {
  Board,
  Card,
  List,
  Notification,
  Reminder,
  WorkspaceMember,
  serializeNotification,
} from "./models.js";
import { isDoneListTitle } from "./productivityService.js";

const MAX_DELIVERY_ATTEMPTS = 3;
const RETRY_DELAY_MS = 30_000;

export function formatReminderMessage(cardTitle, notificationType) {
  switch (notificationType) {
    case "before_24h":
      return `Your task ${cardTitle} is due in 24 hours.`;
    case "before_12h":
      return `Your task ${cardTitle} is due in 12 hours.`;
    case "before_1h":
      return `Your task ${cardTitle} is due in 1 hour.`;
    case "before_15m":
      return `Your task ${cardTitle} is due in 15 minutes.`;
    case "custom":
    default:
      return `Reminder: ${cardTitle}. Deadline is approaching.`;
  }
}

export function createReminderScheduler({
  io,
  intervalMs = Number(process.env.REMINDER_POLL_INTERVAL_MS || 15000),
  onDeliveryHook = null,
}) {
  let timer = null;
  let inFlight = false;

  async function processSingleReminder(claimed, now = new Date()) {
    try {
      const card = await Card.findById(claimed.taskId).lean();
      if (!card) {
        await Reminder.updateOne(
          { _id: claimed._id },
          { $set: { status: "cancelled", lastError: "Task deleted" } }
        );
        return { action: "cancelled", reason: "deleted" };
      }

      const taskList = await List.findById(card.listId).lean();
      const board = taskList ? await Board.findById(taskList.boardId).lean() : null;
      if (!board || card.isCompleted || isDoneListTitle(taskList?.title || "")) {
        await Reminder.updateOne(
          { _id: claimed._id },
          { $set: { status: "cancelled", lastError: "Task completed or board missing" } }
        );
        return { action: "cancelled", reason: "completed" };
      }

      const recipientId = card.assigneeId || claimed.userId;
      const isMember = await WorkspaceMember.exists({
        workspaceId: board.workspaceId,
        userId: recipientId,
      });
      if (!isMember) {
        await Reminder.updateOne(
          { _id: claimed._id },
          { $set: { status: "cancelled", lastError: "Recipient no longer in workspace" } }
        );
        return { action: "cancelled", reason: "non_member" };
      }

      // Duplicate prevention: verify no notification has already been issued for this reminder
      const existingNotif = await Notification.findOne({ reminderId: claimed._id });
      if (existingNotif) {
        await Reminder.updateOne(
          { _id: claimed._id },
          {
            $set: {
              status: "delivered",
              deliveredAt: existingNotif.createdAt || now,
              userId: recipientId,
            },
          }
        );
        return { action: "deduplicated" };
      }

      if (typeof onDeliveryHook === "function") {
        await onDeliveryHook(claimed, card);
      }

      const message = formatReminderMessage(card.title, claimed.notificationType);
      const notif = await Notification.create({
        userId: recipientId,
        workspaceId: board.workspaceId,
        cardId: card._id,
        reminderId: claimed._id,
        type: "reminder",
        message: message.slice(0, 255),
      });

      const deliveredAt = new Date();
      await Reminder.updateOne(
        { _id: claimed._id },
        {
          $set: {
            status: "delivered",
            deliveredAt,
            userId: recipientId,
            attempts: (claimed.attempts || 0) + 1,
            lastError: null,
            nextRetryAt: null,
          },
        }
      );

      const notifPayload = serializeNotification(notif);
      if (io) {
        io.to(`user_${String(recipientId)}`).emit("new_notification", notifPayload);
        io.to(`user_${String(recipientId)}`).emit("reminder_triggered", {
          reminderId: String(claimed._id),
          taskId: String(card._id),
          notification: notifPayload,
        });
        io.to(`workspace_${String(board.workspaceId)}`).emit("reminders_updated", {
          workspaceId: String(board.workspaceId),
          taskId: String(card._id),
          reminderId: String(claimed._id),
          status: "delivered",
        });
      }

      return { action: "delivered", notificationId: String(notif._id), userId: String(recipientId) };
    } catch (err) {
      const nextAttempt = (claimed.attempts || 0) + 1;
      const shouldRetry = nextAttempt < MAX_DELIVERY_ATTEMPTS;
      await Reminder.updateOne(
        { _id: claimed._id },
        {
          $set: {
            status: "failed",
            attempts: nextAttempt,
            lastError: err instanceof Error ? err.message : "Delivery failed",
            nextRetryAt: shouldRetry ? new Date(Date.now() + RETRY_DELAY_MS) : null,
          },
        }
      );
      return { action: "failed", attempts: nextAttempt, retryScheduled: shouldRetry };
    }
  }

  async function runOnce(now = new Date()) {
    if (inFlight) return { skipped: true, processed: 0, results: [] };
    inFlight = true;
    const results = [];

    try {
      const dueCandidates = await Reminder.find({
        status: { $in: ["pending", "failed"] },
        reminderTime: { $lte: now },
        $and: [
          {
            $or: [{ nextRetryAt: null }, { nextRetryAt: { $lte: now } }],
          },
          { attempts: { $lt: MAX_DELIVERY_ATTEMPTS } },
        ],
      })
        .sort({ reminderTime: 1 })
        .limit(100)
        .select("_id")
        .lean();

      for (const candidate of dueCandidates) {
        const claimed = await Reminder.findOneAndUpdate(
          {
            _id: candidate._id,
            status: { $in: ["pending", "failed"] },
          },
          { $set: { status: "processing" } },
          { new: true }
        );
        if (!claimed) continue;
        const outcome = await processSingleReminder(claimed, now);
        results.push({ id: String(claimed._id), ...outcome });
      }
    } finally {
      inFlight = false;
    }

    return { skipped: false, processed: results.length, results };
  }

  function start() {
    if (timer) return;
    const safeInterval = Number.isFinite(intervalMs) && intervalMs >= 1000 ? intervalMs : 15000;
    timer = setInterval(() => {
      void runOnce().catch((err) => {
        console.error("[ReminderScheduler] Polling error:", err);
      });
    }, safeInterval);
    if (typeof timer.unref === "function") {
      timer.unref();
    }
  }

  function stop() {
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
  }

  return { runOnce, start, stop };
}
