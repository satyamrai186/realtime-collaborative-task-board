import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { socket } from "../socket";
import type {
  Board,
  PomodoroSessionDTO,
  PomodoroSessionType,
  PomodoroSettingsDTO,
  PomodoroStateResponse,
} from "../types/board";
import {
  completePomodoroSession,
  computePomodoroRemainingSeconds,
  fetchPomodoroState,
  formatDurationHuman,
  formatDurationMMSS,
  pausePomodoroSession,
  playPomodoroChime,
  resetPomodoroSession,
  resumePomodoroSession,
  startPomodoroSession,
  updatePomodoroSettings,
} from "../utils/productivityApi";

interface PomodoroPanelProps {
  board: Board;
  onSelectCard: (cardId: string) => void;
  onPomodoroStateSync?: (state: PomodoroStateResponse, clockOffsetMs: number) => void;
}

const SESSION_LABELS: Record<PomodoroSessionType, string> = {
  work: "Focus Work",
  short_break: "Short Break",
  long_break: "Long Break",
};

export function PomodoroPanel({
  board,
  onSelectCard,
  onPomodoroStateSync,
}: PomodoroPanelProps) {
  const [state, setState] = useState<PomodoroStateResponse | null>(null);
  const [clockOffsetMs, setClockOffsetMs] = useState(0);
  const [nowTick, setNowTick] = useState(() => Date.now());
  const [selectedType, setSelectedType] = useState<PomodoroSessionType>("work");
  const [selectedTaskId, setSelectedTaskId] = useState<string>("");
  const [showSettings, setShowSettings] = useState(false);

  const [workMinInput, setWorkMinInput] = useState(25);
  const [shortBreakInput, setShortBreakInput] = useState(5);
  const [longBreakInput, setLongBreakInput] = useState(15);
  const [autoSwitchInput, setAutoSwitchInput] = useState(true);

  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const completingSessionIdRef = useRef<string | null>(null);
  const allCards = board.lists.flatMap((l) => l.cards);

  const loadState = useCallback(async () => {
    try {
      const data = await fetchPomodoroState();
      const offset = new Date(data.serverNow).getTime() - Date.now();
      setClockOffsetMs(offset);
      setState(data);
      setWorkMinInput(data.settings.workMinutes);
      setShortBreakInput(data.settings.shortBreakMinutes);
      setLongBreakInput(data.settings.longBreakMinutes);
      setAutoSwitchInput(data.settings.autoSwitch);

      if (data.autoCompletedSession) {
        if (!data.settings.muted) playPomodoroChime();
        setNotice(
          `Completed ${SESSION_LABELS[data.autoCompletedSession.sessionType]} session while away!`
        );
      }
      onPomodoroStateSync?.(data, offset);
      setError(null);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to load Pomodoro state."
      );
    } finally {
      setLoading(false);
    }
  }, [onPomodoroStateSync]);

  useEffect(() => {
    void loadState();
  }, [loadState]);

  useEffect(() => {
    const handleSync = () => void loadState();
    const handleVisibility = () => {
      if (document.visibilityState === "visible") {
        setNowTick(Date.now());
        void loadState();
      }
    };
    socket.on("pomodoro_updated", handleSync);
    document.addEventListener("visibilitychange", handleVisibility);
    return () => {
      socket.off("pomodoro_updated", handleSync);
      document.removeEventListener("visibilitychange", handleVisibility);
    };
  }, [loadState]);

  const activeSession: PomodoroSessionDTO | null = state?.activeSession ?? null;
  const settings: PomodoroSettingsDTO = state?.settings ?? {
    workMinutes: 25,
    shortBreakMinutes: 5,
    longBreakMinutes: 15,
    autoSwitch: true,
    muted: false,
    workCyclesCompleted: 0,
  };

  useEffect(() => {
    if (!activeSession || activeSession.status !== "running") return;
    const id = window.setInterval(() => setNowTick(Date.now()), 250);
    return () => window.clearInterval(id);
  }, [activeSession]);

  void nowTick;

  const remainingSeconds = activeSession
    ? computePomodoroRemainingSeconds(activeSession, clockOffsetMs)
    : (selectedType === "short_break"
        ? settings.shortBreakMinutes
        : selectedType === "long_break"
          ? settings.longBreakMinutes
          : settings.workMinutes) * 60;

  // Trigger authoritative completion automatically when timestamp countdown reaches 0
  useEffect(() => {
    if (
      !activeSession ||
      activeSession.status !== "running" ||
      remainingSeconds > 0
    ) {
      return;
    }
    if (completingSessionIdRef.current === activeSession.id) return;
    completingSessionIdRef.current = activeSession.id;

    completePomodoroSession(activeSession.id)
      .then(async (res) => {
        if (!res.settings.muted) {
          playPomodoroChime();
        }
        setSelectedType(res.nextSessionType);
        if (res.settings.autoSwitch) {
          await startPomodoroSession({
            sessionType: res.nextSessionType,
            taskId: res.completedSession.taskId || selectedTaskId || null,
            workspaceId: board.workspaceId,
          });
          setNotice(
            `${SESSION_LABELS[res.completedSession.sessionType]} complete! Switched to ${SESSION_LABELS[res.nextSessionType]}.`
          );
        } else {
          setNotice(
            `${SESSION_LABELS[res.completedSession.sessionType]} complete! Next up: ${SESSION_LABELS[res.nextSessionType]}.`
          );
        }
        await loadState();
      })
      .catch(() => {
        void loadState();
      })
      .finally(() => {
        completingSessionIdRef.current = null;
      });
  }, [
    activeSession,
    board.workspaceId,
    loadState,
    remainingSeconds,
    selectedTaskId,
  ]);

  const handleStart = async () => {
    if (busy || activeSession) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await startPomodoroSession({
        sessionType: selectedType,
        taskId: selectedTaskId || null,
        workspaceId: board.workspaceId,
      });
      await loadState();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to start Pomodoro.");
    } finally {
      setBusy(false);
    }
  };

  const handlePause = async () => {
    if (!activeSession || busy) return;
    setBusy(true);
    setError(null);
    try {
      await pausePomodoroSession(activeSession.id);
      await loadState();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to pause.");
    } finally {
      setBusy(false);
    }
  };

  const handleResume = async () => {
    if (!activeSession || busy) return;
    setBusy(true);
    setError(null);
    try {
      await resumePomodoroSession(activeSession.id);
      await loadState();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to resume.");
    } finally {
      setBusy(false);
    }
  };

  const handleReset = async () => {
    if (!activeSession || busy) return;
    setBusy(true);
    setError(null);
    try {
      await resetPomodoroSession(activeSession.id);
      setNotice("Pomodoro session reset.");
      await loadState();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to reset.");
    } finally {
      setBusy(false);
    }
  };

  const handleToggleMute = async () => {
    try {
      await updatePomodoroSettings({ muted: !settings.muted });
      await loadState();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to update mute.");
    }
  };

  const handleSaveSettings = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await updatePomodoroSettings({
        workMinutes: workMinInput,
        shortBreakMinutes: shortBreakInput,
        longBreakMinutes: longBreakInput,
        autoSwitch: autoSwitchInput,
      });
      setShowSettings(false);
      setNotice("Pomodoro preferences saved.");
      await loadState();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Invalid settings.");
    } finally {
      setBusy(false);
    }
  };

  const displayType: PomodoroSessionType =
    activeSession?.sessionType ?? selectedType;
  const totalPlanned =
    activeSession?.plannedDuration ??
    (displayType === "short_break"
      ? settings.shortBreakMinutes
      : displayType === "long_break"
        ? settings.longBreakMinutes
        : settings.workMinutes) * 60;
  const progressRatio =
    totalPlanned > 0
      ? Math.max(0, Math.min(1, (totalPlanned - remainingSeconds) / totalPlanned))
      : 0;
  const cycleCountMod4 = settings.workCyclesCompleted % 4;

  return (
    <div className="space-y-4 text-slate-900">
      {error && (
        <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
          {error}
        </div>
      )}
      {notice && (
        <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-medium text-emerald-800">
          {notice}
        </div>
      )}

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        {/* Main Countdown Card */}
        <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs lg:col-span-7">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              {(["work", "short_break", "long_break"] as PomodoroSessionType[]).map(
                (t) => (
                  <button
                    key={t}
                    type="button"
                    disabled={Boolean(activeSession)}
                    onClick={() => setSelectedType(t)}
                    className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                      displayType === t
                        ? t === "work"
                          ? "bg-rose-600 text-white"
                          : "bg-emerald-600 text-white"
                        : "bg-slate-100 text-slate-600 hover:bg-slate-200 disabled:opacity-50"
                    }`}
                  >
                    {SESSION_LABELS[t]}
                  </button>
                )
              )}
            </div>

            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => void handleToggleMute()}
                title={settings.muted ? "Unmute chime" : "Mute chime"}
                className={`rounded-lg border px-2.5 py-1 text-xs font-medium ${
                  settings.muted
                    ? "border-slate-300 bg-slate-100 text-slate-600"
                    : "border-indigo-200 bg-indigo-50 text-indigo-700"
                }`}
              >
                {settings.muted ? "🔇 Muted" : "🔔 Sound On"}
              </button>
              <button
                type="button"
                onClick={() => setShowSettings((prev) => !prev)}
                className="rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-600 hover:bg-slate-100"
              >
                ⚙ Settings
              </button>
            </div>
          </div>

          {showSettings && (
            <form
              onSubmit={(e) => void handleSaveSettings(e)}
              className="mb-4 rounded-xl border border-slate-200 bg-slate-50 p-3.5 text-xs"
            >
              <div className="grid grid-cols-3 gap-2.5">
                <div>
                  <label className="mb-1 block font-semibold text-slate-600">
                    Work (min)
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={120}
                    value={workMinInput}
                    onChange={(e) => setWorkMinInput(Number(e.target.value))}
                    className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-slate-900"
                  />
                </div>
                <div>
                  <label className="mb-1 block font-semibold text-slate-600">
                    Short Break
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={60}
                    value={shortBreakInput}
                    onChange={(e) => setShortBreakInput(Number(e.target.value))}
                    className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-slate-900"
                  />
                </div>
                <div>
                  <label className="mb-1 block font-semibold text-slate-600">
                    Long Break
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={90}
                    value={longBreakInput}
                    onChange={(e) => setLongBreakInput(Number(e.target.value))}
                    className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-slate-900"
                  />
                </div>
              </div>
              <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
                <label className="inline-flex items-center gap-2 font-medium text-slate-700">
                  <input
                    type="checkbox"
                    checked={autoSwitchInput}
                    onChange={(e) => setAutoSwitchInput(e.target.checked)}
                    className="rounded border-slate-300"
                  />
                  Automatically switch to next session
                </label>
                <button
                  type="submit"
                  disabled={busy}
                  className="rounded-lg bg-indigo-600 px-3 py-1.5 font-semibold text-white hover:bg-indigo-500"
                >
                  Save Durations
                </button>
              </div>
            </form>
          )}

          {/* Countdown Display */}
          <div className="my-4 flex flex-col items-center">
            <span
              className={`mb-2 rounded-full px-3 py-0.5 text-[11px] font-bold uppercase tracking-wide ${
                displayType === "work"
                  ? "bg-rose-100 text-rose-700"
                  : "bg-emerald-100 text-emerald-700"
              }`}
            >
              {SESSION_LABELS[displayType]} ·{" "}
              {activeSession ? activeSession.status : "ready"}
            </span>

            <div className="font-mono text-5xl font-extrabold tracking-tight text-slate-900 sm:text-6xl">
              {loading && !state ? "--:--" : formatDurationMMSS(remainingSeconds)}
            </div>

            <div className="mt-3 h-2 w-full max-w-sm overflow-hidden rounded-full bg-slate-100">
              <div
                className={`h-full rounded-full transition-all duration-300 ${
                  displayType === "work" ? "bg-rose-500" : "bg-emerald-500"
                }`}
                style={{ width: `${Math.round(progressRatio * 100)}%` }}
              />
            </div>

            <p className="mt-2 text-xs text-slate-500">
              Work cycle before Long Break:{" "}
              <span className="font-semibold text-slate-700">
                {cycleCountMod4} / 4
              </span>
            </p>
          </div>

          {/* Associate with Task */}
          <div className="mx-auto mb-4 max-w-sm">
            <label className="mb-1 block text-center text-[11px] font-semibold uppercase tracking-wide text-slate-400">
              Focus Task (Optional)
            </label>
            {activeSession ? (
              <p className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-center text-xs font-medium text-slate-700">
                {activeSession.taskTitle
                  ? `Linked task: ${activeSession.taskTitle}`
                  : "Unlinked focus session"}
              </p>
            ) : (
              <select
                aria-label="Associate Pomodoro with task"
                value={selectedTaskId}
                onChange={(e) => setSelectedTaskId(e.target.value)}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs text-slate-800"
              >
                <option value="">No specific task selected</option>
                {allCards.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.title}
                  </option>
                ))}
              </select>
            )}
          </div>

          {/* Controls */}
          <div className="flex flex-wrap items-center justify-center gap-2.5">
            {!activeSession ? (
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleStart()}
                className="rounded-xl bg-indigo-600 px-6 py-2.5 text-sm font-bold text-white shadow-sm transition hover:bg-indigo-500 disabled:opacity-50"
              >
                ▶ Start {SESSION_LABELS[selectedType]}
              </button>
            ) : (
              <>
                {activeSession.status === "running" ? (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handlePause()}
                    className="rounded-xl border border-amber-300 bg-amber-50 px-5 py-2 text-sm font-semibold text-amber-800 hover:bg-amber-100"
                  >
                    ❚❚ Pause
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleResume()}
                    className="rounded-xl bg-emerald-600 px-5 py-2 text-sm font-semibold text-white hover:bg-emerald-500"
                  >
                    ▶ Resume
                  </button>
                )}
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleReset()}
                  className="rounded-xl border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-100"
                >
                  ↺ Reset
                </button>
              </>
            )}
          </div>
        </div>

        {/* Focus Stats & Completed Sessions */}
        <div className="flex flex-col gap-4 lg:col-span-5">
          <div className="grid grid-cols-2 gap-3">
            <div className="rounded-2xl border border-slate-200 bg-white p-4">
              <p className="text-[11px] font-semibold uppercase text-slate-400">
                Today Completed
              </p>
              <p className="mt-1 text-2xl font-bold text-rose-600">
                {state?.todayStats.completedSessions ?? 0}
              </p>
              <p className="mt-0.5 text-xs text-slate-500">
                {formatDurationHuman(state?.todayStats.focusSeconds ?? 0)} focus
              </p>
            </div>
            <div className="rounded-2xl border border-slate-200 bg-white p-4">
              <p className="text-[11px] font-semibold uppercase text-slate-400">
                Weekly Completed
              </p>
              <p className="mt-1 text-2xl font-bold text-indigo-700">
                {state?.weekStats.completedSessions ?? 0}
              </p>
              <p className="mt-0.5 text-xs text-slate-500">
                {formatDurationHuman(state?.weekStats.focusSeconds ?? 0)} focus
              </p>
            </div>
          </div>

          <div className="flex-1 rounded-2xl border border-slate-200 bg-white p-4">
            <h4 className="mb-2.5 text-xs font-semibold uppercase tracking-wide text-slate-500">
              Completed Sessions
            </h4>
            {!state || state.recentSessions.length === 0 ? (
              <p className="py-6 text-center text-xs text-slate-400">
                Complete a Pomodoro session to see your log here.
              </p>
            ) : (
              <ul className="kanban-scroll max-h-60 space-y-2 overflow-y-auto pr-1 text-xs">
                {state.recentSessions.map((sess) => (
                  <li
                    key={sess.id}
                    className="flex items-center justify-between gap-2 rounded-lg border border-slate-100 bg-slate-50 px-3 py-2"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span
                          className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                            sess.sessionType === "work"
                              ? "bg-rose-100 text-rose-700"
                              : "bg-emerald-100 text-emerald-700"
                          }`}
                        >
                          {SESSION_LABELS[sess.sessionType]}
                        </span>
                        {sess.taskId && sess.taskTitle ? (
                          <button
                            type="button"
                            onClick={() => onSelectCard(sess.taskId!)}
                            className="truncate font-medium text-slate-800 hover:text-indigo-700 hover:underline"
                          >
                            {sess.taskTitle}
                          </button>
                        ) : (
                          <span className="text-slate-500">General focus</span>
                        )}
                      </div>
                      <p className="mt-0.5 text-[10px] text-slate-400">
                        {sess.completedAt
                          ? new Date(sess.completedAt).toLocaleString()
                          : ""}
                      </p>
                    </div>
                    <span className="font-mono font-semibold text-slate-700">
                      {formatDurationHuman(sess.duration)}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
