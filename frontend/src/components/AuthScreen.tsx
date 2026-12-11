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
    <div className="flex min-h-screen flex-col items-center justify-center bg-zinc-50 px-4 py-12 text-zinc-900">
      <div className="w-full max-w-[400px] rounded-xl border border-zinc-200 bg-white p-8 shadow-sm">
        <div className="mb-6">
          <div className="mb-4 inline-flex items-center gap-2 rounded-full border border-zinc-200 bg-zinc-50 px-2.5 py-1 text-[11px] font-medium text-zinc-600">
            <span className="h-1.5 w-1.5 rounded-full bg-zinc-900" />
            Collaborative Workspace
          </div>
          <h1 className="text-xl font-semibold tracking-tight text-zinc-900">
            {mode === "login" ? "Sign in to TaskBoard" : "Create your account"}
          </h1>
          <p className="mt-1 text-sm text-zinc-500">
            {mode === "login"
              ? "Enter your credentials to access your boards."
              : "Start a new workspace with real-time sync."}
          </p>
        </div>

        {error && (
          <div
            role="alert"
            className="mb-5 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs font-medium text-red-700"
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
              className="w-full rounded-md border border-zinc-200 bg-white px-3 py-2 text-sm text-zinc-900 placeholder:text-zinc-400 transition focus:border-zinc-950 focus:ring-1 focus:ring-zinc-950 focus:outline-none"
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
              className="w-full rounded-md border border-zinc-200 bg-white px-3 py-2 text-sm text-zinc-900 placeholder:text-zinc-400 transition focus:border-zinc-950 focus:ring-1 focus:ring-zinc-950 focus:outline-none"
            />
          </div>

          <button
            type="submit"
            disabled={loading}
            className="w-full rounded-md bg-zinc-950 py-2 text-sm font-medium text-white transition hover:bg-zinc-800 focus:ring-2 focus:ring-zinc-950 focus:ring-offset-2 focus:outline-none disabled:cursor-not-allowed disabled:opacity-50"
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
            className="font-medium text-zinc-900 underline underline-offset-4 transition hover:text-zinc-600"
          >
            {mode === "login" ? "Sign up" : "Sign in"}
          </button>
        </p>

        <div className="mt-7 border-t border-zinc-200 pt-5">
          <div className="mb-2.5 flex items-center justify-between">
            <span className="text-[11px] font-medium uppercase tracking-wider text-zinc-500">
              Quick Demo Access
            </span>
            <span className="text-[11px] text-zinc-400">One-click sign in</span>
          </div>

          <div className="divide-y divide-zinc-200 overflow-hidden rounded-lg border border-zinc-200 bg-zinc-50/60">
            {DEMO_ACCOUNTS.map((acct) => (
              <button
                key={acct.label}
                type="button"
                disabled={loading}
                onClick={() => void submitAuth(acct.email, acct.password, "login")}
                className="group flex w-full items-center justify-between px-3.5 py-2.5 text-left transition hover:bg-zinc-100 disabled:cursor-not-allowed disabled:opacity-50"
              >
                <div className="flex items-center gap-2.5">
                  <span className="inline-flex min-w-[54px] justify-center rounded border border-zinc-200 bg-white px-1.5 py-0.5 text-[11px] font-medium text-zinc-700">
                    {acct.label}
                  </span>
                  <span className="text-xs text-zinc-600 group-hover:text-zinc-900">
                    {acct.email}
                  </span>
                </div>
                <span className="text-xs text-zinc-400 transition-transform group-hover:translate-x-0.5 group-hover:text-zinc-700">
                  →
                </span>
              </button>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
