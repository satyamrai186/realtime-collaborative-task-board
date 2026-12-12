import { useCallback, useEffect, useState } from "react";
import { AuthScreen } from "./components/AuthScreen";
import { Board } from "./components/Board";
import { API_BASE_URL } from "./socket";
import type { AuthUser, WorkspaceSummary } from "./types/board";
import { clearOfflineQueue } from "./utils/offlineSync";

export default function App() {
  const [token, setToken] = useState<string | null>(() =>
    localStorage.getItem("auth_token")
  );
  const [user, setUser] = useState<AuthUser | null>(null);
  const [workspaces, setWorkspaces] = useState<WorkspaceSummary[]>([]);
  const [activeBoardId, setActiveBoardId] = useState<string | null>(null);
  const [authNotice, setAuthNotice] = useState<string | null>(null);
  const [loadingSession, setLoadingSession] = useState(Boolean(token));
  const [pendingMeetingCode, setPendingMeetingCode] = useState<string | null>(() => {
    const params = new URLSearchParams(window.location.search);
    return params.get("meeting");
  });

  const consumeMeetingInvite = useCallback(() => {
    setPendingMeetingCode(null);
    if (window.location.search.includes("meeting=")) {
      const nextUrl = new URL(window.location.href);
      nextUrl.searchParams.delete("meeting");
      window.history.replaceState({}, "", nextUrl.toString());
    }
  }, []);

  const fetchSession = useCallback(async (jwtToken: string) => {
    setLoadingSession(true);
    try {
      const resp = await fetch(`${API_BASE_URL}/api/auth/me`, {
        headers: { Authorization: `Bearer ${jwtToken}` },
      });
      if (!resp.ok) {
        localStorage.removeItem("auth_token");
        setToken(null);
        setUser(null);
        setWorkspaces([]);
        setActiveBoardId(null);
        return;
      }

      const data = await resp.json();
      setUser(data.user);
      const wsList: WorkspaceSummary[] = data.workspaces ?? [];
      setWorkspaces(wsList);

      const firstBoardId =
        wsList.find((w) => w.boards.length > 0)?.boards[0]?.id ?? null;
      setActiveBoardId(firstBoardId);
    } catch {
      setAuthNotice("Unable to connect to Express backend.");
    } finally {
      setLoadingSession(false);
    }
  }, []);

  useEffect(() => {
    if (token) {
      void fetchSession(token);
    }
  }, [token, fetchSession]);

  const handleCreateStarterWorkspace = async () => {
    if (!token) return;
    const resp = await fetch(`${API_BASE_URL}/api/workspaces`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ name: "My Team Workspace", template: "starter" }),
    });
    if (resp.ok) {
      await fetchSession(token);
    }
  };

  const handleSignOut = useCallback((notice?: string) => {
    localStorage.removeItem("auth_token");
    clearOfflineQueue();
    setToken(null);
    setUser(null);
    setWorkspaces([]);
    setActiveBoardId(null);
    setAuthNotice(notice ?? null);
  }, []);

  if (!token) {
    return (
      <AuthScreen
        onAuthenticated={(newToken) => {
          setAuthNotice(null);
          setToken(newToken);
        }}
        initialNotice={authNotice}
      />
    );
  }

  if (loadingSession) {
    return (
      <div className="pastel-mesh-canvas flex min-h-screen items-center justify-center text-sm font-medium text-slate-600">
        Restoring workspace session...
      </div>
    );
  }

  if (activeBoardId === null || !user) {
    return (
      <div className="pastel-mesh-canvas flex min-h-screen flex-col items-center justify-center gap-4 p-6 text-slate-900">
        <div className="w-full max-w-md rounded-3xl border border-white/75 bg-white/80 p-8 text-center shadow-[0_24px_70px_-15px_rgba(99,102,241,0.18)] backdrop-blur-2xl">
          <h1 className="text-lg font-bold text-slate-900">
            No Workspace Boards Found
          </h1>
          <p className="mt-1.5 text-sm text-slate-500">
            {user
              ? `Signed in as ${user.email}. Create a starter workspace or ask an Owner to invite you.`
              : "Session expired."}
          </p>
          <div className="mt-6 flex justify-center gap-2.5">
            {user && (
              <button
                type="button"
                onClick={() => void handleCreateStarterWorkspace()}
                className="rounded-xl bg-gradient-to-r from-violet-600 to-fuchsia-600 px-4 py-2 text-xs font-semibold text-white shadow-sm transition hover:brightness-105"
              >
                Create starter workspace
              </button>
            )}
            <button
              type="button"
              onClick={() => handleSignOut()}
              className="rounded-xl border border-slate-200 bg-white px-4 py-2 text-xs font-semibold text-slate-700 transition hover:bg-slate-50"
            >
              Sign out
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <Board
      boardId={activeBoardId}
      userId={user.id}
      userEmail={user.email}
      userName={user.name}
      workspaces={workspaces}
      initialMeetingInviteCode={pendingMeetingCode}
      onConsumeMeetingInvite={consumeMeetingInvite}
      onSelectBoard={(id) => setActiveBoardId(id)}
      onAccessRevoked={(reason) => handleSignOut(reason)}
      onSignOut={() => handleSignOut()}
    />
  );
}
