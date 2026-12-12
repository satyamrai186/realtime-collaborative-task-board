import { useEffect, useRef, useState } from "react";
import { API_BASE_URL, socket } from "../socket";
import {
  REACTION_EMOJIS,
  type ReactionEmoji,
  type TaskReactionGroup,
} from "../types/board";

interface ReactionBarProps {
  cardId: string;
  currentUserId: string;
  reactions: TaskReactionGroup[];
  variant?: "light" | "dark";
  onReactionsChanged?: (cardId: string, reactions: TaskReactionGroup[]) => void;
}

const EMOJI_LABELS: Record<ReactionEmoji, string> = {
  "👍": "Like",
  "❤️": "Love",
  "🔥": "Fire",
  "😂": "Funny",
  "👏": "Clap",
  "🚀": "Rocket",
  "🎉": "Celebration",
};

export function ReactionBar({
  cardId,
  currentUserId,
  reactions,
  variant = "light",
  onReactionsChanged,
}: ReactionBarProps) {
  const [pickerOpen, setPickerOpen] = useState(false);
  const [inspectedEmoji, setInspectedEmoji] = useState<string | null>(null);
  const [busyEmoji, setBusyEmoji] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!pickerOpen && !inspectedEmoji) return;
    const handleOutside = (e: MouseEvent | TouchEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setPickerOpen(false);
        setInspectedEmoji(null);
      }
    };
    document.addEventListener("mousedown", handleOutside);
    document.addEventListener("touchstart", handleOutside);
    return () => {
      document.removeEventListener("mousedown", handleOutside);
      document.removeEventListener("touchstart", handleOutside);
    };
  }, [pickerOpen, inspectedEmoji]);

  const handleToggle = async (emoji: ReactionEmoji) => {
    if (busyEmoji) return;
    setErrorMsg(null);
    setBusyEmoji(emoji);
    if (variant === "light") {
      setPickerOpen(false);
    }

    const group = reactions.find((r) => r.emoji === emoji);
    const hasReacted = Boolean(group?.users.some((u) => u.userId === currentUserId));

    try {
      if (socket.connected) {
        const res = await new Promise<{
          ok?: boolean;
          reactions?: TaskReactionGroup[];
          error?: string;
        }>((resolve) => {
          socket.emit("card_reaction_toggle", { cardId, emoji }, resolve);
        });
        if (!res?.ok) {
          setErrorMsg(res?.error ?? "Unable to update reaction.");
        } else if (res.reactions && onReactionsChanged) {
          onReactionsChanged(cardId, res.reactions);
        }
        return;
      }

      const token = localStorage.getItem("auth_token") ?? "";
      const resp = await fetch(`${API_BASE_URL}/api/cards/${cardId}/reactions`, {
        method: hasReacted ? "DELETE" : "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ emoji }),
      });
      const data = await resp.json();
      if (!resp.ok) {
        setErrorMsg(data.error ?? "Failed to update reaction.");
        return;
      }
      if (data.reactions && onReactionsChanged) {
        onReactionsChanged(cardId, data.reactions);
      }
    } catch {
      setErrorMsg("Network error updating reaction.");
    } finally {
      setBusyEmoji(null);
    }
  };

  const stopDragPropagation = (e: { stopPropagation: () => void }) => {
    e.stopPropagation();
  };

  // Inside Card Modal (dark): render all 7 emojis directly for 1-click access + who-reacted breakdown
  if (variant === "dark") {
    return (
      <div
        ref={containerRef}
        onClick={stopDragPropagation}
        onMouseDown={stopDragPropagation}
        onPointerDown={stopDragPropagation}
        onTouchStart={stopDragPropagation}
        className="space-y-2"
      >
        <div className="flex flex-wrap items-center gap-1.5">
          {REACTION_EMOJIS.map((emoji) => {
            const group = reactions.find((r) => r.emoji === emoji);
            const count = group?.count ?? 0;
            const active = Boolean(
              group?.users.some((u) => u.userId === currentUserId)
            );
            const names = group?.users.map((u) => u.name || u.email).join(", ");
            return (
              <button
                key={emoji}
                type="button"
                disabled={busyEmoji !== null}
                onClick={() => void handleToggle(emoji)}
                title={
                  names
                    ? `${EMOJI_LABELS[emoji]}: ${names}`
                    : `React with ${EMOJI_LABELS[emoji]}`
                }
                className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-medium transition ${
                  active
                    ? "border-indigo-400 bg-indigo-500/30 text-white shadow-xs"
                    : "border-slate-700 bg-slate-800 text-slate-300 hover:border-slate-500 hover:bg-slate-700"
                }`}
              >
                <span className="text-sm leading-none">{emoji}</span>
                {count > 0 && (
                  <span className="text-[11px] font-bold text-indigo-200">
                    {count}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        {reactions.length > 0 && (
          <div className="flex flex-wrap gap-2 text-[11px] text-slate-400">
            {reactions.map((group) => (
              <span
                key={group.emoji}
                className="rounded-md bg-slate-800/80 px-2 py-0.5 text-slate-300"
              >
                {group.emoji}{" "}
                {group.users.map((u) => u.name || u.email).join(", ")}
              </span>
            ))}
          </div>
        )}

        {errorMsg && (
          <p className="text-[11px] font-medium text-rose-400">{errorMsg}</p>
        )}
      </div>
    );
  }

  // On Kanban Task Cards (light): compact badges + inline non-clipping 7-emoji bar
  return (
    <div
      ref={containerRef}
      onClick={stopDragPropagation}
      onMouseDown={stopDragPropagation}
      onPointerDown={stopDragPropagation}
      onTouchStart={stopDragPropagation}
      className="space-y-1.5"
    >
      <div className="flex flex-wrap items-center gap-1">
        {reactions.map((group) => {
          const active = group.users.some((u) => u.userId === currentUserId);
          const namesList = group.users.map((u) => u.name || u.email).join(", ");
          return (
            <div key={group.emoji} className="relative">
              <button
                type="button"
                disabled={busyEmoji !== null}
                onClick={() => void handleToggle(group.emoji)}
                onMouseEnter={() => setInspectedEmoji(group.emoji)}
                onMouseLeave={() =>
                  setInspectedEmoji((prev) => (prev === group.emoji ? null : prev))
                }
                title={`${EMOJI_LABELS[group.emoji]}: ${namesList}`}
                className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium transition ${
                  active
                    ? "border-indigo-300 bg-indigo-50 text-indigo-700"
                    : "border-slate-200 bg-slate-50 text-slate-600 hover:border-slate-300 hover:bg-slate-100"
                }`}
              >
                <span>{group.emoji}</span>
                <span className="text-[10px] font-bold">{group.count}</span>
              </button>

              {inspectedEmoji === group.emoji && (
                <div className="pointer-events-none absolute top-full left-0 z-40 mt-1 w-max max-w-[13rem] rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-[10px] text-slate-100 shadow-lg">
                  <p className="font-semibold text-indigo-300">
                    {group.emoji} {EMOJI_LABELS[group.emoji]} ({group.count})
                  </p>
                  <p className="mt-0.5 leading-snug text-slate-300">{namesList}</p>
                </div>
              )}
            </div>
          );
        })}

        <button
          type="button"
          onClick={() => setPickerOpen((prev) => !prev)}
          title="React to task"
          aria-label="Add task reaction"
          aria-expanded={pickerOpen}
          className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium transition ${
            pickerOpen
              ? "border-indigo-300 bg-indigo-50 text-indigo-700"
              : "border-slate-200 bg-slate-50/80 text-slate-500 hover:border-indigo-300 hover:bg-indigo-50 hover:text-indigo-700"
          }`}
        >
          <span>👍</span>
          <span>+ React</span>
        </button>
      </div>

      {pickerOpen && (
        <div className="flex flex-wrap items-center justify-between gap-1 rounded-lg border border-slate-200 bg-slate-50 p-1">
          {REACTION_EMOJIS.map((emoji) => {
            const group = reactions.find((r) => r.emoji === emoji);
            const active = Boolean(
              group?.users.some((u) => u.userId === currentUserId)
            );
            return (
              <button
                key={emoji}
                type="button"
                onClick={() => void handleToggle(emoji)}
                title={EMOJI_LABELS[emoji]}
                className={`flex h-7 w-7 items-center justify-center rounded-md text-sm transition hover:scale-110 ${
                  active
                    ? "bg-indigo-100 ring-1 ring-indigo-400"
                    : "hover:bg-white"
                }`}
              >
                {emoji}
              </button>
            );
          })}
        </div>
      )}

      {errorMsg && (
        <p className="text-[10px] font-medium text-rose-500">{errorMsg}</p>
      )}
    </div>
  );
}
