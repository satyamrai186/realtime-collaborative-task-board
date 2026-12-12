import { useCallback, useEffect, useState } from "react";
import { socket } from "../socket";
import type {
  Board,
  ProductivityDashboardResponse,
  TimeEntryDTO,
} from "../types/board";
import {
  deleteCardReminder,
  fetchProductivityDashboard,
  formatDurationHuman,
} from "../utils/productivityApi";
import { DailyGoalsPanel } from "./DailyGoalsPanel";
import { PomodoroPanel } from "./PomodoroPanel";
import { TimeReportsPanel } from "./TimeReportsPanel";

interface ProductivityHubProps {
  board: Board;
  isReadOnly: boolean;
  initialTab?: "overview" | "pomodoro" | "time";
  onSelectCard: (cardId: string) => void;
  onActiveTimerChange?: (entry: TimeEntryDTO | null, clockOffsetMs: number) => void;
}

export function ProductivityHub({
  board,
  isReadOnly,
  initialTab = "overview",
  onSelectCard,
  onActiveTimerChange,
}: ProductivityHubProps) {
  const [tab, setTab] = useState<"overview" | "pomodoro" | "time">(initialTab);
  const [dashboard, setDashboard] =
    useState<ProductivityDashboardResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setTab(initialTab);
  }, [initialTab]);

  const loadDashboard = useCallback(async () => {
    try {
      const data = await fetchProductivityDashboard(board.id);
      const offset = new Date(data.serverNow).getTime() - Date.now();
      setDashboard(data);
      onActiveTimerChange?.(data.activeTimer, offset);
      setError(null);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Failed to load productivity dashboard."
      );
    } finally {
      setLoading(false);
    }
  }, [board.id, onActiveTimerChange]);

  useEffect(() => {
    setLoading(true);
    void loadDashboard();
  }, [loadDashboard]);

  useEffect(() => {
    const refresh = () => void loadDashboard();
    socket.on("board_sync", refresh);
    socket.on("card_deleted", refresh);
    socket.on("time_entry_updated", refresh);
    socket.on("pomodoro_updated", refresh);
    socket.on("productivity_updated", refresh);
    socket.on("reminders_updated", refresh);
    return () => {
      socket.off("board_sync", refresh);
      socket.off("card_deleted", refresh);
      socket.off("time_entry_updated", refresh);
      socket.off("pomodoro_updated", refresh);
      socket.off("productivity_updated", refresh);
      socket.off("reminders_updated", refresh);
    };
  }, [loadDashboard]);

  const handleCancelReminder = async (reminderId: string) => {
    try {
      await deleteCardReminder(reminderId);
      await loadDashboard();
    } catch {
      // ignore transient
    }
  };

  return (
    <div className="mx-auto flex w-full max-w-7xl flex-1 flex-col gap-4 p-4 sm:p-5">
      <div className="rounded-2xl border border-white/20 bg-white/95 p-4 text-slate-900 shadow-lg backdrop-blur-sm sm:p-5">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 pb-3.5">
          <div>
            <h2 className="text-base font-bold text-slate-900 sm:text-lg">
              Productivity Workspace Hub
            </h2>
            <p className="text-xs text-slate-500">
              Live database insights across deadlines, time tracking, Pomodoro sessions, daily goals &amp; reminders.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-1 rounded-xl border border-slate-200 bg-slate-100 p-1 text-xs font-medium">
            <button
              type="button"
              onClick={() => setTab("overview")}
              className={`rounded-lg px-3 py-1.5 transition ${
                tab === "overview"
                  ? "bg-white font-semibold text-indigo-700 shadow-xs"
                  : "text-slate-600 hover:text-slate-900"
              }`}
            >
              📊 Overview &amp; Goals
            </button>
            <button
              type="button"
              onClick={() => setTab("pomodoro")}
              className={`rounded-lg px-3 py-1.5 transition ${
                tab === "pomodoro"
                  ? "bg-white font-semibold text-rose-700 shadow-xs"
                  : "text-slate-600 hover:text-slate-900"
              }`}
            >
              🍅 Pomodoro Timer
            </button>
            <button
              type="button"
              onClick={() => setTab("time")}
              className={`rounded-lg px-3 py-1.5 transition ${
                tab === "time"
                  ? "bg-white font-semibold text-emerald-700 shadow-xs"
                  : "text-slate-600 hover:text-slate-900"
              }`}
            >
              ⏱ Time Tracker &amp; Reports
            </button>
          </div>
        </div>

        {error && (
          <div className="mb-4 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
            {error}
          </div>
        )}

        {/* 7 Required Dashboard Productivity Widgets */}
        {loading && !dashboard ? (
          <div className="py-8 text-center text-xs text-slate-500">
            Loading productivity widgets...
          </div>
        ) : (
          dashboard && (
            <div className="mb-5 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
              {/* 1. Today's Tasks */}
              <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3.5">
                <p className="text-[11px] font-semibold uppercase text-slate-400">
                  Today&apos;s Tasks
                </p>
                <p className="mt-1 text-2xl font-bold text-slate-900">
                  {dashboard.todaysTasks.length}
                </p>
                <div className="mt-2 space-y-1">
                  {dashboard.todaysTasks.length === 0 ? (
                    <p className="text-[11px] text-slate-400">Nothing due today</p>
                  ) : (
                    dashboard.todaysTasks.slice(0, 2).map((t) => (
                      <button
                        key={t.id}
                        type="button"
                        onClick={() => onSelectCard(t.id)}
                        className="block w-full truncate text-left text-[11px] font-medium text-indigo-700 hover:underline"
                      >
                        • {t.title}
                      </button>
                    ))
                  )}
                </div>
              </div>

              {/* 2. Upcoming Deadlines */}
              <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3.5">
                <p className="text-[11px] font-semibold uppercase text-slate-400">
                  Upcoming Deadlines (7d)
                </p>
                <p className="mt-1 text-2xl font-bold text-indigo-700">
                  {dashboard.upcomingDeadlines.length}
                </p>
                <div className="mt-2 space-y-1">
                  {dashboard.upcomingDeadlines.length === 0 ? (
                    <p className="text-[11px] text-slate-400">No upcoming deadlines</p>
                  ) : (
                    dashboard.upcomingDeadlines.slice(0, 2).map((t) => (
                      <button
                        key={t.id}
                        type="button"
                        onClick={() => onSelectCard(t.id)}
                        className="block w-full truncate text-left text-[11px] font-medium text-slate-700 hover:text-indigo-700 hover:underline"
                      >
                        • {t.title} (
                        {t.dueDate
                          ? new Date(t.dueDate).toLocaleDateString()
                          : ""}
                        )
                      </button>
                    ))
                  )}
                </div>
              </div>

              {/* 3. Overdue Tasks */}
              <div
                className={`rounded-xl border p-3.5 ${
                  dashboard.overdueTasks.length > 0
                    ? "border-rose-200 bg-rose-50/80"
                    : "border-slate-200 bg-slate-50/70"
                }`}
              >
                <p className="text-[11px] font-semibold uppercase text-rose-600">
                  Overdue Tasks
                </p>
                <p className="mt-1 text-2xl font-bold text-rose-700">
                  {dashboard.overdueTasks.length}
                </p>
                <div className="mt-2 space-y-1">
                  {dashboard.overdueTasks.length === 0 ? (
                    <p className="text-[11px] text-emerald-700">
                      Zero overdue tasks!
                    </p>
                  ) : (
                    dashboard.overdueTasks.slice(0, 2).map((t) => (
                      <button
                        key={t.id}
                        type="button"
                        onClick={() => onSelectCard(t.id)}
                        className="block w-full truncate text-left text-[11px] font-medium text-rose-800 hover:underline"
                      >
                        ⚠ {t.title}
                      </button>
                    ))
                  )}
                </div>
              </div>

              {/* 4. Today's Focus Time + 5. Pomodoros + 6. Goal Progress + 7. Upcoming Reminders */}
              <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3.5">
                <div className="flex items-center justify-between">
                  <p className="text-[11px] font-semibold uppercase text-slate-400">
                    Focus &amp; Daily Goal
                  </p>
                  <span className="rounded-full bg-indigo-100 px-2 py-0.5 text-[10px] font-bold text-indigo-700">
                    {dashboard.dailyGoal.progress.overallPct}% Goal
                  </span>
                </div>
                <p className="mt-1 text-lg font-bold text-slate-900">
                  {formatDurationHuman(dashboard.focusStats.todayFocusSeconds)}{" "}
                  <span className="text-xs font-normal text-slate-500">
                    · 🍅 {dashboard.pomodoroStats.todayCompletedSessions}
                  </span>
                </p>
                <p className="mt-1 text-[11px] text-slate-500">
                  Reminders scheduled:{" "}
                  <span className="font-semibold text-slate-800">
                    {dashboard.upcomingReminders.length}
                  </span>
                </p>
                {dashboard.upcomingReminders[0] && (
                  <div className="mt-1 flex items-center justify-between gap-1 text-[10px] text-slate-500">
                    <span className="truncate">
                      Next: {dashboard.upcomingReminders[0].taskTitle || "Task"} (
                      {new Date(
                        dashboard.upcomingReminders[0].reminderTime
                      ).toLocaleTimeString([], {
                        hour: "2-digit",
                        minute: "2-digit",
                      })}
                      )
                    </span>
                    {!isReadOnly && (
                      <button
                        type="button"
                        onClick={() =>
                          void handleCancelReminder(
                            dashboard.upcomingReminders[0].id
                          )
                        }
                        className="text-rose-600 hover:underline"
                      >
                        Cancel
                      </button>
                    )}
                  </div>
                )}
              </div>
            </div>
          )
        )}

        {tab === "overview" && (
          <DailyGoalsPanel
            workspaceId={board.workspaceId}
            onGoalsUpdated={() => void loadDashboard()}
          />
        )}
        {tab === "pomodoro" && (
          <PomodoroPanel board={board} onSelectCard={onSelectCard} />
        )}
        {tab === "time" && (
          <TimeReportsPanel
            board={board}
            isReadOnly={isReadOnly}
            onSelectCard={onSelectCard}
            onActiveTimerChange={onActiveTimerChange}
          />
        )}
      </div>
    </div>
  );
}
