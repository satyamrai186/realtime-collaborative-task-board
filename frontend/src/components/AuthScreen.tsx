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
    <div className="flex min-h-screen items-center justify-center bg-[#FAFAFA] [background-image:radial-gradient(#e4e4e7_1px,transparent_1px)] [background-size:20px_20px] px-4 py-12 text-zinc-900">
      <div className="w-full max-w-[440px] rounded-2xl border border-zinc-200/60 bg-white p-8 shadow-[0_2px_8px_rgb(0,0,0,0.04)] sm:p-10">
        <div className="mb-7">
          <div className="mb-4 inline-flex items-center gap-2 rounded-full border border-zinc-200/80 bg-zinc-50 px-2.5 py-1 text-[11px] font-medium text-zinc-600">
            <span className="h-1.5 w-1.5 rounded-full bg-zinc-900" />
            TaskBoard Workspace
          </div>
          <h1 className="text-2xl font-bold tracking-tight text-zinc-900">
            {mode === "login" ? "Sign in to TaskBoard" : "Create your account"}
          </h1>
          <p className="mt-1.5 text-sm text-zinc-500">
            {mode === "login"
              ? "Enter your credentials to access your collaborative boards."
              : "Start a new workspace with real-time WebSocket sync."}
          </p>
        </div>

        {error && (
          <div
            role="alert"
            className="mb-5 rounded-lg border border-red-200/80 bg-red-50 px-3.5 py-2.5 text-xs font-medium text-red-700"
          >
            {error}
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label
              htmlFor="auth-email"
              className="mb-1.5 block text-xs font-medium text-zinc-700"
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
              className="h-11 w-full rounded-lg border border-zinc-200 bg-zinc-50 px-3.5 text-sm text-zinc-900 placeholder:text-zinc-400 outline-none transition-all duration-200 focus:border-black focus:bg-white focus:ring-1 focus:ring-black"
            />
          </div>

          <div>
            <label
              htmlFor="auth-password"
              className="mb-1.5 block text-xs font-medium text-zinc-700"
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
              className="h-11 w-full rounded-lg border border-zinc-200 bg-zinc-50 px-3.5 text-sm text-zinc-900 placeholder:text-zinc-400 outline-none transition-all duration-200 focus:border-black focus:bg-white focus:ring-1 focus:ring-black"
            />
          </div>

          <button
            type="submit"
            disabled={loading}
            className="mt-1 h-11 w-full cursor-pointer rounded-lg bg-zinc-900 text-sm font-medium text-white shadow-[inset_0_1px_0_0_rgba(255,255,255,0.12)] transition-all duration-150 hover:bg-zinc-800 focus:ring-2 focus:ring-zinc-900/25 focus:ring-offset-2 focus:outline-none disabled:cursor-not-allowed disabled:opacity-50"
          >
            {loading
              ? "Signing in..."
              : mode === "login"
                ? "Continue"
                : "Create account"}
          </button>
        </form>

        <p className="mt-5 text-center text-xs text-zinc-500">
          {mode === "login" ? "Don't have an account? " : "Already have an account? "}
          <button
            type="button"
            onClick={() => {
              setMode(mode === "login" ? "signup" : "login");
              setError(null);
            }}
            className="cursor-pointer font-medium text-zinc-900 underline underline-offset-4 transition-colors hover:text-zinc-600"
          >
            {mode === "login" ? "Sign up" : "Sign in"}
          </button>
        </p>

        <div className="mt-7 border-t border-zinc-200/80 pt-6">
          <div className="mb-3 flex items-center justify-between">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-zinc-500">
              Quick Demo Access
            </span>
            <span className="text-[11px] text-zinc-400">Select a role</span>
          </div>

          <div className="grid grid-cols-2 gap-3">
            {DEMO_ACCOUNTS.map((acct) => (
              <button
                key={acct.label}
                type="button"
                disabled={loading}
                onClick={() => void submitAuth(acct.email, acct.password, "login")}
                className="group flex cursor-pointer items-center justify-between rounded-lg border border-zinc-200 bg-white p-3 text-left transition-colors hover:border-zinc-400 hover:bg-zinc-50 disabled:cursor-not-allowed disabled:opacity-50"
              >
                <div className="min-w-0 pr-2">
                  <span className="block text-sm font-semibold text-zinc-900">
                    {acct.label}
                  </span>
                  <span className="mt-0.5 block truncate text-xs text-zinc-500">
                    {acct.email}
                  </span>
                </div>
                <svg
                  className="h-3.5 w-3.5 shrink-0 text-zinc-400 transition-all duration-150 group-hover:translate-x-1 group-hover:text-zinc-700"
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
