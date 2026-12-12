import { useCallback, useEffect, useState } from "react";
import { socket } from "../socket";
import type { TimeEntryDTO } from "../types/board";
import { getDisplayName, getInitials, getAvatarColor } from "../utils/avatar";
import {
  computeLiveEntrySeconds,
  fetchCardTimeEntries,
  formatDurationHMS,
  formatDurationHuman,
  pauseTimeEntry,
  resumeTimeEntry,
  startCardTimer,
  stopTimeEntry,
} from "../utils/productivityApi";

interface TaskTimeTrackerPanelProps {
  cardId: string;
  currentUserId: string;
  isReadOnly: boolean;
  onActiveTimerChange?: (entry: TimeEntryDTO | null, serverClockOffsetMs: number) => void;
}

export function TaskTimeTrackerPanel({
  cardId,
  currentUserId,
  isReadOnly,
  onActiveTimerChange,
}: TaskTimeTrackerPanelProps) {
  const [entries, setEntries] = useState<TimeEntryDTO[]>([]);
  const [activeForUser, setActiveForUser] = useState<TimeEntryDTO | null>(null);
  const [clockOffsetMs, setClockOffsetMs] = useState(0);
  const [nowTick, setNowTick] = useState(() => Date.now());
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const loadEntries = useCallback(async () => {
    try {
      const data = await fetchCardTimeEntries(cardId);
      const offset = new Date(data.serverNow).getTime() - Date.now();
      setClockOffsetMs(offset);
      setEntries(data.entries);
      setActiveForUser(data.activeEntryForUser);
      onActiveTimerChange?.(data.activeEntryForUser, offset);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load time tracker.");
    } finally {
      setLoading(false);
    }
  }, [cardId, onActiveTimerChange]);

  useEffect(() => {
    setLoading(true);
    void loadEntries();
  }, [loadEntries]);

  useEffect(() => {
    const handleSync = (payload: { taskId?: string; entry?: TimeEntryDTO }) => {
      if (
        payload.taskId === cardId ||
        payload.entry?.userId === currentUserId
      ) {
        void loadEntries();
      }
    };
    socket.on("time_entry_updated", handleSync);
    return () => {
      socket.off("time_entry_updated", handleSync);
    };
  }, [cardId, currentUserId, loadEntries]);

  useEffect(() => {
    if (!activeForUser || activeForUser.status !== "running") return;
    const id = window.setInterval(() => setNowTick(Date.now()), 500);
    return () => window.clearInterval(id);
  }, [activeForUser]);

  useEffect(() => {
    if (!success) return;
    const timer = window.setTimeout(() => setSuccess(null), 3500);
    return () => window.clearTimeout(timer);
  }, [success]);

  void nowTick;
  const activeOnThisCard =
    activeForUser && activeForUser.taskId === cardId ? activeForUser : null;
  const activeOnOtherCard =
    activeForUser && activeForUser.taskId !== cardId ? activeForUser : null;

  const totalTaskSeconds = entries.reduce((sum, entry) => {
    return sum + computeLiveEntrySeconds(entry, clockOffsetMs);
  }, 0);

  const activeElapsed = activeOnThisCard
    ? computeLiveEntrySeconds(activeOnThisCard, clockOffsetMs)
    : 0;

  const handleStart = async () => {
    if (isReadOnly || submitting) return;
    setSubmitting(true);
    setError(null);
    setSuccess(null);
    try {
      const res = await startCardTimer(cardId);
      const offset = new Date(res.serverNow).getTime() - Date.now();
      setClockOffsetMs(offset);
      setActiveForUser(res.entry);
      onActiveTimerChange?.(res.entry, offset);
      setSuccess("Time tracker started.");
      await loadEntries();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not start timer.");
    } finally {
      setSubmitting(false);
    }
  };

  const handlePause = async () => {
    if (!activeOnThisCard || submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      const res = await pauseTimeEntry(activeOnThisCard.id);
      const offset = new Date(res.serverNow).getTime() - Date.now();
      setClockOffsetMs(offset);
      setActiveForUser(res.entry);
      onActiveTimerChange?.(res.entry, offset);
      await loadEntries();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not pause timer.");
    } finally {
      setSubmitting(false);
    }
  };

  const handleResume = async () => {
    if (!activeOnThisCard || submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      const res = await resumeTimeEntry(activeOnThisCard.id);
      const offset = new Date(res.serverNow).getTime() - Date.now();
      setClockOffsetMs(offset);
      setActiveForUser(res.entry);
      onActiveTimerChange?.(res.entry, offset);
      await loadEntries();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not resume timer.");
    } finally {
      setSubmitting(false);
    }
  };

  const handleStop = async () => {
    if (!activeOnThisCard || submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      const res = await stopTimeEntry(activeOnThisCard.id);
      const offset = new Date(res.serverNow).getTime() - Date.now();
      setClockOffsetMs(offset);
      setActiveForUser(null);
      onActiveTimerChange?.(null, offset);
      setSuccess(
        `Saved ${formatDurationHuman(res.entry.duration)} time entry.`
      );
      await loadEntries();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not stop timer.");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <section className="mb-5 rounded-xl border border-slate-800 bg-slate-800/40 p-3.5">
      <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-400">
            Time Tracker
          </h3>
          <p className="mt-0.5 text-[11px] text-slate-400">
            Total logged on this task:{" "}
            <span className="font-semibold text-slate-200">
              {formatDurationHMS(totalTaskSeconds)}
            </span>
          </p>
        </div>

        {!isReadOnly && (
          <div className="flex flex-wrap items-center gap-2">
            {activeOnThisCard ? (
              <>
                <span
                  className={`rounded-lg border px-2.5 py-1 font-mono text-xs font-bold ${
                    activeOnThisCard.status === "running"
                      ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-300"
                      : "border-amber-500/40 bg-amber-500/15 text-amber-300"
                  }`}
                >
                  {activeOnThisCard.status === "running" ? "● " : "❚❚ "}
                  {formatDurationHMS(activeElapsed)}
                </span>
                {activeOnThisCard.status === "running" ? (
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={() => void handlePause()}
                    className="rounded-lg border border-amber-500/40 bg-amber-500/15 px-2.5 py-1 text-xs font-semibold text-amber-200 hover:bg-amber-500/25 disabled:opacity-50"
                  >
                    Pause
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={() => void handleResume()}
                    className="rounded-lg border border-emerald-500/40 bg-emerald-500/15 px-2.5 py-1 text-xs font-semibold text-emerald-200 hover:bg-emerald-500/25 disabled:opacity-50"
                  >
                    Resume
                  </button>
                )}
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => void handleStop()}
                  className="rounded-lg bg-rose-600 px-2.5 py-1 text-xs font-semibold text-white hover:bg-rose-500 disabled:opacity-50"
                >
                  Stop &amp; Save
                </button>
              </>
            ) : (
              <button
                type="button"
                disabled={submitting || Boolean(activeOnOtherCard)}
                onClick={() => void handleStart()}
                className="rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-indigo-500 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {submitting ? "Starting..." : "▶ Start Timer"}
              </button>
            )}
          </div>
        )}
      </div>

      {activeOnOtherCard && (
        <div className="mb-2.5 rounded-lg border border-amber-500/30 bg-amber-950/40 px-3 py-2 text-[11px] text-amber-200">
          Timer currently {activeOnOtherCard.status} on{" "}
          <strong>"{activeOnOtherCard.taskTitle}"</strong> (
          {formatDurationHMS(computeLiveEntrySeconds(activeOnOtherCard, clockOffsetMs))}
          ). Stop it before starting a timer here.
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

      {loading && entries.length === 0 ? (
        <p className="text-xs text-slate-500">Loading time entries...</p>
      ) : entries.length === 0 ? (
        <p className="text-xs text-slate-500">
          No time tracked on this task yet.
        </p>
      ) : (
        <div className="kanban-scroll max-h-36 space-y-1.5 overflow-y-auto pr-0.5">
          {entries.map((entry) => {
            const member = getDisplayName(entry.memberName, entry.memberEmail);
            return (
              <div
                key={entry.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-800 bg-slate-900/60 px-2.5 py-1.5 text-xs"
              >
                <div className="flex min-w-0 items-center gap-2">
                  <span
                    className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[9px] font-bold text-white"
                    style={{
                      backgroundColor: getAvatarColor(
                        entry.memberAvatarColor,
                        entry.memberEmail
                      ),
                    }}
                  >
                    {getInitials(entry.memberName, entry.memberEmail)}
                  </span>
                  <span className="truncate font-medium text-slate-200">
                    {member}
                  </span>
                  <span className="text-[11px] text-slate-500">
                    {new Date(entry.startTime).toLocaleDateString()} ·{" "}
                    {new Date(entry.startTime).toLocaleTimeString([], {
                      hour: "2-digit",
                      minute: "2-digit",
                    })}
                    {entry.endTime
                      ? `–${new Date(entry.endTime).toLocaleTimeString([], {
                          hour: "2-digit",
                          minute: "2-digit",
                        })}`
                      : ` (${entry.status})`}
                  </span>
                </div>
                <span className="font-mono text-xs font-semibold text-sky-300">
                  {formatDurationHMS(computeLiveEntrySeconds(entry, clockOffsetMs))}
                </span>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
