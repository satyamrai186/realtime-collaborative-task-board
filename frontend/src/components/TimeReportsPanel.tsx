import { useCallback, useEffect, useState } from "react";
import { socket } from "../socket";
import type { Board, TimeEntryDTO, TimeReportResponse } from "../types/board";
import { getAvatarColor, getDisplayName, getInitials } from "../utils/avatar";
import {
  computeLiveEntrySeconds,
  fetchActiveTimer,
  fetchWorkspaceTimeReports,
  formatDurationHMS,
  formatDurationHuman,
  pauseTimeEntry,
  resumeTimeEntry,
  startCardTimer,
  stopTimeEntry,
} from "../utils/productivityApi";

interface TimeReportsPanelProps {
  board: Board;
  isReadOnly: boolean;
  onSelectCard: (cardId: string) => void;
  onActiveTimerChange?: (entry: TimeEntryDTO | null, clockOffsetMs: number) => void;
}

export function TimeReportsPanel({
  board,
  isReadOnly,
  onSelectCard,
  onActiveTimerChange,
}: TimeReportsPanelProps) {
  const [period, setPeriod] = useState<"daily" | "weekly" | "all">("weekly");
  const [memberFilter, setMemberFilter] = useState<string>("all");
  const [taskFilter, setTaskFilter] = useState<string>("all");
  const [report, setReport] = useState<TimeReportResponse | null>(null);
  const [activeTimer, setActiveTimer] = useState<TimeEntryDTO | null>(null);
  const [clockOffsetMs, setClockOffsetMs] = useState(0);
  const [nowTick, setNowTick] = useState(() => Date.now());
  const [quickTaskId, setQuickTaskId] = useState<string>("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const allCards = board.lists.flatMap((l) => l.cards);

  useEffect(() => {
    if (!quickTaskId && allCards[0]?.id) {
      setQuickTaskId(allCards[0].id);
    }
  }, [allCards, quickTaskId]);

  const loadData = useCallback(async () => {
    try {
      const [rep, active] = await Promise.all([
        fetchWorkspaceTimeReports(board.workspaceId, {
          period,
          userId: memberFilter,
          taskId: taskFilter,
        }),
        fetchActiveTimer(),
      ]);
      const offset = new Date(active.serverNow).getTime() - Date.now();
      setClockOffsetMs(offset);
      setReport(rep);
      setActiveTimer(active.activeEntry);
      onActiveTimerChange?.(active.activeEntry, offset);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load time reports.");
    } finally {
      setLoading(false);
    }
  }, [board.workspaceId, memberFilter, onActiveTimerChange, period, taskFilter]);

  useEffect(() => {
    setLoading(true);
    void loadData();
  }, [loadData]);

  useEffect(() => {
    const handleSync = () => void loadData();
    socket.on("time_entry_updated", handleSync);
    return () => {
      socket.off("time_entry_updated", handleSync);
    };
  }, [loadData]);

  useEffect(() => {
    if (!activeTimer || activeTimer.status !== "running") return;
    const id = window.setInterval(() => setNowTick(Date.now()), 500);
    return () => window.clearInterval(id);
  }, [activeTimer]);

  void nowTick;

  const handleQuickStart = async () => {
    if (!quickTaskId || isReadOnly || busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await startCardTimer(quickTaskId);
      const offset = new Date(res.serverNow).getTime() - Date.now();
      setClockOffsetMs(offset);
      setActiveTimer(res.entry);
      onActiveTimerChange?.(res.entry, offset);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not start timer.");
    } finally {
      setBusy(false);
    }
  };

  const handleTimerAction = async (action: "pause" | "resume" | "stop") => {
    if (!activeTimer || busy) return;
    setBusy(true);
    setError(null);
    try {
      const fn =
        action === "pause"
          ? pauseTimeEntry
          : action === "resume"
            ? resumeTimeEntry
            : stopTimeEntry;
      const res = await fn(activeTimer.id);
      const offset = new Date(res.serverNow).getTime() - Date.now();
      setClockOffsetMs(offset);
      const next = res.entry.status === "stopped" ? null : res.entry;
      setActiveTimer(next);
      onActiveTimerChange?.(next, offset);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to update timer.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4 text-slate-900">
      {/* Live Timer Banner */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-slate-50 p-3.5">
        {activeTimer ? (
          <>
            <div>
              <p className="text-[11px] font-semibold uppercase tracking-wide text-indigo-600">
                Active Task Timer ({activeTimer.status})
              </p>
              <button
                type="button"
                onClick={() => onSelectCard(activeTimer.taskId)}
                className="mt-0.5 text-sm font-bold text-slate-900 hover:text-indigo-700 hover:underline"
              >
                {activeTimer.taskTitle}
              </button>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="rounded-lg bg-slate-900 px-3 py-1.5 font-mono text-sm font-bold text-emerald-400">
                {formatDurationHMS(computeLiveEntrySeconds(activeTimer, clockOffsetMs))}
              </span>
              {activeTimer.status === "running" ? (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleTimerAction("pause")}
                  className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-1.5 text-xs font-semibold text-amber-800 hover:bg-amber-100"
                >
                  Pause
                </button>
              ) : (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleTimerAction("resume")}
                  className="rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-1.5 text-xs font-semibold text-emerald-800 hover:bg-emerald-100"
                >
                  Resume
                </button>
              )}
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleTimerAction("stop")}
                className="rounded-lg bg-rose-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-rose-500"
              >
                Stop &amp; Save
              </button>
            </div>
          </>
        ) : (
          <>
            <div>
              <p className="text-xs font-semibold text-slate-800">
                Quick Start Time Tracker
              </p>
              <p className="text-[11px] text-slate-500">
                Record server-synced time spent on any task across refreshes.
              </p>
            </div>
            {!isReadOnly && allCards.length > 0 && (
              <div className="flex flex-wrap items-center gap-2">
                <select
                  aria-label="Select task to track"
                  value={quickTaskId}
                  onChange={(e) => setQuickTaskId(e.target.value)}
                  className="max-w-[220px] rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-800"
                >
                  {allCards.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.title}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  disabled={busy || !quickTaskId}
                  onClick={() => void handleQuickStart()}
                  className="rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-500 disabled:opacity-50"
                >
                  ▶ Start Timer
                </button>
              </div>
            )}
          </>
        )}
      </div>

      {error && (
        <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
          {error}
        </div>
      )}

      {/* Report Filters */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center rounded-lg border border-slate-200 bg-slate-100 p-0.5 text-xs font-medium">
          {(["daily", "weekly", "all"] as const).map((p) => (
            <button
              key={p}
              type="button"
              onClick={() => setPeriod(p)}
              className={`rounded-md px-3 py-1 capitalize transition ${
                period === p
                  ? "bg-white font-semibold text-indigo-700 shadow-xs"
                  : "text-slate-600 hover:text-slate-900"
              }`}
            >
              {p === "all" ? "All Time" : p}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          <select
            aria-label="Filter report by member"
            value={memberFilter}
            onChange={(e) => setMemberFilter(e.target.value)}
            className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-slate-700"
          >
            <option value="all">All Members</option>
            {board.members.map((m) => (
              <option key={m.userId} value={m.userId}>
                {getDisplayName(m.name, m.email)}
              </option>
            ))}
          </select>

          <select
            aria-label="Filter report by task"
            value={taskFilter}
            onChange={(e) => setTaskFilter(e.target.value)}
            className="max-w-[200px] rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-slate-700"
          >
            <option value="all">All Tasks</option>
            {allCards.map((c) => (
              <option key={c.id} value={c.id}>
                {c.title}
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* Summary KPIs */}
      {report && (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div className="rounded-xl border border-slate-200 bg-white p-3.5">
            <p className="text-[11px] font-semibold uppercase text-slate-400">
              Daily Total
            </p>
            <p className="mt-1 text-xl font-bold text-slate-900">
              {formatDurationHuman(report.summary.dailyTotalSeconds)}
            </p>
          </div>
          <div className="rounded-xl border border-slate-200 bg-white p-3.5">
            <p className="text-[11px] font-semibold uppercase text-slate-400">
              Weekly Total
            </p>
            <p className="mt-1 text-xl font-bold text-indigo-700">
              {formatDurationHuman(report.summary.weeklyTotalSeconds)}
            </p>
          </div>
          <div className="rounded-xl border border-slate-200 bg-white p-3.5">
            <p className="text-[11px] font-semibold uppercase text-slate-400">
              Filtered Entries ({report.summary.entryCount})
            </p>
            <p className="mt-1 text-xl font-bold text-slate-900">
              {formatDurationHuman(report.summary.periodSeconds)}
            </p>
          </div>
        </div>
      )}

      {/* Breakdown by Task & Member */}
      {report && (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <h4 className="mb-2.5 text-xs font-semibold uppercase tracking-wide text-slate-500">
              Total Time per Task
            </h4>
            {report.byTask.length === 0 ? (
              <p className="text-xs text-slate-400">No time tracked for filter.</p>
            ) : (
              <ul className="space-y-2 text-xs">
                {report.byTask.map((t) => (
                  <li
                    key={t.taskId}
                    className="flex items-center justify-between gap-2 rounded-lg bg-slate-50 px-3 py-2"
                  >
                    <button
                      type="button"
                      onClick={() => onSelectCard(t.taskId)}
                      className="min-w-0 flex-1 truncate text-left font-medium text-slate-800 hover:text-indigo-700 hover:underline"
                    >
                      {t.taskTitle}
                    </button>
                    <span className="font-mono font-semibold text-indigo-700">
                      {formatDurationHMS(t.totalDuration)}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <h4 className="mb-2.5 text-xs font-semibold uppercase tracking-wide text-slate-500">
              Total Time per Team Member
            </h4>
            {report.byMember.length === 0 ? (
              <p className="text-xs text-slate-400">No member entries for filter.</p>
            ) : (
              <ul className="space-y-2 text-xs">
                {report.byMember.map((m) => (
                  <li
                    key={m.userId}
                    className="flex items-center justify-between gap-2 rounded-lg bg-slate-50 px-3 py-2"
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      <span
                        className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[10px] font-bold text-white"
                        style={{
                          backgroundColor: getAvatarColor(
                            m.memberAvatarColor,
                            m.memberEmail
                          ),
                        }}
                      >
                        {getInitials(m.memberName, m.memberEmail)}
                      </span>
                      <span className="truncate font-medium text-slate-800">
                        {getDisplayName(m.memberName, m.memberEmail)}
                      </span>
                    </div>
                    <span className="font-mono font-semibold text-emerald-700">
                      {formatDurationHMS(m.totalDuration)}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}

      {/* Detailed Time Reports Table */}
      <div className="overflow-hidden rounded-xl border border-slate-200 bg-white">
        <div className="border-b border-slate-200 px-4 py-2.5">
          <h4 className="text-xs font-semibold uppercase tracking-wide text-slate-500">
            Detailed Time Entries
          </h4>
        </div>

        {loading && !report ? (
          <p className="p-6 text-center text-xs text-slate-500">Loading entries...</p>
        ) : !report || report.entries.length === 0 ? (
          <p className="p-6 text-center text-xs text-slate-400">
            No time entries recorded in this range yet.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 text-[11px] uppercase text-slate-500">
                <tr>
                  <th className="px-3.5 py-2.5">Task Name</th>
                  <th className="px-3.5 py-2.5">Member Name</th>
                  <th className="px-3.5 py-2.5">Date</th>
                  <th className="px-3.5 py-2.5">Start Time</th>
                  <th className="px-3.5 py-2.5">End Time</th>
                  <th className="px-3.5 py-2.5 text-right">Total Duration</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {report.entries.map((e) => (
                  <tr key={e.id} className="hover:bg-slate-50/70">
                    <td className="px-3.5 py-2 font-medium text-slate-800">
                      <button
                        type="button"
                        onClick={() => onSelectCard(e.taskId)}
                        className="hover:text-indigo-700 hover:underline"
                      >
                        {e.taskTitle}
                      </button>
                    </td>
                    <td className="px-3.5 py-2 text-slate-700">
                      {getDisplayName(e.memberName, e.memberEmail)}
                    </td>
                    <td className="px-3.5 py-2 text-slate-500">
                      {new Date(e.startTime).toLocaleDateString()}
                    </td>
                    <td className="px-3.5 py-2 text-slate-500">
                      {new Date(e.startTime).toLocaleTimeString([], {
                        hour: "2-digit",
                        minute: "2-digit",
                        second: "2-digit",
                      })}
                    </td>
                    <td className="px-3.5 py-2 text-slate-500">
                      {e.endTime ? (
                        new Date(e.endTime).toLocaleTimeString([], {
                          hour: "2-digit",
                          minute: "2-digit",
                          second: "2-digit",
                        })
                      ) : (
                        <span className="rounded bg-emerald-100 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-700">
                          {e.status}
                        </span>
                      )}
                    </td>
                    <td className="px-3.5 py-2 text-right font-mono font-semibold text-slate-900">
                      {formatDurationHMS(computeLiveEntrySeconds(e, clockOffsetMs))}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
