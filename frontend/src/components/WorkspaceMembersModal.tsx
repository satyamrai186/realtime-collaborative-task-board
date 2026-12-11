import { useEffect, useState, type FormEvent } from "react";
import { API_BASE_URL } from "../socket";
import type { WorkspaceMemberInfo, WorkspaceRole } from "../types/board";

interface WorkspaceMembersModalProps {
  workspaceId: string;
  currentUserRole: WorkspaceRole;
  members: WorkspaceMemberInfo[];
  onClose: () => void;
  onMembersChanged: (toastMessage?: string) => void;
}

const DEMO_INVITES: { email: string; role: WorkspaceRole; label: string }[] = [
  { email: "member@taskboard.test", role: "Member", label: "+ Demo Member" },
  { email: "viewer@taskboard.test", role: "Viewer", label: "+ Demo Viewer" },
];

export function WorkspaceMembersModal({
  workspaceId,
  currentUserRole,
  members,
  onClose,
  onMembersChanged,
}: WorkspaceMembersModalProps) {
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<WorkspaceRole>("Member");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const canManage = currentUserRole === "Owner" || currentUserRole === "Admin";

  useEffect(() => {
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", handleKey);
    return () => document.removeEventListener("keydown", handleKey);
  }, [onClose]);

  const inviteMember = async (targetEmail: string, targetRole: WorkspaceRole) => {
    setBusy(true);
    setError(null);
    const token = localStorage.getItem("auth_token") ?? "";

    try {
      const resp = await fetch(
        `${API_BASE_URL}/api/workspaces/${workspaceId}/members`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ email: targetEmail.trim(), role: targetRole }),
        }
      );
      const data = await resp.json();
      if (!resp.ok) {
        setError(data.error ?? "Failed to update member.");
        return;
      }
      setEmail("");
      onMembersChanged(`${data.email} set to ${data.role}.`);
    } catch {
      setError("Network error updating member.");
    } finally {
      setBusy(false);
    }
  };

  const handleAddOrUpdate = (e: FormEvent) => {
    e.preventDefault();
    if (!email.trim() || busy) return;
    void inviteMember(email, role);
  };

  const handleRemove = async (targetUserId: string, targetEmail: string) => {
    setBusy(true);
    setError(null);
    const token = localStorage.getItem("auth_token") ?? "";

    try {
      const resp = await fetch(
        `${API_BASE_URL}/api/workspaces/${workspaceId}/members/${targetUserId}`,
        {
          method: "DELETE",
          headers: { Authorization: `Bearer ${token}` },
        }
      );
      const data = await resp.json();
      if (!resp.ok) {
        setError(data.error ?? "Failed to remove member.");
        return;
      }
      onMembersChanged(`Revoked access for ${targetEmail} (live sessions disconnected).`);
    } catch {
      setError("Network error removing member.");
    } finally {
      setBusy(false);
    }
  };

  const existingEmails = new Set(members.map((m) => m.email.toLowerCase()));

  return (
    <div
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4 backdrop-blur-xs"
    >
      <div className="w-full max-w-lg rounded-2xl border border-slate-700 bg-slate-900 p-6 text-slate-100 shadow-2xl">
        <div className="mb-4 flex items-center justify-between">
          <div>
            <h2 className="text-base font-bold">Workspace Members</h2>
            <p className="text-xs text-slate-400">
              Removing a member disconnects their live WebSocket immediately.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg px-2.5 py-1 text-xs font-semibold text-slate-300 hover:bg-white/10"
          >
            ✕
          </button>
        </div>

        <ul className="kanban-scroll mb-5 max-h-60 space-y-2 overflow-y-auto">
          {members.map((m) => {
            const canRemoveThis =
              canManage &&
              (m.role !== "Owner" || currentUserRole === "Owner");

            return (
              <li
                key={m.userId}
                className="flex items-center justify-between gap-2 rounded-lg border border-slate-800 bg-slate-800/60 px-3 py-2 text-xs"
              >
                <div>
                  <span className="font-medium text-white">{m.email}</span>
                  <span className="ml-2 rounded bg-slate-700 px-1.5 py-0.5 text-[10px] text-slate-200">
                    {m.role}
                  </span>
                </div>
                {canRemoveThis && m.role !== "Owner" && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleRemove(m.userId, m.email)}
                    className="rounded bg-rose-600/80 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-rose-600 disabled:opacity-50"
                  >
                    Revoke Access
                  </button>
                )}
              </li>
            );
          })}
        </ul>

        {canManage && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[11px] text-slate-400">Quick invite:</span>
              {DEMO_INVITES.map((demo) => (
                <button
                  key={demo.email}
                  type="button"
                  disabled={busy || existingEmails.has(demo.email)}
                  onClick={() => void inviteMember(demo.email, demo.role)}
                  className="rounded-md border border-slate-700 bg-slate-800 px-2.5 py-1 text-[11px] font-medium text-sky-300 hover:border-sky-500 disabled:opacity-40"
                >
                  {existingEmails.has(demo.email)
                    ? `${demo.email} (added)`
                    : demo.label}
                </button>
              ))}
            </div>

            <form onSubmit={handleAddOrUpdate} className="space-y-2.5">
              <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-400">
                Add / Update Member Role
              </h3>
              <div className="flex flex-wrap gap-2">
                <input
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="user@taskboard.test"
                  className="min-w-48 flex-1 rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-xs text-white focus:border-sky-500 focus:outline-none"
                />
                <select
                  value={role}
                  onChange={(e) => setRole(e.target.value as WorkspaceRole)}
                  className="rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-xs text-white"
                >
                  <option value="Admin">Admin</option>
                  <option value="Member">Member</option>
                  <option value="Viewer">Viewer</option>
                </select>
                <button
                  type="submit"
                  disabled={busy}
                  className="rounded-lg bg-sky-600 px-4 py-2 text-xs font-semibold text-white hover:bg-sky-700 disabled:opacity-50"
                >
                  Save
                </button>
              </div>
            </form>
          </div>
        )}

        {error && <p className="mt-3 text-xs text-rose-400">{error}</p>}
      </div>
    </div>
  );
}
