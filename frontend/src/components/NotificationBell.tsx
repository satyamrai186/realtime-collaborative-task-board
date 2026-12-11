import { useEffect, useRef, useState } from "react";
import { API_BASE_URL, socket } from "../socket";
import type { AppNotification } from "../types/board";

export function NotificationBell() {
  const [notifications, setNotifications] = useState<AppNotification[]>([]);
  const [open, setOpen] = useState(false);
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
  }, []);

  useEffect(() => {
    const handleNewNotification = (notif: AppNotification) => {
      setNotifications((prev) => [notif, ...prev].slice(0, 20));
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

  const markAsRead = async (id: number) => {
    const token = localStorage.getItem("auth_token") ?? "";
    setNotifications((prev) =>
      prev.map((n) => (n.id === id ? { ...n, isRead: true } : n))
    );
    await fetch(`${API_BASE_URL}/api/notifications/${id}/read`, {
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
        className={`relative flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium transition ${
          open
            ? "bg-zinc-100 text-zinc-900"
            : "text-zinc-600 hover:bg-zinc-100 hover:text-zinc-900"
        }`}
        aria-label="Notifications"
        aria-expanded={open}
      >
        <svg
          className="h-3.5 w-3.5 text-zinc-500"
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
        <span>Alerts</span>
        {unreadCount > 0 && (
          <span className="rounded-full bg-zinc-900 px-1.5 py-0.5 text-[10px] font-semibold leading-none text-white">
            {unreadCount}
          </span>
        )}
      </button>

      {open && (
        <div className="absolute right-0 z-50 mt-2 w-80 rounded-lg border border-zinc-200 bg-white p-3.5 text-zinc-900 shadow-lg">
          <div className="mb-2.5 flex items-center justify-between border-b border-zinc-100 pb-2">
            <h3 className="text-xs font-semibold text-zinc-900">
              Notifications
            </h3>
            <div className="flex items-center gap-2.5">
              {unreadCount > 0 && (
                <button
                  type="button"
                  onClick={() => void markAllRead()}
                  className="text-[11px] font-medium text-zinc-600 hover:text-zinc-900 hover:underline"
                >
                  Mark all read
                </button>
              )}
              <button
                type="button"
                onClick={() => setOpen(false)}
                className="rounded px-1.5 py-0.5 text-xs text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700"
                aria-label="Close notifications"
              >
                ✕
              </button>
            </div>
          </div>

          {notifications.length === 0 ? (
            <div className="py-6 text-center">
              <p className="text-xs font-medium text-zinc-700">All caught up</p>
              <p className="mt-1 text-[11px] text-zinc-400">
                Mentions (@username), assignments, and &lt;24h due reminders appear here.
              </p>
            </div>
          ) : (
            <ul className="kanban-scroll max-h-72 space-y-1.5 overflow-y-auto pr-0.5">
              {notifications.map((n) => (
                <li
                  key={n.id}
                  onClick={() => void markAsRead(n.id)}
                  className={`cursor-pointer rounded-md p-2.5 text-xs transition-colors ${
                    n.isRead
                      ? "bg-white text-zinc-400 hover:bg-zinc-50"
                      : "border border-zinc-200 bg-zinc-50 text-zinc-900 hover:bg-zinc-100"
                  }`}
                >
                  <div className="mb-1 flex items-center justify-between text-[10px] font-semibold uppercase tracking-wide text-zinc-500">
                    <span>{n.type.replace("_", " ")}</span>
                    {!n.isRead && (
                      <span className="h-1.5 w-1.5 rounded-full bg-zinc-900" />
                    )}
                  </div>
                  <p className="leading-snug">{n.message}</p>
                  <span className="mt-1.5 block text-[10px] text-zinc-400">
                    {new Date(n.createdAt).toLocaleString()}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
