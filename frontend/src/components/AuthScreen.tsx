import { useState, type FormEvent } from "react";
import { API_BASE_URL } from "../socket";

interface AuthScreenProps {
  onAuthenticated: (token: string) => void;
  initialNotice?: string | null;
}

const DEMO_ACCOUNTS = [
  { label: "Owner", email: "owner@taskboard.test", password: "OwnerPass123!" },
  { label: "Admin", email: "admin@taskboard.test", password: "AdminPass123!" },
  { label: "Member", email: "member@taskboard.test", password: "MemberPass123!" },
  { label: "Viewer", email: "viewer@taskboard.test", password: "ViewerPass123!" },
];

export function AuthScreen({ onAuthenticated, initialNotice }: AuthScreenProps) {
  const [mode, setMode] = useState<"login" | "signup">("login");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(initialNotice ?? null);
  const [loading, setLoading] = useState(false);

  const submitAuth = async (
    targetEmail: string,
    targetPassword: string,
    endpoint: "login" | "signup"
  ) => {
    setLoading(true);
    setError(null);
    try {
      const resp = await fetch(`${API_BASE_URL}/api/auth/${endpoint}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: targetEmail, password: targetPassword }),
      });
      const data = await resp.json();
      if (!resp.ok) {
        setError(data.error ?? "Authentication failed.");
        return;
      }
      localStorage.setItem("auth_token", data.token);
      onAuthenticated(data.token);
    } catch {
      setError(`Could not reach backend at ${API_BASE_URL}`);
    } finally {
      setLoading(false);
    }
  };

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    void submitAuth(email, password, mode);
  };

  return (
    <div className="pastel-mesh-canvas flex min-h-screen items-center justify-center px-4 py-12 text-slate-900">
      <div className="w-full max-w-[440px] rounded-3xl border border-white/75 bg-white/80 p-8 shadow-[0_24px_70px_-15px_rgba(99,102,241,0.22)] backdrop-blur-2xl sm:p-10">
        <div className="mb-7">
          <div className="mb-4 inline-flex items-center gap-2 rounded-full border border-violet-200/80 bg-white/85 px-3 py-1 text-[11px] font-semibold text-violet-700 shadow-xs">
            <span className="h-2 w-2 rounded-full bg-gradient-to-r from-violet-500 to-pink-500" />
            Collaborative Task Board
          </div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">
            {mode === "login"
              ? "Sign in to your workspace"
              : "Create your account"}
          </h1>
          <p className="mt-1.5 text-sm text-slate-500">
            {mode === "login"
              ? "Enter your credentials to access real-time boards, calendar, and focus tools."
              : "Start a new collaborative workspace with real-time WebSocket sync."}
          </p>
        </div>

        {error && (
          <div
            role="alert"
            className="mb-5 rounded-xl border border-rose-200/80 bg-rose-50/90 px-3.5 py-2.5 text-xs font-medium text-rose-700"
          >
            {error}
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label
              htmlFor="auth-email"
              className="mb-1.5 block text-xs font-semibold text-slate-700"
            >
              Email address
            </label>
            <input
              id="auth-email"
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="name@company.com"
              className="h-11 w-full rounded-xl border border-slate-200/90 bg-white/90 px-3.5 text-sm text-slate-900 placeholder:text-slate-400 outline-none transition-all duration-200 focus:border-violet-500 focus:bg-white focus:ring-2 focus:ring-violet-500/20"
            />
          </div>

          <div>
            <label
              htmlFor="auth-password"
              className="mb-1.5 block text-xs font-semibold text-slate-700"
            >
              Password
            </label>
            <input
              id="auth-password"
              type="password"
              required
              minLength={6}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Minimum 6 characters"
              className="h-11 w-full rounded-xl border border-slate-200/90 bg-white/90 px-3.5 text-sm text-slate-900 placeholder:text-slate-400 outline-none transition-all duration-200 focus:border-violet-500 focus:bg-white focus:ring-2 focus:ring-violet-500/20"
            />
          </div>

          <button
            type="submit"
            disabled={loading}
            className="mt-1 h-11 w-full cursor-pointer rounded-xl bg-gradient-to-r from-violet-600 via-purple-600 to-fuchsia-600 text-sm font-semibold text-white shadow-md shadow-violet-500/25 transition-all duration-150 hover:brightness-105 focus:ring-2 focus:ring-violet-500/35 focus:ring-offset-2 focus:outline-none disabled:cursor-not-allowed disabled:opacity-50"
          >
            {loading
              ? "Signing in..."
              : mode === "login"
                ? "Continue"
                : "Create account"}
          </button>
        </form>

        <p className="mt-5 text-center text-xs text-slate-500">
          {mode === "login" ? "Don't have an account? " : "Already have an account? "}
          <button
            type="button"
            onClick={() => {
              setMode(mode === "login" ? "signup" : "login");
              setError(null);
            }}
            className="cursor-pointer font-semibold text-violet-700 underline underline-offset-4 transition-colors hover:text-violet-900"
          >
            {mode === "login" ? "Sign up" : "Sign in"}
          </button>
        </p>

        <div className="mt-7 border-t border-slate-200/70 pt-6">
          <div className="mb-3 flex items-center justify-between">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
              Quick Demo Access
            </span>
            <span className="text-[11px] text-slate-400">Select a role</span>
          </div>

          <div className="grid grid-cols-2 gap-3">
            {DEMO_ACCOUNTS.map((acct) => (
              <button
                key={acct.label}
                type="button"
                disabled={loading}
                onClick={() => void submitAuth(acct.email, acct.password, "login")}
                className="group flex cursor-pointer items-center justify-between rounded-xl border border-white/80 bg-white/75 p-3 text-left shadow-xs transition-all hover:border-violet-300 hover:bg-white hover:shadow-sm disabled:cursor-not-allowed disabled:opacity-50"
              >
                <div className="min-w-0 pr-2">
                  <span className="block text-sm font-semibold text-slate-900">
                    {acct.label}
                  </span>
                  <span className="mt-0.5 block truncate text-xs text-slate-500">
                    {acct.email}
                  </span>
                </div>
                <svg
                  className="h-3.5 w-3.5 shrink-0 text-slate-400 transition-all duration-150 group-hover:translate-x-1 group-hover:text-violet-600"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth={2}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M5 12h14" />
                  <path d="m12 5 7 7-7 7" />
                </svg>
              </button>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
