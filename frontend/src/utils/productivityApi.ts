import { API_BASE_URL } from "../socket";
import type {
  Card,
  DailyGoalHistoryResponse,
  DailyGoalWithProgress,
  PomodoroSessionDTO,
  PomodoroSessionType,
  PomodoroSettingsDTO,
  PomodoroStateResponse,
  ProductivityDashboardResponse,
  ReminderType,
  SharedWorkspaceGoalEntry,
  TaskReminderDTO,
  TimeEntryDTO,
  TimeReportResponse,
} from "../types/board";

function authHeaders(): Record<string, string> {
  const token = localStorage.getItem("auth_token") ?? "";
  return { Authorization: `Bearer ${token}` };
}

function jsonHeaders(): Record<string, string> {
  return {
    "Content-Type": "application/json",
    ...authHeaders(),
  };
}

async function parseJsonOrThrow<T>(resp: Response, fallbackMsg: string): Promise<T> {
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    throw new Error(
      typeof data?.error === "string" ? data.error : `${fallbackMsg} (${resp.status})`
    );
  }
  return data as T;
}

export function getClientTzParams(): { date: string; tzOffsetMinutes: number } {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return {
    date: `${y}-${m}-${d}`,
    tzOffsetMinutes: now.getTimezoneOffset(),
  };
}

export function formatDurationHMS(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const hrs = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(hrs)}:${pad(mins)}:${pad(secs)}`;
}

export function formatDurationMMSS(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(mins)}:${pad(secs)}`;
}

export function formatDurationHuman(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const hrs = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  if (hrs > 0) return `${hrs}h ${mins}m`;
  if (mins > 0) return `${mins}m ${secs}s`;
  return `${secs}s`;
}

export function computeLiveEntrySeconds(
  entry: TimeEntryDTO | null,
  serverClockOffsetMs = 0
): number {
  if (!entry) return 0;
  const base = Number(entry.accumulatedDuration ?? entry.duration) || 0;
  if (entry.status === "running" && entry.lastResumedAt) {
    const nowServerMs = Date.now() + serverClockOffsetMs;
    const elapsed = Math.max(
      0,
      Math.floor((nowServerMs - new Date(entry.lastResumedAt).getTime()) / 1000)
    );
    return base + elapsed;
  }
  return entry.duration ?? base;
}

export function computePomodoroRemainingSeconds(
  session: PomodoroSessionDTO | null,
  serverClockOffsetMs = 0
): number {
  if (!session) return 0;
  if (session.status === "running" && session.endsAt) {
    const nowServerMs = Date.now() + serverClockOffsetMs;
    return Math.max(
      0,
      Math.ceil((new Date(session.endsAt).getTime() - nowServerMs) / 1000)
    );
  }
  if (session.status === "paused") {
    return Math.max(0, session.plannedDuration - (session.elapsedBeforePause || 0));
  }
  return 0;
}

export function playPomodoroChime(): void {
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext })
        .webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const playTone = (freq: number, delaySec: number, durationSec: number) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(freq, ctx.currentTime + delaySec);
      gain.gain.setValueAtTime(0.001, ctx.currentTime + delaySec);
      gain.gain.exponentialRampToValueAtTime(0.16, ctx.currentTime + delaySec + 0.03);
      gain.gain.exponentialRampToValueAtTime(
        0.001,
        ctx.currentTime + delaySec + durationSec
      );
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(ctx.currentTime + delaySec);
      osc.stop(ctx.currentTime + delaySec + durationSec + 0.02);
    };
    playTone(587.33, 0, 0.28);
    playTone(880, 0.22, 0.45);
    window.setTimeout(() => {
      void ctx.close().catch(() => {});
    }, 1000);
  } catch {
    // Audio playback blocked cleanly without interrupting UX
  }
}

// Calendar
export async function updateCardDueDate(
  cardId: string,
  dueDate: string | null
): Promise<{ card: Card }> {
  const resp = await fetch(`${API_BASE_URL}/api/cards/${cardId}/due-date`, {
    method: "PATCH",
    headers: jsonHeaders(),
    body: JSON.stringify({ dueDate }),
  });
  return parseJsonOrThrow<{ card: Card }>(resp, "Failed to update task deadline");
}

// Time Tracker
export async function fetchActiveTimer(): Promise<{
  activeEntry: TimeEntryDTO | null;
  serverNow: string;
}> {
  const resp = await fetch(`${API_BASE_URL}/api/timer/active`, {
    headers: authHeaders(),
  });
  return parseJsonOrThrow(resp, "Failed to load active timer");
}

export async function fetchCardTimeEntries(cardId: string): Promise<{
  entries: TimeEntryDTO[];
  totalSeconds: number;
  activeEntryForUser: TimeEntryDTO | null;
  serverNow: string;
}> {
  const resp = await fetch(`${API_BASE_URL}/api/cards/${cardId}/time-entries`, {
    headers: authHeaders(),
  });
  return parseJsonOrThrow(resp, "Failed to load task time entries");
}

export async function startCardTimer(cardId: string): Promise<{
  entry: TimeEntryDTO;
  serverNow: string;
}> {
  const resp = await fetch(`${API_BASE_URL}/api/cards/${cardId}/timer/start`, {
    method: "POST",
    headers: authHeaders(),
  });
  return parseJsonOrThrow(resp, "Failed to start timer");
}

export async function pauseTimeEntry(entryId: string): Promise<{
  entry: TimeEntryDTO;
  serverNow: string;
}> {
  const resp = await fetch(`${API_BASE_URL}/api/timer/${entryId}/pause`, {
    method: "POST",
    headers: authHeaders(),
  });
  return parseJsonOrThrow(resp, "Failed to pause timer");
}

export async function resumeTimeEntry(entryId: string): Promise<{
  entry: TimeEntryDTO;
  serverNow: string;
}> {
  const resp = await fetch(`${API_BASE_URL}/api/timer/${entryId}/resume`, {
    method: "POST",
    headers: authHeaders(),
  });
  return parseJsonOrThrow(resp, "Failed to resume timer");
}

export async function stopTimeEntry(entryId: string): Promise<{
  entry: TimeEntryDTO;
  serverNow: string;
}> {
  const resp = await fetch(`${API_BASE_URL}/api/timer/${entryId}/stop`, {
    method: "POST",
    headers: authHeaders(),
  });
  return parseJsonOrThrow(resp, "Failed to stop timer");
}

export async function fetchWorkspaceTimeReports(
  workspaceId: string,
  params: { period: "daily" | "weekly" | "all"; userId?: string; taskId?: string }
): Promise<TimeReportResponse> {
  const { date, tzOffsetMinutes } = getClientTzParams();
  const qs = new URLSearchParams({
    period: params.period,
    date,
    tzOffsetMinutes: String(tzOffsetMinutes),
  });
  if (params.userId && params.userId !== "all") qs.set("userId", params.userId);
  if (params.taskId && params.taskId !== "all") qs.set("taskId", params.taskId);

  const resp = await fetch(
    `${API_BASE_URL}/api/workspaces/${workspaceId}/time-reports?${qs.toString()}`,
    { headers: authHeaders() }
  );
  return parseJsonOrThrow<TimeReportResponse>(resp, "Failed to load time reports");
}

// Pomodoro
export async function fetchPomodoroState(): Promise<PomodoroStateResponse> {
  const { tzOffsetMinutes } = getClientTzParams();
  const resp = await fetch(
    `${API_BASE_URL}/api/pomodoro/state?tzOffsetMinutes=${tzOffsetMinutes}`,
    { headers: authHeaders() }
  );
  return parseJsonOrThrow<PomodoroStateResponse>(resp, "Failed to load Pomodoro timer");
}

export async function updatePomodoroSettings(
  patch: Partial<Omit<PomodoroSettingsDTO, "workCyclesCompleted">>
): Promise<{ settings: PomodoroSettingsDTO }> {
  const resp = await fetch(`${API_BASE_URL}/api/pomodoro/settings`, {
    method: "PUT",
    headers: jsonHeaders(),
    body: JSON.stringify(patch),
  });
  return parseJsonOrThrow(resp, "Failed to update Pomodoro settings");
}

export async function startPomodoroSession(params: {
  sessionType: PomodoroSessionType;
  taskId?: string | null;
  workspaceId?: string | null;
}): Promise<{ session: PomodoroSessionDTO; serverNow: string }> {
  const resp = await fetch(`${API_BASE_URL}/api/pomodoro/start`, {
    method: "POST",
    headers: jsonHeaders(),
    body: JSON.stringify(params),
  });
  return parseJsonOrThrow(resp, "Failed to start Pomodoro session");
}

export async function pausePomodoroSession(
  sessionId: string
): Promise<{ session: PomodoroSessionDTO; serverNow: string }> {
  const resp = await fetch(`${API_BASE_URL}/api/pomodoro/${sessionId}/pause`, {
    method: "POST",
    headers: authHeaders(),
  });
  return parseJsonOrThrow(resp, "Failed to pause Pomodoro session");
}

export async function resumePomodoroSession(
  sessionId: string
): Promise<{ session: PomodoroSessionDTO; serverNow: string }> {
  const resp = await fetch(`${API_BASE_URL}/api/pomodoro/${sessionId}/resume`, {
    method: "POST",
    headers: authHeaders(),
  });
  return parseJsonOrThrow(resp, "Failed to resume Pomodoro session");
}

export async function completePomodoroSession(sessionId: string): Promise<{
  completedSession: PomodoroSessionDTO;
  nextSessionType: PomodoroSessionType;
  settings: PomodoroSettingsDTO;
  serverNow: string;
}> {
  const resp = await fetch(`${API_BASE_URL}/api/pomodoro/${sessionId}/complete`, {
    method: "POST",
    headers: authHeaders(),
  });
  return parseJsonOrThrow(resp, "Failed to complete Pomodoro session");
}

export async function resetPomodoroSession(sessionId: string): Promise<void> {
  const resp = await fetch(`${API_BASE_URL}/api/pomodoro/${sessionId}/reset`, {
    method: "POST",
    headers: authHeaders(),
  });
  await parseJsonOrThrow(resp, "Failed to reset Pomodoro session");
}

// Daily Goals
export async function fetchTodayDailyGoal(): Promise<DailyGoalWithProgress> {
  const { date, tzOffsetMinutes } = getClientTzParams();
  const resp = await fetch(
    `${API_BASE_URL}/api/productivity/goals/today?date=${date}&tzOffsetMinutes=${tzOffsetMinutes}`,
    { headers: authHeaders() }
  );
  return parseJsonOrThrow(resp, "Failed to load daily goals");
}

export async function saveTodayDailyGoal(payload: {
  taskTarget: number;
  focusTimeTarget: number;
  pomodoroTarget: number;
  shareWithTeam: boolean;
}): Promise<DailyGoalWithProgress> {
  const { date, tzOffsetMinutes } = getClientTzParams();
  const resp = await fetch(`${API_BASE_URL}/api/productivity/goals/today`, {
    method: "PUT",
    headers: jsonHeaders(),
    body: JSON.stringify({ ...payload, date, tzOffsetMinutes }),
  });
  return parseJsonOrThrow(resp, "Failed to save daily goals");
}

export async function fetchGoalsHistory(
  days = 14
): Promise<DailyGoalHistoryResponse> {
  const { tzOffsetMinutes } = getClientTzParams();
  const resp = await fetch(
    `${API_BASE_URL}/api/productivity/goals/history?days=${days}&tzOffsetMinutes=${tzOffsetMinutes}`,
    { headers: authHeaders() }
  );
  return parseJsonOrThrow(resp, "Failed to load goal history");
}

export async function fetchSharedWorkspaceGoals(
  workspaceId: string
): Promise<{ sharedGoals: SharedWorkspaceGoalEntry[] }> {
  const { date, tzOffsetMinutes } = getClientTzParams();
  const resp = await fetch(
    `${API_BASE_URL}/api/workspaces/${workspaceId}/goals/shared?date=${date}&tzOffsetMinutes=${tzOffsetMinutes}`,
    { headers: authHeaders() }
  );
  return parseJsonOrThrow(resp, "Failed to load shared goals");
}

// Reminders
export async function fetchCardReminders(
  cardId: string
): Promise<{ reminders: TaskReminderDTO[] }> {
  const resp = await fetch(`${API_BASE_URL}/api/cards/${cardId}/reminders`, {
    headers: authHeaders(),
  });
  return parseJsonOrThrow(resp, "Failed to load task reminders");
}

export async function createCardReminder(
  cardId: string,
  payload: { notificationType: ReminderType; customReminderTime?: string }
): Promise<{ reminder: TaskReminderDTO }> {
  const resp = await fetch(`${API_BASE_URL}/api/cards/${cardId}/reminders`, {
    method: "POST",
    headers: jsonHeaders(),
    body: JSON.stringify(payload),
  });
  return parseJsonOrThrow(resp, "Failed to schedule reminder");
}

export async function deleteCardReminder(
  reminderId: string
): Promise<{ deletedId: string }> {
  const resp = await fetch(`${API_BASE_URL}/api/reminders/${reminderId}`, {
    method: "DELETE",
    headers: authHeaders(),
  });
  return parseJsonOrThrow(resp, "Failed to cancel reminder");
}

// Dashboard Aggregator
export async function fetchProductivityDashboard(
  boardId: string
): Promise<ProductivityDashboardResponse> {
  const { date, tzOffsetMinutes } = getClientTzParams();
  const resp = await fetch(
    `${API_BASE_URL}/api/boards/${boardId}/productivity-dashboard?date=${date}&tzOffsetMinutes=${tzOffsetMinutes}`,
    { headers: authHeaders() }
  );
  return parseJsonOrThrow(resp, "Failed to load productivity dashboard");
}
