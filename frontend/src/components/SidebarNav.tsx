import type { ReactNode } from "react";
import type { WorkspaceRole } from "../types/board";

export type SidebarNavKey =
  | "dashboard"
  | "projects"
  | "tasks"
  | "messages"
  | "calendar"
  | "integrations"
  | "priority_labels"
  | "support"
  | "settings";

interface SidebarNavProps {
  activeNav: SidebarNavKey;
  boardTitle: string;
  currentUserRole: WorkspaceRole;
  unreadChatCount: number;
  isOpenMobile: boolean;
  onCloseMobile: () => void;
  onSelectNav: (key: SidebarNavKey) => void;
}

const NAV_ITEMS: {
  key: SidebarNavKey;
  label: string;
  icon: ReactNode;
}[] = [
  {
    key: "dashboard",
    label: "Dashboard",
    icon: (
      <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}>
        <rect x="3" y="3" width="7" height="9" rx="1.5" />
        <rect x="14" y="3" width="7" height="5" rx="1.5" />
        <rect x="14" y="12" width="7" height="9" rx="1.5" />
        <rect x="3" y="16" width="7" height="5" rx="1.5" />
      </svg>
    ),
  },
  {
    key: "projects",
    label: "Projects",
    icon: (
      <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}>
        <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" />
      </svg>
    ),
  },
  {
    key: "tasks",
    label: "Tasks",
    icon: (
      <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}>
        <rect x="3" y="5" width="6" height="6" rx="1" />
        <path d="m3 17 2 2 4-4" />
        <path d="M13 6h8M13 12h8M13 18h8" />
      </svg>
    ),
  },
  {
    key: "messages",
    label: "Messages",
    icon: (
      <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}>
        <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
      </svg>
    ),
  },
  {
    key: "calendar",
    label: "Calendar",
    icon: (
      <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}>
        <rect x="3" y="4" width="18" height="18" rx="2" />
        <path d="M16 2v4M8 2v4M3 10h18" />
      </svg>
    ),
  },
  {
    key: "integrations",
    label: "Integrations",
    icon: (
      <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}>
        <path d="M12 2v4M12 18v4M4.93 4.93l2.83 2.83M16.24 16.24l2.83 2.83M2 12h4M18 12h4M4.93 19.07l2.83-2.83M16.24 7.76l2.83-2.83" />
      </svg>
    ),
  },
  {
    key: "priority_labels",
    label: "Priority Labels",
    icon: (
      <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}>
        <path d="M20.59 13.41l-7.17 7.17a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z" />
        <line x1="7" y1="7" x2="7.01" y2="7" />
      </svg>
    ),
  },
  {
    key: "support",
    label: "Support",
    icon: (
      <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}>
        <circle cx="12" cy="12" r="10" />
        <path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3" />
        <line x1="12" y1="17" x2="12.01" y2="17" />
      </svg>
    ),
  },
  {
    key: "settings",
    label: "Settings",
    icon: (
      <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}>
        <circle cx="12" cy="12" r="3" />
        <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
      </svg>
    ),
  },
];

export function SidebarNav({
  activeNav,
  boardTitle,
  currentUserRole,
  unreadChatCount,
  isOpenMobile,
  onCloseMobile,
  onSelectNav,
}: SidebarNavProps) {
  const sidebarBody = (
    <aside className="flex h-full w-60 shrink-0 flex-col justify-between border-r border-white/60 bg-white/45 p-4 text-slate-800 backdrop-blur-xl">
      <div>
        {/* Existing Project Branding (No new brand name or logo) */}
        <div className="mb-5 flex items-center justify-between gap-2 px-1.5">
          <div className="flex min-w-0 items-center gap-2.5">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-violet-600 via-purple-600 to-pink-500 text-white shadow-md shadow-violet-500/25">
              <svg
                className="h-4 w-4"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth={2.2}
              >
                <rect x="3" y="3" width="7" height="11" rx="1.5" />
                <rect x="14" y="3" width="7" height="17" rx="1.5" />
              </svg>
            </div>
            <div className="min-w-0">
              <span className="block truncate text-xs font-bold tracking-tight text-slate-900">
                Collaborative Task Board
              </span>
              <span className="block truncate text-[10px] font-medium text-slate-500">
                {boardTitle} · {currentUserRole}
              </span>
            </div>
          </div>

          <button
            type="button"
            onClick={onCloseMobile}
            className="rounded-lg p-1 text-slate-500 hover:bg-white/70 lg:hidden"
            aria-label="Close navigation"
          >
            ✕
          </button>
        </div>

        {/* Navigation Links */}
        <nav aria-label="Primary sidebar navigation" className="space-y-1">
          {NAV_ITEMS.slice(0, 7).map((item) => {
            const isActive = activeNav === item.key;
            return (
              <button
                key={item.key}
                type="button"
                onClick={() => {
                  onSelectNav(item.key);
                  onCloseMobile();
                }}
                className={`group flex w-full items-center justify-between rounded-xl px-3 py-2.5 text-left text-xs font-medium transition-all duration-150 ${
                  isActive
                    ? "border border-violet-200/80 bg-gradient-to-r from-violet-500/15 via-fuchsia-500/10 to-pink-500/10 font-semibold text-violet-950 shadow-xs"
                    : "border border-transparent text-slate-600 hover:bg-white/65 hover:text-slate-900"
                }`}
              >
                <span className="flex items-center gap-2.5">
                  <span
                    className={`transition-colors ${
                      isActive
                        ? "text-violet-700"
                        : "text-slate-400 group-hover:text-slate-700"
                    }`}
                  >
                    {item.icon}
                  </span>
                  <span>{item.label}</span>
                </span>
                {item.key === "messages" && unreadChatCount > 0 && (
                  <span className="rounded-full bg-gradient-to-r from-rose-500 to-pink-500 px-1.5 py-0.5 text-[10px] font-bold text-white shadow-xs">
                    {unreadChatCount}
                  </span>
                )}
                {isActive && item.key !== "messages" && (
                  <span className="h-1.5 w-1.5 rounded-full bg-violet-600" />
                )}
              </button>
            );
          })}
        </nav>
      </div>

      {/* Bottom Utilities: Support & Settings */}
      <div className="mt-6 space-y-1 border-t border-white/60 pt-3">
        {NAV_ITEMS.slice(7).map((item) => {
          const isActive = activeNav === item.key;
          return (
            <button
              key={item.key}
              type="button"
              onClick={() => {
                onSelectNav(item.key);
                onCloseMobile();
              }}
              className={`group flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-xs font-medium transition-all duration-150 ${
                isActive
                  ? "border border-violet-200/80 bg-white/85 font-semibold text-violet-950 shadow-xs"
                  : "border border-transparent text-slate-600 hover:bg-white/65 hover:text-slate-900"
              }`}
            >
              <span className="text-slate-400 group-hover:text-slate-700">
                {item.icon}
              </span>
              <span>{item.label}</span>
            </button>
          );
        })}
      </div>
    </aside>
  );

  return (
    <>
      {/* Desktop persistent frosted sidebar */}
      <div className="hidden lg:block">{sidebarBody}</div>

      {/* Mobile / Tablet slide-over drawer */}
      {isOpenMobile && (
        <div
          className="fixed inset-0 z-50 flex bg-slate-900/35 backdrop-blur-xs lg:hidden"
          onClick={onCloseMobile}
        >
          <div
            className="h-full shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            {sidebarBody}
          </div>
        </div>
      )}
    </>
  );
}
