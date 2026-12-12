import { useEffect, useRef, useState } from "react";
import { API_BASE_URL, socket } from "../socket";
import type { AppNotification } from "../types/board";

interface NotificationBellProps {
  onOpenCard?: (cardId: string) => void;
}

export function NotificationBell({ onOpenCard }: NotificationBellProps = {}) {
  const [notifications, setNotifications] = useState<AppNotification[]>([]);
  const [open, setOpen] = useState(false);
  const [reactionAlertsEnabled, setReactionAlertsEnabled] = useState(true);
  const containerRef = useRef<HTMLDivElement>(null);

  const unreadCount = notifications.filter((n) => !n.isRead).length;

  useEffect(() => {
    const token = localStorage.getItem("auth_token") ?? "";
    if (!token) return;

    fetch(`${API_BASE_URL}/api/notifications`, {
      headers: { Authorization: `Bearer ${token}` },
    })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (data?.notifications) setNotifications(data.notifications);
      })
      .catch(() => {});

    fetch(`${API_BASE_URL}/api/auth/notification-preferences`, {
      headers: { Authorization: `Bearer ${token}` },
    })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (typeof data?.preferences?.reactions === "boolean") {
          setReactionAlertsEnabled(data.preferences.reactions);
        }
      })
      .catch(() => {});
  }, []);

  const toggleReactionPreference = async () => {
    const token = localStorage.getItem("auth_token") ?? "";
    const nextVal = !reactionAlertsEnabled;
    setReactionAlertsEnabled(nextVal);
    await fetch(`${API_BASE_URL}/api/auth/notification-preferences`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ reactions: nextVal }),
    }).catch(() => {});
  };

  useEffect(() => {
    const handleNewNotification = (notif: AppNotification) => {
      setNotifications((prev) => {
        if (prev.some((existing) => existing.id === notif.id)) {
          return prev;
        }
        return [notif, ...prev].slice(0, 30);
      });
    };
    socket.on("new_notification", handleNewNotification);
    return () => {
      socket.off("new_notification", handleNewNotification);
    };
  }, []);

  useEffect(() => {
    if (!open) return;
    const handleClickOutside = (e: MouseEvent) => {
      if (
        containerRef.current &&
        !containerRef.current.contains(e.target as Node)
      ) {
        setOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", handleClickOutside);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [open]);

  const markAsRead = async (id: string) => {
    const token = localStorage.getItem("auth_token") ?? "";
    setNotifications((prev) =>
      prev.map((n) => (n.id === id ? { ...n, isRead: true } : n))
    );
    await fetch(`${API_BASE_URL}/api/notifications/${id}/read`, {
      method: "PATCH",
      headers: { Authorization: `Bearer ${token}` },
    }).catch(() => {});
  };

  const dismissNotification = async (id: string) => {
    const token = localStorage.getItem("auth_token") ?? "";
    setNotifications((prev) => prev.filter((n) => n.id !== id));
    await fetch(`${API_BASE_URL}/api/notifications/${id}/dismiss`, {
      method: "PATCH",
      headers: { Authorization: `Bearer ${token}` },
    }).catch(() => {});
  };

  const markAllRead = async () => {
    const token = localStorage.getItem("auth_token") ?? "";
    setNotifications((prev) => prev.map((n) => ({ ...n, isRead: true })));
    await fetch(`${API_BASE_URL}/api/notifications/read-all`, {
      method: "PATCH",
      headers: { Authorization: `Bearer ${token}` },
    }).catch(() => {});
  };

  return (
    <div ref={containerRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        className={`relative flex items-center gap-1.5 rounded-xl border px-2.5 py-2 text-xs font-semibold text-slate-700 transition ${
          open
            ? "border-violet-300 bg-white shadow-sm"
            : "border-white/80 bg-white/75 hover:bg-white"
        }`}
        aria-label="Notifications"
        aria-expanded={open}
      >
        <svg
          className="h-4 w-4 text-slate-700"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth={2}
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9" />
          <path d="M13.73 21a2 2 0 0 1-3.46 0" />
        </svg>
        {unreadCount > 0 && (
          <span className="rounded-full bg-rose-500 px-1.5 py-0.5 text-[10px] font-bold leading-none text-white">
            {unreadCount}
          </span>
        )}
      </button>

      {open && (
        <div className="absolute right-0 z-50 mt-2 w-80 rounded-xl border border-slate-200 bg-white p-3.5 text-slate-800 shadow-xl">
          <div className="mb-2.5 flex items-center justify-between border-b border-slate-100 pb-2">
            <h3 className="text-xs font-semibold text-slate-800">
              Notifications
            </h3>
            <div className="flex items-center gap-2.5">
              {unreadCount > 0 && (
                <button
                  type="button"
                  onClick={() => void markAllRead()}
                  className="text-[11px] font-medium text-indigo-600 hover:underline"
                >
                  Mark all read
                </button>
              )}
              <button
                type="button"
                onClick={() => setOpen(false)}
                className="rounded px-1.5 py-0.5 text-xs text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                aria-label="Close notifications"
              >
                ✕
              </button>
            </div>
          </div>

          {notifications.length === 0 ? (
            <div className="py-6 text-center">
              <p className="text-xs font-medium text-slate-600">All caught up!</p>
              <p className="mt-1 text-[11px] text-slate-400">
                Mentions (@username), assignments, and &lt;24h due reminders appear here.
              </p>
            </div>
          ) : (
            <ul className="kanban-scroll max-h-72 space-y-1.5 overflow-y-auto pr-0.5">
              {notifications.map((n) => (
                <li
                  key={n.id}
                  onClick={() => {
                    void markAsRead(n.id);
                    if (n.cardId && onOpenCard) {
                      onOpenCard(n.cardId);
                      setOpen(false);
                    }
                  }}
                  className={`cursor-pointer rounded-lg p-2.5 text-xs transition-colors ${
                    n.isRead
                      ? "bg-slate-50 text-slate-400 hover:bg-slate-100"
                      : "border border-indigo-200 bg-indigo-50/70 text-slate-800 hover:bg-indigo-50"
                  }`}
                >
                  <div className="mb-1 flex items-center justify-between gap-2 text-[10px] font-semibold uppercase tracking-wide text-indigo-600">
                    <div className="flex items-center gap-1.5">
                      <span>{n.type.replace("_", " ")}</span>
                      {!n.isRead && (
                        <span className="h-1.5 w-1.5 rounded-full bg-indigo-600" />
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        void dismissNotification(n.id);
                      }}
                      title="Dismiss notification"
                      className="rounded px-1.5 py-0.5 text-[10px] font-medium normal-case text-slate-400 hover:bg-slate-200/70 hover:text-slate-700"
                    >
                      Dismiss
                    </button>
                  </div>
                  <p className="leading-snug">{n.message}</p>
                  <div className="mt-1.5 flex items-center justify-between text-[10px] text-slate-400">
                    <span>{new Date(n.createdAt).toLocaleString()}</span>
                    {n.cardId && onOpenCard && (
                      <span className="font-medium text-indigo-500">
                        Open task →
                      </span>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          )}

          <div className="mt-2.5 flex items-center justify-between border-t border-slate-100 pt-2 text-[11px] text-slate-600">
            <span>Notify on task reactions</span>
            <button
              type="button"
              onClick={() => void toggleReactionPreference()}
              className={`rounded-full px-2.5 py-0.5 font-semibold transition ${
                reactionAlertsEnabled
                  ? "bg-emerald-100 text-emerald-700"
                  : "bg-slate-200 text-slate-600"
              }`}
            >
              {reactionAlertsEnabled ? "On" : "Off"}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
