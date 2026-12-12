import { useCallback, useEffect, useState, type FormEvent } from "react";
import { socket } from "../socket";
import type { ReminderType, TaskReminderDTO } from "../types/board";
import {
  createCardReminder,
  deleteCardReminder,
  fetchCardReminders,
} from "../utils/productivityApi";

interface TaskRemindersPanelProps {
  cardId: string;
  dueDate: string | null;
  isCompleted: boolean;
  isReadOnly: boolean;
}

const PRESET_OPTIONS: { type: Exclude<ReminderType, "custom">; label: string }[] = [
  { type: "before_24h", label: "24h before" },
  { type: "before_12h", label: "12h before" },
  { type: "before_1h", label: "1h before" },
  { type: "before_15m", label: "15m before" },
];

export function TaskRemindersPanel({
  cardId,
  dueDate,
  isCompleted,
  isReadOnly,
}: TaskRemindersPanelProps) {
  const [reminders, setReminders] = useState<TaskReminderDTO[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [customDateTime, setCustomDateTime] = useState("");
  const [confirmCancelTarget, setConfirmCancelTarget] =
    useState<TaskReminderDTO | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const loadReminders = useCallback(async () => {
    try {
      const data = await fetchCardReminders(cardId);
      setReminders(data.reminders);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load reminders.");
    } finally {
      setLoading(false);
    }
  }, [cardId]);

  useEffect(() => {
    setLoading(true);
    void loadReminders();
  }, [loadReminders]);

  useEffect(() => {
    const handleUpdate = (payload: { taskId?: string }) => {
      if (!payload.taskId || payload.taskId === cardId) {
        void loadReminders();
      }
    };
    socket.on("reminders_updated", handleUpdate);
    return () => {
      socket.off("reminders_updated", handleUpdate);
    };
  }, [cardId, loadReminders]);

  useEffect(() => {
    if (!success) return;
    const timer = window.setTimeout(() => setSuccess(null), 3500);
    return () => window.clearTimeout(timer);
  }, [success]);

  const handleAddPreset = async (notificationType: Exclude<ReminderType, "custom">) => {
    if (isReadOnly || busy) return;
    setBusy(true);
    setError(null);
    setSuccess(null);
    try {
      await createCardReminder(cardId, { notificationType });
      setSuccess("Reminder scheduled.");
      await loadReminders();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not schedule reminder.");
    } finally {
      setBusy(false);
    }
  };

  const handleAddCustom = async (e: FormEvent) => {
    e.preventDefault();
    if (isReadOnly || busy || !customDateTime) return;
    const parsed = new Date(customDateTime);
    if (Number.isNaN(parsed.getTime())) {
      setError("Please select a valid date and time.");
      return;
    }
    setBusy(true);
    setError(null);
    setSuccess(null);
    try {
      await createCardReminder(cardId, {
        notificationType: "custom",
        customReminderTime: parsed.toISOString(),
      });
      setCustomDateTime("");
      setSuccess("Custom reminder scheduled.");
      await loadReminders();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not schedule custom reminder.");
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!confirmCancelTarget || busy) return;
    setBusy(true);
    setError(null);
    try {
      await deleteCardReminder(confirmCancelTarget.id);
      setConfirmCancelTarget(null);
      setSuccess("Reminder removed.");
      await loadReminders();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not remove reminder.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="mb-5 rounded-xl border border-slate-800 bg-slate-800/40 p-3.5">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-400">
          Automatic Reminders ({reminders.length})
        </h3>
        {!dueDate && !isCompleted && (
          <span className="text-[11px] text-amber-300/90">
            Save a due date above to unlock relative presets
          </span>
        )}
      </div>

      {isCompleted && (
        <p className="mb-2 text-xs text-emerald-300/90">
          Task is completed — active deadline reminders are automatically paused/cancelled.
        </p>
      )}

      {!isReadOnly && !isCompleted && (
        <div className="mb-3 space-y-2.5">
          <div className="flex flex-wrap gap-1.5">
            {PRESET_OPTIONS.map((opt) => (
              <button
                key={opt.type}
                type="button"
                disabled={busy || !dueDate}
                onClick={() => void handleAddPreset(opt.type)}
                className="rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1 text-[11px] font-medium text-sky-300 transition hover:border-sky-500/50 hover:bg-slate-700 disabled:cursor-not-allowed disabled:opacity-45"
              >
                + {opt.label}
              </button>
            ))}
          </div>

          <form
            onSubmit={(e) => void handleAddCustom(e)}
            className="flex flex-wrap items-center gap-2"
          >
            <input
              type="datetime-local"
              value={customDateTime}
              onChange={(e) => setCustomDateTime(e.target.value)}
              className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1 text-xs text-slate-100 focus:border-sky-500 focus:outline-none"
            />
            <button
              type="submit"
              disabled={busy || !customDateTime}
              className="rounded-lg bg-slate-700 px-3 py-1 text-xs font-semibold text-white hover:bg-slate-600 disabled:opacity-45"
            >
              Add Custom Reminder
            </button>
          </form>
        </div>
      )}

      {error && (
        <div className="mb-2 rounded-lg border border-rose-500/30 bg-rose-950/40 px-3 py-1.5 text-xs text-rose-300">
          {error}
        </div>
      )}
      {success && (
        <div className="mb-2 rounded-lg border border-emerald-500/30 bg-emerald-950/40 px-3 py-1.5 text-xs text-emerald-300">
          {success}
        </div>
      )}

      {loading && reminders.length === 0 ? (
        <p className="text-xs text-slate-500">Loading reminders...</p>
      ) : reminders.length === 0 ? (
        <p className="text-xs text-slate-500">No reminders configured yet.</p>
      ) : (
        <ul className="space-y-1.5">
          {reminders.map((rem) => (
            <li
              key={rem.id}
              className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-800 bg-slate-900/60 px-2.5 py-2 text-xs"
            >
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span
                    className={`rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase ${
                      rem.status === "delivered"
                        ? "bg-emerald-500/20 text-emerald-300"
                        : rem.status === "failed"
                          ? "bg-rose-500/20 text-rose-300"
                          : "bg-sky-500/20 text-sky-300"
                    }`}
                  >
                    {rem.status}
                  </span>
                  <span className="font-medium text-slate-200">
                    {rem.notificationType === "custom"
                      ? "Custom"
                      : rem.notificationType.replace("before_", "") + " before due"}
                  </span>
                  <span className="text-slate-400">
                    · {new Date(rem.reminderTime).toLocaleString()}
                  </span>
                </div>
                {rem.recipientName && (
                  <p className="mt-0.5 text-[11px] text-slate-400">
                    Notifies {rem.recipientName}
                  </p>
                )}
              </div>

              {!isReadOnly && (
                <button
                  type="button"
                  onClick={() => setConfirmCancelTarget(rem)}
                  className="rounded px-2 py-1 text-[11px] text-rose-300 hover:bg-rose-500/10"
                >
                  Remove
                </button>
              )}
            </li>
          ))}
        </ul>
      )}

      {confirmCancelTarget && (
        <div
          className="fixed inset-0 z-[75] flex items-center justify-center bg-black/75 p-4"
          onClick={() => !busy && setConfirmCancelTarget(null)}
        >
          <div
            className="w-full max-w-sm rounded-2xl border border-slate-700 bg-slate-900 p-5 text-slate-100 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <h4 className="text-sm font-semibold text-white">Remove reminder?</h4>
            <p className="mt-1.5 text-xs text-slate-400">
              Are you sure you want to cancel this scheduled reminder for{" "}
              {new Date(confirmCancelTarget.reminderTime).toLocaleString()}?
            </p>
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmCancelTarget(null)}
                className="rounded-lg border border-slate-700 px-3 py-1.5 text-xs text-slate-300 hover:bg-slate-800"
              >
                Keep
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleConfirmDelete()}
                className="rounded-lg bg-rose-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-rose-500 disabled:opacity-60"
              >
                Remove Reminder
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
