import { useEffect, useRef, useState, type ChangeEvent, type FormEvent } from "react";
import { API_BASE_URL } from "../socket";
import { ReactionBar } from "./ReactionBar";
import {
  formatFileSize,
  getAuthorizedFileUrl,
  readFileAsBase64,
} from "../utils/avatar";
import type {
  Card,
  CardComment,
  TaskPriority,
  TaskReactionGroup,
  WorkspaceMemberInfo,
} from "../types/board";
import type { NewOfflineAction } from "../utils/offlineSync";

interface CardModalProps {
  card: Card;
  currentUserId: string;
  members: WorkspaceMemberInfo[];
  isReadOnly: boolean;
  onClose: () => void;
  onSave: (
    card: Card,
    patch: Partial<
      Pick<
        NewOfflineAction,
        | "title"
        | "description"
        | "assigneeId"
        | "labels"
        | "dueDate"
        | "priority"
        | "estimatedTime"
        | "requiredSkills"
        | "dependencies"
        | "isCompleted"
      >
    >
  ) => void;
  onCardSynced: (updated: Card) => void;
  onReactionsChanged: (cardId: string, reactions: TaskReactionGroup[]) => void;
  onDelete: (cardId: string) => Promise<void>;
}

const PRESET_LABELS = [
  "Feature",
  "Backend",
  "Frontend",
  "Urgent",
  "Security",
  "Realtime",
];

function toDatetimeLocalValue(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(
    d.getHours()
  )}:${pad(d.getMinutes())}`;
}

export function CardModal({
  card,
  currentUserId,
  members,
  isReadOnly,
  onClose,
  onSave,
  onCardSynced,
  onReactionsChanged,
  onDelete,
}: CardModalProps) {
  const [title, setTitle] = useState(card.title);
  const [description, setDescription] = useState(card.description ?? "");
  const [assigneeId, setAssigneeId] = useState<string>(
    card.assigneeId !== null ? String(card.assigneeId) : ""
  );
  const [labelsInput, setLabelsInput] = useState(card.labels.join(", "));
  const [dueLocal, setDueLocal] = useState(toDatetimeLocalValue(card.dueDate));
  const [priority, setPriority] = useState<string>(card.priority ?? "");
  const [estimatedTime, setEstimatedTime] = useState<string>(
    card.estimatedTime ?? ""
  );
  const [skillsInput, setSkillsInput] = useState<string>(
    (card.requiredSkills ?? []).join(", ")
  );
  const [depsInput, setDepsInput] = useState<string>(
    (card.dependencies ?? []).join(", ")
  );
  const [isCompleted, setIsCompleted] = useState<boolean>(
    Boolean(card.isCompleted)
  );
  const [uploadingAttachment, setUploadingAttachment] = useState(false);
  const [attachmentError, setAttachmentError] = useState<string | null>(null);
  const attachmentInputRef = useRef<HTMLInputElement>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const [comments, setComments] = useState<CardComment[]>([]);
  const [commentBody, setCommentBody] = useState("");
  const [commentError, setCommentError] = useState<string | null>(null);
  const [postingComment, setPostingComment] = useState(false);

  useEffect(() => {
    setTitle(card.title);
    setDescription(card.description ?? "");
    setAssigneeId(card.assigneeId !== null ? String(card.assigneeId) : "");
    setLabelsInput(card.labels.join(", "));
    setDueLocal(toDatetimeLocalValue(card.dueDate));
    setPriority(card.priority ?? "");
    setEstimatedTime(card.estimatedTime ?? "");
    setSkillsInput((card.requiredSkills ?? []).join(", "));
    setDepsInput((card.dependencies ?? []).join(", "));
    setIsCompleted(Boolean(card.isCompleted));
    setConfirmDelete(false);
  }, [card]);

  useEffect(() => {
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", handleKey);
    return () => document.removeEventListener("keydown", handleKey);
  }, [onClose]);

  useEffect(() => {
    const token = localStorage.getItem("auth_token") ?? "";
    let active = true;

    fetch(`${API_BASE_URL}/api/cards/${card.id}/comments`, {
      headers: { Authorization: `Bearer ${token}` },
    })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (active && data?.comments) setComments(data.comments);
      })
      .catch(() => {});

    return () => {
      active = false;
    };
  }, [card.id]);

  const activeLabelSet = new Set(
    labelsInput
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean)
  );

  const togglePresetLabel = (label: string) => {
    if (isReadOnly) return;
    const next = new Set(activeLabelSet);
    if (next.has(label)) {
      next.delete(label);
    } else {
      next.add(label);
    }
    setLabelsInput(Array.from(next).join(", "));
  };

  const handleSave = (e: FormEvent) => {
    e.preventDefault();
    if (isReadOnly || !title.trim()) return;

    onSave(card, {
      title: title.trim(),
      description: description.trim() ? description.trim() : null,
      assigneeId: assigneeId || null,
      labels: Array.from(activeLabelSet),
      dueDate: dueLocal ? new Date(dueLocal).toISOString() : null,
      priority: (priority || null) as TaskPriority | null,
      estimatedTime: estimatedTime.trim() ? estimatedTime.trim() : null,
      requiredSkills: skillsInput
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean),
      dependencies: depsInput
        .split(",")
        .map((d) => d.trim())
        .filter(Boolean),
      isCompleted,
    });
    onClose();
  };

  const handleUploadAttachment = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file || isReadOnly) return;
    if (file.size > 5 * 1024 * 1024) {
      setAttachmentError("Attachment exceeds 5 MB limit.");
      return;
    }

    setUploadingAttachment(true);
    setAttachmentError(null);
    const token = localStorage.getItem("auth_token") ?? "";
    try {
      const contentBase64 = await readFileAsBase64(file);
      const resp = await fetch(
        `${API_BASE_URL}/api/cards/${card.id}/attachments`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            fileName: file.name,
            mimeType: file.type || "application/octet-stream",
            contentBase64,
          }),
        }
      );
      const data = await resp.json();
      if (!resp.ok) {
        setAttachmentError(data.error ?? "Failed to upload attachment.");
        return;
      }
      if (data.card) onCardSynced(data.card);
    } catch {
      setAttachmentError("Network error uploading attachment.");
    } finally {
      setUploadingAttachment(false);
    }
  };

  const handleDeleteAttachment = async (fileId: string) => {
    if (isReadOnly) return;
    const token = localStorage.getItem("auth_token") ?? "";
    const resp = await fetch(
      `${API_BASE_URL}/api/cards/${card.id}/attachments/${fileId}`,
      {
        method: "DELETE",
        headers: { Authorization: `Bearer ${token}` },
      }
    );
    const data = await resp.json();
    if (resp.ok && data.card) {
      onCardSynced(data.card);
    }
  };

  const handleDelete = async () => {
    if (isReadOnly || deleting) return;
    setDeleting(true);
    try {
      await onDelete(card.id);
      onClose();
    } finally {
      setDeleting(false);
    }
  };

  const handlePostComment = async (e: FormEvent) => {
    e.preventDefault();
    const trimmed = commentBody.trim();
    if (!trimmed || isReadOnly || postingComment) return;

    setPostingComment(true);
    setCommentError(null);
    const token = localStorage.getItem("auth_token") ?? "";

    try {
      const resp = await fetch(`${API_BASE_URL}/api/cards/${card.id}/comments`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ body: trimmed }),
      });
      const data = await resp.json();
      if (!resp.ok) {
        setCommentError(data.error ?? "Failed to post comment.");
        return;
      }
      if (data.comment) {
        setComments((prev) => [...prev, data.comment]);
      }
      setCommentBody("");
    } catch {
      setCommentError("Network error while posting comment.");
    } finally {
      setPostingComment(false);
    }
  };

  const appendMention = (email: string) => {
    const handle = email.split("@")[0];
    setCommentBody((prev) =>
      prev.trim() ? `${prev.trimEnd()} @${handle} ` : `@${handle} `
    );
  };

  return (
    <div
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4 backdrop-blur-xs"
    >
      <div className="kanban-scroll max-h-[90vh] w-full max-w-xl overflow-y-auto rounded-2xl border border-slate-700 bg-slate-900 p-6 text-slate-100 shadow-2xl">
        <div className="mb-4 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <span className="rounded-md bg-slate-800 px-2.5 py-1 font-mono text-xs text-slate-300">
              Card #{card.id.slice(-6)} • v{card.version}
            </span>
            {!isReadOnly && (
              <button
                type="button"
                onClick={() => {
                  const next = !isCompleted;
                  setIsCompleted(next);
                  onSave(card, { isCompleted: next });
                }}
                className={`rounded-md px-2.5 py-1 text-xs font-semibold transition ${
                  isCompleted
                    ? "bg-emerald-500/20 text-emerald-300 ring-1 ring-emerald-500/40"
                    : "bg-slate-800 text-slate-300 hover:bg-slate-700"
                }`}
              >
                {isCompleted ? "✓ Completed" : "○ Mark Complete"}
              </button>
            )}
            {isReadOnly && (
              <span className="rounded-md bg-slate-800 px-2 py-1 text-xs text-slate-400">
                Read-Only
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg px-2.5 py-1 text-xs font-semibold text-slate-300 hover:bg-white/10"
          >
            ✕
          </button>
        </div>

        <form onSubmit={handleSave} className="space-y-4">
          <div>
            <label className="mb-1 block text-xs font-semibold uppercase tracking-wide text-slate-400">
              Title
            </label>
            <input
              type="text"
              value={title}
              disabled={isReadOnly}
              onChange={(e) => setTitle(e.target.value)}
              className="w-full rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-sm text-white focus:border-sky-500 focus:outline-none disabled:opacity-60"
            />
          </div>

          <div>
            <label className="mb-1 block text-xs font-semibold uppercase tracking-wide text-slate-400">
              Description
            </label>
            <textarea
              rows={3}
              value={description}
              disabled={isReadOnly}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Add task details, links, or acceptance criteria..."
              className="w-full rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-sm text-white focus:border-sky-500 focus:outline-none disabled:opacity-60"
            />
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-semibold uppercase tracking-wide text-slate-400">
                Assignee
              </label>
              <select
                value={assigneeId}
                disabled={isReadOnly}
                onChange={(e) => setAssigneeId(e.target.value)}
                className="w-full rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-sm text-white disabled:opacity-60"
              >
                <option value="">Unassigned</option>
                {members.map((m) => (
                  <option key={m.userId} value={m.userId}>
                    {m.email} ({m.role})
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="mb-1 flex items-center justify-between text-xs font-semibold uppercase tracking-wide text-slate-400">
                <span>Due Date</span>
                {!isReadOnly && dueLocal && (
                  <button
                    type="button"
                    onClick={() => setDueLocal("")}
                    className="text-[10px] font-medium text-sky-400 hover:underline"
                  >
                    Clear
                  </button>
                )}
              </label>
              <input
                type="datetime-local"
                value={dueLocal}
                disabled={isReadOnly}
                onChange={(e) => setDueLocal(e.target.value)}
                className="w-full rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-sm text-white disabled:opacity-60"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-semibold uppercase tracking-wide text-slate-400">
                Priority
              </label>
              <select
                value={priority}
                disabled={isReadOnly}
                onChange={(e) => setPriority(e.target.value)}
                className="w-full rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-sm text-white disabled:opacity-60"
              >
                <option value="">None</option>
                <option value="High">High</option>
                <option value="Medium">Medium</option>
                <option value="Low">Low</option>
              </select>
            </div>

            <div>
              <label className="mb-1 block text-xs font-semibold uppercase tracking-wide text-slate-400">
                Estimated Time
              </label>
              <input
                type="text"
                value={estimatedTime}
                disabled={isReadOnly}
                onChange={(e) => setEstimatedTime(e.target.value)}
                placeholder="e.g. 4 hours"
                className="w-full rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-sm text-white disabled:opacity-60"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-semibold uppercase tracking-wide text-slate-400">
                Required Skills
              </label>
              <input
                type="text"
                value={skillsInput}
                disabled={isReadOnly}
                onChange={(e) => setSkillsInput(e.target.value)}
                placeholder="React, MongoDB"
                className="w-full rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-sm text-white disabled:opacity-60"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-semibold uppercase tracking-wide text-slate-400">
                Dependencies
              </label>
              <input
                type="text"
                value={depsInput}
                disabled={isReadOnly}
                onChange={(e) => setDepsInput(e.target.value)}
                placeholder="Requirement Analysis"
                className="w-full rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-sm text-white disabled:opacity-60"
              />
            </div>
          </div>

          <div>
            <label className="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-slate-400">
              Labels
            </label>
            {!isReadOnly && (
              <div className="mb-2 flex flex-wrap gap-1.5">
                {PRESET_LABELS.map((preset) => {
                  const selected = activeLabelSet.has(preset);
                  return (
                    <button
                      key={preset}
                      type="button"
                      onClick={() => togglePresetLabel(preset)}
                      className={`rounded-md border px-2 py-0.5 text-[11px] font-medium transition ${
                        selected
                          ? "border-sky-400 bg-sky-500/25 text-sky-200"
                          : "border-slate-700 bg-slate-800 text-slate-400 hover:border-slate-500"
                      }`}
                    >
                      {selected ? "✓ " : "+ "}
                      {preset}
                    </button>
                  );
                })}
              </div>
            )}
            <input
              type="text"
              value={labelsInput}
              disabled={isReadOnly}
              onChange={(e) => setLabelsInput(e.target.value)}
              placeholder="Comma-separated labels (e.g., Backend, Urgent)"
              className="w-full rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-sm text-white focus:border-sky-500 focus:outline-none disabled:opacity-60"
            />
          </div>

          {!isReadOnly && (
            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
              <div>
                {confirmDelete ? (
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={deleting}
                      onClick={() => void handleDelete()}
                      className="rounded-lg bg-rose-600 px-3 py-2 text-xs font-semibold text-white hover:bg-rose-700 disabled:opacity-50"
                    >
                      {deleting ? "Deleting..." : "Confirm Delete"}
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmDelete(false)}
                      className="text-xs text-slate-400 hover:text-white"
                    >
                      Cancel
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => setConfirmDelete(true)}
                    className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs font-semibold text-rose-300 hover:bg-rose-500/20"
                  >
                    Delete Card
                  </button>
                )}
              </div>

              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={onClose}
                  className="rounded-lg border border-slate-700 px-4 py-2 text-xs font-semibold text-slate-300 hover:bg-white/5"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="rounded-lg bg-sky-600 px-4 py-2 text-xs font-semibold text-white hover:bg-sky-700"
                >
                  Save Changes
                </button>
              </div>
            </div>
          )}
        </form>

        <hr className="my-5 border-slate-800" />

        {/* Task Reactions */}
        <section className="mb-5">
          <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-400">
            Task Reactions
          </h3>
          <ReactionBar
            cardId={card.id}
            currentUserId={currentUserId}
            reactions={card.reactions ?? []}
            variant="dark"
            onReactionsChanged={onReactionsChanged}
          />
        </section>

        {/* Task File Attachments */}
        <section className="mb-5">
          <div className="mb-2 flex items-center justify-between">
            <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-400">
              Attachments ({card.attachments?.length ?? 0})
            </h3>
            {!isReadOnly && (
              <>
                <input
                  ref={attachmentInputRef}
                  type="file"
                  onChange={(e) => void handleUploadAttachment(e)}
                  className="hidden"
                />
                <button
                  type="button"
                  disabled={uploadingAttachment}
                  onClick={() => attachmentInputRef.current?.click()}
                  className="rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1 text-[11px] font-semibold text-sky-300 hover:bg-slate-700 disabled:opacity-50"
                >
                  {uploadingAttachment ? "Uploading..." : "+ Upload File"}
                </button>
              </>
            )}
          </div>

          {attachmentError && (
            <p className="mb-2 text-xs text-rose-400">{attachmentError}</p>
          )}

          {(card.attachments?.length ?? 0) === 0 ? (
            <p className="text-xs text-slate-500">No files attached yet.</p>
          ) : (
            <ul className="space-y-1.5">
              {(card.attachments ?? []).map((att) => (
                <li
                  key={att.fileId}
                  className="flex items-center justify-between gap-2 rounded-lg border border-slate-800 bg-slate-800/60 px-3 py-2 text-xs"
                >
                  <a
                    href={getAuthorizedFileUrl(att.fileId)}
                    target="_blank"
                    rel="noreferrer"
                    className="min-w-0 flex-1 truncate font-medium text-sky-300 hover:underline"
                  >
                    📎 {att.fileName}{" "}
                    <span className="text-[10px] text-slate-400">
                      ({formatFileSize(att.size)})
                    </span>
                  </a>
                  {!isReadOnly && (
                    <button
                      type="button"
                      onClick={() => void handleDeleteAttachment(att.fileId)}
                      className="text-[11px] text-slate-400 hover:text-rose-400"
                    >
                      Remove
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>

        <section>
          <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-400">
            Comments
          </h3>

          <div className="kanban-scroll mb-3 max-h-40 space-y-2 overflow-y-auto">
            {comments.length === 0 ? (
              <p className="text-xs text-slate-500">No comments yet.</p>
            ) : (
              comments.map((c) => (
                <div
                  key={c.id}
                  className="rounded-lg border border-slate-800 bg-slate-800/60 p-2.5 text-xs"
                >
                  <div className="flex justify-between text-[11px] text-slate-400">
                    <strong className="text-sky-300">{c.userEmail}</strong>
                    <span>{new Date(c.createdAt).toLocaleString()}</span>
                  </div>
                  <p className="mt-1 text-slate-200">{c.body}</p>
                </div>
              ))
            )}
          </div>

          {!isReadOnly && (
            <>
              {members.length > 0 && (
                <div className="mb-2 flex flex-wrap items-center gap-1.5 text-[11px]">
                  <span className="text-slate-400">Quick mention:</span>
                  {members.map((m) => (
                    <button
                      key={m.userId}
                      type="button"
                      onClick={() => appendMention(m.email)}
                      className="rounded bg-slate-800 px-2 py-0.5 text-sky-300 hover:bg-slate-700"
                    >
                      @{m.email.split("@")[0]}
                    </button>
                  ))}
                </div>
              )}

              <form onSubmit={(e) => void handlePostComment(e)} className="flex gap-2">
                <input
                  type="text"
                  value={commentBody}
                  onChange={(e) => setCommentBody(e.target.value)}
                  placeholder="Write a comment (e.g., @member please review)..."
                  className="flex-1 rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-xs text-white focus:border-sky-500 focus:outline-none"
                />
                <button
                  type="submit"
                  disabled={postingComment || !commentBody.trim()}
                  className="rounded-lg bg-emerald-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
                >
                  Post
                </button>
              </form>
            </>
          )}
          {commentError && (
            <p className="mt-1.5 text-xs text-rose-400">{commentError}</p>
          )}
        </section>
      </div>
    </div>
  );
}
