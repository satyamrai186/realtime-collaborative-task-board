import { useCallback, useEffect, useState, type FormEvent } from "react";
import { socket } from "../socket";
import type {
  DailyGoalHistoryResponse,
  DailyGoalWithProgress,
  SharedWorkspaceGoalEntry,
} from "../types/board";
import { getAvatarColor, getInitials } from "../utils/avatar";
import {
  fetchGoalsHistory,
  fetchSharedWorkspaceGoals,
  fetchTodayDailyGoal,
  formatDurationHuman,
  saveTodayDailyGoal,
} from "../utils/productivityApi";

interface DailyGoalsPanelProps {
  workspaceId: string;
  onGoalsUpdated?: (summary: DailyGoalWithProgress) => void;
}

export function DailyGoalsPanel({
  workspaceId,
  onGoalsUpdated,
}: DailyGoalsPanelProps) {
  const [todayData, setTodayData] = useState<DailyGoalWithProgress | null>(null);
  const [history, setHistory] = useState<DailyGoalHistoryResponse | null>(null);
  const [sharedGoals, setSharedGoals] = useState<SharedWorkspaceGoalEntry[]>([]);

  const [taskTarget, setTaskTarget] = useState(5);
  const [focusTimeTarget, setFocusTimeTarget] = useState(240);
  const [pomodoroTarget, setPomodoroTarget] = useState(8);
  const [shareWithTeam, setShareWithTeam] = useState(false);

  const [historyTab, setHistoryTab] = useState<"daily" | "weekly" | "monthly">(
    "daily"
  );
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const loadAll = useCallback(async () => {
    try {
      const [today, hist, shared] = await Promise.all([
        fetchTodayDailyGoal(),
        fetchGoalsHistory(14),
        fetchSharedWorkspaceGoals(workspaceId),
      ]);
      setTodayData(today);
      setHistory(hist);
      setSharedGoals(shared.sharedGoals);
      setTaskTarget(today.goal.taskTarget);
      setFocusTimeTarget(today.goal.focusTimeTarget);
      setPomodoroTarget(today.goal.pomodoroTarget);
      setShareWithTeam(today.goal.shareWithTeam);
      onGoalsUpdated?.(today);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load daily goals.");
    } finally {
      setLoading(false);
    }
  }, [onGoalsUpdated, workspaceId]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  useEffect(() => {
    const refresh = () => void loadAll();
    socket.on("productivity_updated", refresh);
    socket.on("board_sync", refresh);
    return () => {
      socket.off("productivity_updated", refresh);
      socket.off("board_sync", refresh);
    };
  }, [loadAll]);

  useEffect(() => {
    if (!success) return;
    const t = window.setTimeout(() => setSuccess(null), 3500);
    return () => window.clearTimeout(t);
  }, [success]);

  const handleSave = async (e: FormEvent) => {
    e.preventDefault();
    if (saving) return;
    setSaving(true);
    setError(null);
    setSuccess(null);
    try {
      const updated = await saveTodayDailyGoal({
        taskTarget,
        focusTimeTarget,
        pomodoroTarget,
        shareWithTeam,
      });
      setTodayData(updated);
      onGoalsUpdated?.(updated);
      setSuccess("Daily goals updated.");
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save goals.");
    } finally {
      setSaving(false);
    }
  };

  if (loading && !todayData) {
    return (
      <div className="py-12 text-center text-xs text-slate-500">
        Loading daily productivity goals...
      </div>
    );
  }

  const prog = todayData?.progress;
  const goal = todayData?.goal;

  return (
    <div className="space-y-4 text-slate-900">
      {prog?.allAchieved && (
        <div className="rounded-xl border border-emerald-300 bg-emerald-50 px-4 py-3 text-xs font-semibold text-emerald-900 shadow-xs">
          🎉 Congratulations! You hit 100% of your daily tasks, focus time, and Pomodoro targets today!
        </div>
      )}

      {error && (
        <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
          {error}
        </div>
      )}
      {success && (
        <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-700">
          {success}
        </div>
      )}

      {/* Today's Progress Bars */}
      <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
        <div className="rounded-2xl border border-slate-200 bg-white p-4">
          <div className="flex items-center justify-between text-xs">
            <span className="font-semibold text-slate-700">Tasks Completed</span>
            <span className="font-bold text-indigo-700">
              {prog?.completedTasks ?? 0} / {goal?.taskTarget ?? 5} ({prog?.taskPct ?? 0}%)
            </span>
          </div>
          <div className="mt-2.5 h-2.5 w-full overflow-hidden rounded-full bg-slate-100">
            <div
              className="h-full rounded-full bg-indigo-600 transition-all duration-300"
              style={{ width: `${prog?.taskPct ?? 0}%` }}
            />
          </div>
          <p className="mt-2 text-[11px] text-slate-400">
            Resets automatically each calendar day
          </p>
        </div>

        <div className="rounded-2xl border border-slate-200 bg-white p-4">
          <div className="flex items-center justify-between text-xs">
            <span className="font-semibold text-slate-700">Focus Time</span>
            <span className="font-bold text-emerald-700">
              {Math.round(prog?.focusMinutes ?? 0)}m / {goal?.focusTimeTarget ?? 240}m (
              {prog?.focusPct ?? 0}%)
            </span>
          </div>
          <div className="mt-2.5 h-2.5 w-full overflow-hidden rounded-full bg-slate-100">
            <div
              className="h-full rounded-full bg-emerald-600 transition-all duration-300"
              style={{ width: `${prog?.focusPct ?? 0}%` }}
            />
          </div>
          <p className="mt-2 text-[11px] text-slate-400">
            Time tracker ({formatDurationHuman(prog?.timeTrackerSeconds ?? 0)}) +
            Pomodoros ({formatDurationHuman(prog?.pomodoroFocusSeconds ?? 0)})
          </p>
        </div>

        <div className="rounded-2xl border border-slate-200 bg-white p-4">
          <div className="flex items-center justify-between text-xs">
            <span className="font-semibold text-slate-700">Pomodoro Sessions</span>
            <span className="font-bold text-rose-600">
              {prog?.pomodoroSessions ?? 0} / {goal?.pomodoroTarget ?? 8} (
              {prog?.pomodoroPct ?? 0}%)
            </span>
          </div>
          <div className="mt-2.5 h-2.5 w-full overflow-hidden rounded-full bg-slate-100">
            <div
              className="h-full rounded-full bg-rose-500 transition-all duration-300"
              style={{ width: `${prog?.pomodoroPct ?? 0}%` }}
            />
          </div>
          <p className="mt-2 text-[11px] text-slate-400">
            Overall daily score: {prog?.overallPct ?? 0}%
          </p>
        </div>
      </div>

      {/* Configure Daily Targets (Private by default) */}
      <form
        onSubmit={(e) => void handleSave(e)}
        className="rounded-2xl border border-slate-200 bg-white p-4"
      >
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h4 className="text-sm font-bold text-slate-900">
              Set Your Daily Targets ({goal?.date})
            </h4>
            <p className="text-[11px] text-slate-500">
              Goals are private to your account by default.
            </p>
          </div>
          <button
            type="submit"
            disabled={saving}
            className="rounded-lg bg-indigo-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-indigo-500 disabled:opacity-50"
          >
            {saving ? "Saving..." : "Save Daily Goals"}
          </button>
        </div>

        <div className="grid grid-cols-1 gap-3 text-xs sm:grid-cols-3">
          <div>
            <label className="mb-1 block font-semibold text-slate-700">
              Tasks Target / Day
            </label>
            <input
              type="number"
              min={1}
              max={100}
              value={taskTarget}
              onChange={(e) => setTaskTarget(Number(e.target.value))}
              className="w-full rounded-lg border border-slate-300 px-3 py-1.5 text-sm text-slate-900"
            />
          </div>

          <div>
            <label className="mb-1 block font-semibold text-slate-700">
              Focus Target (minutes) · {(focusTimeTarget / 60).toFixed(1)}h
            </label>
            <input
              type="number"
              min={10}
              max={1440}
              value={focusTimeTarget}
              onChange={(e) => setFocusTimeTarget(Number(e.target.value))}
              className="w-full rounded-lg border border-slate-300 px-3 py-1.5 text-sm text-slate-900"
            />
          </div>

          <div>
            <label className="mb-1 block font-semibold text-slate-700">
              Pomodoro Sessions / Day
            </label>
            <input
              type="number"
              min={1}
              max={60}
              value={pomodoroTarget}
              onChange={(e) => setPomodoroTarget(Number(e.target.value))}
              className="w-full rounded-lg border border-slate-300 px-3 py-1.5 text-sm text-slate-900"
            />
          </div>
        </div>

        <label className="mt-3 inline-flex cursor-pointer items-center gap-2 text-xs text-slate-600">
          <input
            type="checkbox"
            checked={shareWithTeam}
            onChange={(e) => setShareWithTeam(e.target.checked)}
            className="rounded border-slate-300"
          />
          Share my daily goal progress with workspace teammates (unchecked = private)
        </label>
      </form>

      {/* Historical Records & Productivity Summaries */}
      {history && (
        <div className="rounded-2xl border border-slate-200 bg-white p-4">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <h4 className="text-sm font-bold text-slate-900">
              Productivity Summaries &amp; History
            </h4>
            <div className="flex items-center rounded-lg border border-slate-200 bg-slate-100 p-0.5 text-xs font-medium">
              {(["daily", "weekly", "monthly"] as const).map((t) => (
                <button
                  key={t}
                  type="button"
                  onClick={() => setHistoryTab(t)}
                  className={`rounded-md px-3 py-1 capitalize transition ${
                    historyTab === t
                      ? "bg-white font-semibold text-indigo-700 shadow-xs"
                      : "text-slate-600 hover:text-slate-900"
                  }`}
                >
                  {t}
                </button>
              ))}
            </div>
          </div>

          {historyTab === "daily" ? (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 text-[11px] uppercase text-slate-500">
                  <tr>
                    <th className="px-3 py-2">Date</th>
                    <th className="px-3 py-2">Tasks</th>
                    <th className="px-3 py-2">Focus Time</th>
                    <th className="px-3 py-2">Pomodoros</th>
                    <th className="px-3 py-2 text-right">Overall</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {history.daily.map((row) => (
                    <tr key={row.date} className="hover:bg-slate-50/70">
                      <td className="px-3 py-2 font-medium text-slate-800">
                        {row.date}
                      </td>
                      <td className="px-3 py-2 text-slate-600">
                        {row.completedTasks} / {row.taskTarget}
                      </td>
                      <td className="px-3 py-2 text-slate-600">
                        {Math.round(row.focusMinutes)}m / {row.focusTimeTarget}m
                      </td>
                      <td className="px-3 py-2 text-slate-600">
                        {row.pomodoroSessions} / {row.pomodoroTarget}
                      </td>
                      <td className="px-3 py-2 text-right">
                        <span
                          className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                            row.achieved
                              ? "bg-emerald-100 text-emerald-700"
                              : "bg-slate-100 text-slate-600"
                          }`}
                        >
                          {row.overallPct}%
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-3 text-xs sm:grid-cols-4">
              {(() => {
                const block =
                  historyTab === "weekly" ? history.weekly : history.monthly;
                return (
                  <>
                    <div className="rounded-xl border border-slate-100 bg-slate-50 p-3">
                      <p className="text-[11px] uppercase text-slate-400">
                        Period Range
                      </p>
                      <p className="mt-1 font-semibold text-slate-800">
                        {block.startDate} → {block.endDate}
                      </p>
                    </div>
                    <div className="rounded-xl border border-slate-100 bg-slate-50 p-3">
                      <p className="text-[11px] uppercase text-slate-400">
                        Tasks Completed
                      </p>
                      <p className="mt-1 text-lg font-bold text-indigo-700">
                        {block.completedTasks}{" "}
                        <span className="text-xs font-normal text-slate-500">
                          / {block.taskTarget}
                        </span>
                      </p>
                    </div>
                    <div className="rounded-xl border border-slate-100 bg-slate-50 p-3">
                      <p className="text-[11px] uppercase text-slate-400">
                        Focus Time
                      </p>
                      <p className="mt-1 text-lg font-bold text-emerald-700">
                        {formatDurationHuman(block.totalFocusSeconds)}
                      </p>
                    </div>
                    <div className="rounded-xl border border-slate-100 bg-slate-50 p-3">
                      <p className="text-[11px] uppercase text-slate-400">
                        Pomodoros &amp; Days Met
                      </p>
                      <p className="mt-1 text-lg font-bold text-rose-600">
                        {block.pomodoroSessions}{" "}
                        <span className="text-xs font-normal text-slate-500">
                          ({block.goalsMetDays}d met)
                        </span>
                      </p>
                    </div>
                  </>
                );
              })()}
            </div>
          )}
        </div>
      )}

      {/* Explicit Opt-In Shared Goals */}
      <div className="rounded-2xl border border-slate-200 bg-white p-4">
        <h4 className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">
          Shared Team Goals Today (Opt-in Only)
        </h4>
        {sharedGoals.length === 0 ? (
          <p className="text-xs text-slate-400">
            No workspace members are currently sharing their daily goals.
          </p>
        ) : (
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            {sharedGoals.map((item) => (
              <div
                key={item.goal.id}
                className="flex items-center justify-between gap-3 rounded-xl border border-slate-100 bg-slate-50 p-3 text-xs"
              >
                <div className="flex min-w-0 items-center gap-2.5">
                  <span
                    className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[10px] font-bold text-white"
                    style={{
                      backgroundColor: getAvatarColor(
                        item.member.avatarColor,
                        item.member.email
                      ),
                    }}
                  >
                    {getInitials(item.member.name, item.member.email)}
                  </span>
                  <div className="min-w-0">
                    <p className="truncate font-semibold text-slate-800">
                      {item.member.name}
                    </p>
                    <p className="text-[11px] text-slate-500">
                      Tasks {item.progress.completedTasks}/{item.goal.taskTarget} · Focus{" "}
                      {Math.round(item.progress.focusMinutes)}m/{item.goal.focusTimeTarget}m · 🍅{" "}
                      {item.progress.pomodoroSessions}/{item.goal.pomodoroTarget}
                    </p>
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
