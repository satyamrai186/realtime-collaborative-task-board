import { useCallback, useEffect, useState } from "react";
import { API_BASE_URL, socket } from "../socket";
import type {
  AchievementBadge,
  LeaderboardEntry,
  LeaderboardPeriod,
  WorkspaceSummary,
} from "../types/board";
import { getAvatarColor, getInitials } from "../utils/avatar";

interface LeaderboardModalProps {
  currentWorkspaceId: string;
  currentUserId: string;
  workspaces: WorkspaceSummary[];
  onClose: () => void;
}

export function LeaderboardModal({
  currentWorkspaceId,
  currentUserId,
  workspaces,
  onClose,
}: LeaderboardModalProps) {
  const [selectedWsId, setSelectedWsId] = useState(currentWorkspaceId);
  const [period, setPeriod] = useState<LeaderboardPeriod>("all");
  const [rankings, setRankings] = useState<LeaderboardEntry[]>([]);
  const [catalog, setCatalog] = useState<AchievementBadge[]>([]);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const loadLeaderboard = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    const token = localStorage.getItem("auth_token") ?? "";
    try {
      const resp = await fetch(
        `${API_BASE_URL}/api/workspaces/${selectedWsId}/leaderboard?period=${period}`,
        { headers: { Authorization: `Bearer ${token}` } }
      );
      const data = await resp.json();
      if (!resp.ok) {
        setErrorMsg(data.error ?? "Failed to load leaderboard.");
        return;
      }
      setRankings(data.rankings ?? []);
      setCatalog(data.catalog ?? []);
    } catch {
      setErrorMsg("Network error loading leaderboard.");
    } finally {
      setLoading(false);
    }
  }, [selectedWsId, period]);

  useEffect(() => {
    void loadLeaderboard();
  }, [loadLeaderboard]);

  useEffect(() => {
    const handleUpdated = (payload: { workspaceId: string }) => {
      if (payload.workspaceId === selectedWsId) {
        void loadLeaderboard();
      }
    };
    socket.on("leaderboard_updated", handleUpdated);
    return () => {
      socket.off("leaderboard_updated", handleUpdated);
    };
  }, [selectedWsId, loadLeaderboard]);

  useEffect(() => {
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", handleKey);
    return () => document.removeEventListener("keydown", handleKey);
  }, [onClose]);

  const topThree = rankings.slice(0, 3);

  const displayScore = (entry: LeaderboardEntry) => {
    if (period === "weekly") return entry.weeklyScore;
    if (period === "monthly") return entry.monthlyScore;
    return entry.score;
  };

  return (
    <div
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/70 p-2 backdrop-blur-xs sm:p-4"
    >
      <div className="flex max-h-[92vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white text-slate-900 shadow-2xl">
        {/* Header */}
        <header className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 bg-gradient-to-r from-indigo-600 via-purple-600 to-fuchsia-600 px-5 py-4 text-white">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-white/20 text-xl shadow-xs">
              🏆
            </div>
            <div>
              <h2 className="text-base font-bold tracking-tight">
                Team Productivity Leaderboard
              </h2>
              <p className="text-xs text-white/85">
                Server-verified task completions, deadline bonuses &amp; badges
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="rounded-lg bg-white/15 px-3 py-1.5 text-xs font-semibold text-white hover:bg-white/25"
          >
            ✕ Close
          </button>
        </header>

        {/* Controls Bar */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 bg-slate-50 px-5 py-3">
          <div className="flex flex-wrap items-center gap-2">
            <label className="text-xs font-semibold text-slate-600">
              Workspace:
            </label>
            <select
              value={selectedWsId}
              onChange={(e) => setSelectedWsId(e.target.value)}
              className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-800 focus:border-indigo-500 focus:outline-none"
            >
              {workspaces.map((ws) => (
                <option key={ws.id} value={ws.id}>
                  {ws.name} ({ws.role})
                </option>
              ))}
            </select>
          </div>

          <div className="flex items-center rounded-lg border border-slate-200 bg-white p-0.5">
            {(
              [
                { id: "all", label: "All Time" },
                { id: "weekly", label: "This Week" },
                { id: "monthly", label: "This Month" },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setPeriod(tab.id)}
                className={`rounded-md px-3 py-1.5 text-xs font-semibold transition ${
                  period === tab.id
                    ? "bg-indigo-600 text-white shadow-xs"
                    : "text-slate-600 hover:bg-slate-100"
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>
        </div>

        {/* Scrollable Body */}
        <div className="kanban-scroll flex-1 space-y-5 overflow-y-auto p-5">
          {errorMsg && (
            <div className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-2.5 text-xs text-rose-700">
              {errorMsg}
            </div>
          )}

          {loading ? (
            <div className="flex flex-col items-center justify-center py-12 text-sm text-slate-500">
              <span className="mb-2 h-6 w-6 animate-spin rounded-full border-2 border-indigo-200 border-t-indigo-600" />
              Calculating workspace rankings...
            </div>
          ) : rankings.length === 0 ? (
            <div className="rounded-xl border border-dashed border-slate-300 py-10 text-center text-sm text-slate-500">
              No workspace members found.
            </div>
          ) : (
            <>
              {/* Top 3 Podium Cards */}
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                {topThree.map((member) => {
                  const medal =
                    member.rank === 1 ? "🥇" : member.rank === 2 ? "🥈" : "🥉";
                  const ringStyle =
                    member.rank === 1
                      ? "border-amber-300 bg-gradient-to-br from-amber-50 to-yellow-50/40"
                      : member.rank === 2
                        ? "border-slate-300 bg-slate-50/70"
                        : "border-orange-200 bg-orange-50/40";
                  return (
                    <div
                      key={member.userId}
                      className={`rounded-xl border p-4 shadow-xs transition hover:shadow-sm ${ringStyle}`}
                    >
                      <div className="flex items-center justify-between">
                        <span className="text-lg">{medal}</span>
                        <span className="rounded-full bg-white px-2 py-0.5 text-[11px] font-bold text-slate-700 shadow-2xs">
                          Rank #{member.rank}
                        </span>
                      </div>

                      <div className="mt-3 flex items-center gap-2.5">
                        <div
                          style={{
                            backgroundColor: getAvatarColor(
                              member.avatarColor,
                              member.email
                            ),
                          }}
                          className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-xs font-bold text-white"
                        >
                          {getInitials(member.name, member.email)}
                        </div>
                        <div className="min-w-0">
                          <p className="truncate text-sm font-bold text-slate-900">
                            {member.name}
                            {member.userId === currentUserId && (
                              <span className="ml-1.5 text-[10px] font-semibold text-indigo-600">
                                (You)
                              </span>
                            )}
                          </p>
                          <p className="truncate text-[11px] text-slate-500">
                            {member.email}
                          </p>
                        </div>
                      </div>

                      <div className="mt-3 flex items-baseline justify-between border-t border-slate-200/70 pt-2.5">
                        <div>
                          <p className="text-[11px] text-slate-500">Score</p>
                          <p className="text-lg font-extrabold text-indigo-700">
                            {displayScore(member)} pts
                          </p>
                        </div>
                        <div className="text-right">
                          <p className="text-[11px] text-slate-500">Completed</p>
                          <p className="text-sm font-bold text-slate-800">
                            {member.totalCompleted} tasks
                          </p>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* Detailed Ranking Table */}
              <div className="overflow-x-auto rounded-xl border border-slate-200">
                <table className="w-full min-w-[640px] border-collapse text-left text-xs">
                  <thead className="bg-slate-50 text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                    <tr>
                      <th className="px-4 py-2.5">Rank</th>
                      <th className="px-4 py-2.5">Member</th>
                      <th className="px-3 py-2.5 text-center">Total</th>
                      <th className="px-3 py-2.5 text-center">This Week</th>
                      <th className="px-3 py-2.5 text-center">This Month</th>
                      <th className="px-3 py-2.5 text-center">Score</th>
                      <th className="px-4 py-2.5">Badges</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 bg-white">
                    {rankings.map((entry) => (
                      <tr
                        key={entry.userId}
                        className={
                          entry.userId === currentUserId
                            ? "bg-indigo-50/40"
                            : "hover:bg-slate-50/70"
                        }
                      >
                        <td className="px-4 py-3 font-bold text-slate-700">
                          #{entry.rank}
                        </td>
                        <td className="px-4 py-3">
                          <div className="flex items-center gap-2.5">
                            <span
                              style={{
                                backgroundColor: getAvatarColor(
                                  entry.avatarColor,
                                  entry.email
                                ),
                              }}
                              className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-[11px] font-bold text-white"
                            >
                              {getInitials(entry.name, entry.email)}
                            </span>
                            <div>
                              <p className="font-semibold text-slate-900">
                                {entry.name}
                                {entry.userId === currentUserId && " (You)"}
                              </p>
                              <p className="text-[11px] text-slate-400">
                                {entry.role}
                              </p>
                            </div>
                          </div>
                        </td>
                        <td className="px-3 py-3 text-center font-semibold text-slate-800">
                          {entry.totalCompleted}
                        </td>
                        <td className="px-3 py-3 text-center text-slate-700">
                          {entry.weeklyCompleted}
                        </td>
                        <td className="px-3 py-3 text-center text-slate-700">
                          {entry.monthlyCompleted}
                        </td>
                        <td className="px-3 py-3 text-center">
                          <span className="rounded-full bg-indigo-100 px-2.5 py-0.5 font-bold text-indigo-700">
                            {displayScore(entry)}
                          </span>
                        </td>
                        <td className="px-4 py-3">
                          {entry.achievements.length === 0 ? (
                            <span className="text-[11px] text-slate-400">
                              No badges yet
                            </span>
                          ) : (
                            <div className="flex flex-wrap gap-1">
                              {entry.achievements.map((badge) => (
                                <span
                                  key={badge.code}
                                  title={`${badge.name}: ${badge.description}`}
                                  className="inline-flex items-center gap-1 rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-[11px] font-medium text-amber-900"
                                >
                                  <span>{badge.icon}</span>
                                  <span>{badge.name}</span>
                                </span>
                              ))}
                            </div>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {/* Scoring Rules & Achievement Badges Guide */}
              <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-4">
                <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-xs font-bold uppercase tracking-wide text-slate-700">
                    Achievement Badges &amp; Scoring Rules
                  </h3>
                  <span className="text-[11px] text-slate-500">
                    +15 pts assigned completion · +10 pts unassigned · +10 pts deadline bonus · Reopening recalculates scores
                  </span>
                </div>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 md:grid-cols-3">
                  {catalog.map((badge) => (
                    <div
                      key={badge.code}
                      className="flex items-start gap-2.5 rounded-lg border border-slate-200 bg-white p-2.5"
                    >
                      <span className="text-lg leading-none">{badge.icon}</span>
                      <div>
                        <p className="text-xs font-semibold text-slate-800">
                          {badge.name}
                        </p>
                        <p className="text-[11px] text-slate-500">
                          {badge.criteria}
                        </p>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
