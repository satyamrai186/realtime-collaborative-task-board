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
    const handleOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setPickerOpen(false);
        setInspectedEmoji(null);
      }
    };
    document.addEventListener("mousedown", handleOutside);
    return () => document.removeEventListener("mousedown", handleOutside);
  }, [pickerOpen, inspectedEmoji]);

  const handleToggle = async (emoji: ReactionEmoji) => {
    if (busyEmoji) return;
    setErrorMsg(null);
    setBusyEmoji(emoji);
    setPickerOpen(false);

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

  return (
    <div
      ref={containerRef}
      onClick={(e) => e.stopPropagation()}
      onMouseDown={(e) => e.stopPropagation()}
      className="relative flex flex-wrap items-center gap-1"
    >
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
              className={`inline-flex items-center gap-1 rounded-full border px-1.5 py-0.5 text-[11px] font-medium transition ${
                active
                  ? variant === "dark"
                    ? "border-indigo-400 bg-indigo-500/30 text-indigo-100"
                    : "border-indigo-300 bg-indigo-50 text-indigo-700"
                  : variant === "dark"
                    ? "border-slate-700 bg-slate-800 text-slate-300 hover:border-slate-600"
                    : "border-slate-200 bg-slate-50 text-slate-600 hover:border-slate-300 hover:bg-slate-100"
              }`}
            >
              <span>{group.emoji}</span>
              <span className="text-[10px] font-semibold">{group.count}</span>
            </button>

            {inspectedEmoji === group.emoji && (
              <div className="pointer-events-none absolute bottom-full left-0 z-40 mb-1.5 w-max max-w-[14rem] rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-[10px] text-slate-100 shadow-lg">
                <p className="font-semibold text-indigo-300">
                  {group.emoji} {EMOJI_LABELS[group.emoji]} ({group.count})
                </p>
                <p className="mt-0.5 leading-snug text-slate-300">{namesList}</p>
              </div>
            )}
          </div>
        );
      })}

      <div className="relative">
        <button
          type="button"
          onClick={() => setPickerOpen((prev) => !prev)}
          title="Add reaction"
          aria-label="Add task reaction"
          className={`inline-flex h-5 items-center gap-0.5 rounded-full border px-1.5 text-[11px] transition ${
            variant === "dark"
              ? "border-slate-700 bg-slate-800 text-slate-400 hover:border-slate-500 hover:text-white"
              : "border-slate-200 bg-white text-slate-400 hover:border-slate-300 hover:bg-slate-100 hover:text-slate-700"
          }`}
        >
          <span>☺</span>
          <span className="text-[10px]">+</span>
        </button>

        {pickerOpen && (
          <div className="absolute bottom-full left-0 z-50 mb-1.5 flex items-center gap-1 rounded-xl border border-slate-200 bg-white p-1.5 shadow-xl">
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
                  className={`flex h-7 w-7 items-center justify-center rounded-lg text-sm transition hover:scale-110 ${
                    active ? "bg-indigo-100 ring-1 ring-indigo-400" : "hover:bg-slate-100"
                  }`}
                >
                  {emoji}
                </button>
              );
            })}
          </div>
        )}
      </div>

      {errorMsg && (
        <span className="text-[10px] font-medium text-rose-500">{errorMsg}</span>
      )}
    </div>
  );
}
