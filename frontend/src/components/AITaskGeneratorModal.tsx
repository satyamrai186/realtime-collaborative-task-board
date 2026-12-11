import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { API_BASE_URL } from "../socket";
import type {
  AITaskDraft,
  Board,
  Card,
  List,
  ProjectType,
  TaskPriority,
  WorkspaceMemberInfo,
  WorkspaceSummary,
} from "../types/board";

interface AITaskGeneratorModalProps {
  currentBoard: Board;
  workspaces: WorkspaceSummary[];
  onClose: () => void;
  onTasksCommitted: (targetBoardId: string, createdCards: Card[]) => void;
}

const PROJECT_TYPES: ProjectType[] = [
  "Web Development",
  "Mobile App",
  "Marketing",
  "Research",
  "College Project",
  "Business",
  "Other",
];

const TEAM_SIZES = [
  "1 (Solo)",
  "2-3 members",
  "4-6 members",
  "7-10 members",
  "10+ members",
];

const PROJECT_DURATIONS = [
  "1 week",
  "2 weeks",
  "1 month",
  "2 months",
  "3 months",
  "6 months",
];

const PRIORITY_BADGES: Record<TaskPriority, string> = {
  High: "border-rose-200 bg-rose-50 text-rose-700",
  Medium: "border-amber-200 bg-amber-50 text-amber-800",
  Low: "border-emerald-200 bg-emerald-50 text-emerald-700",
};

interface RawGeneratedTask {
  tempId: string;
  title: string;
  description: string;
  priority: TaskPriority;
  estimatedTime: string;
  suggestedAssignee: string | null;
  category: string;
  suggestedDeadline: string | null;
  requiredSkills: string[];
  dependencies: string[];
  targetListName: string;
}

function resolveInitialListId(
  targetListName: string,
  lists: List[]
): string {
  if (lists.length === 0) return "";
  const matched = lists.find(
    (l) => l.title.trim().toLowerCase() === targetListName.trim().toLowerCase()
  );
  return matched ? matched.id : lists[0].id;
}

function resolveAssigneeId(
  suggested: string | null,
  members: WorkspaceMemberInfo[]
): string | null {
  if (!suggested) return null;
  const needle = suggested.trim().toLowerCase();
  const match = members.find(
    (m) =>
      m.email.toLowerCase() === needle ||
      m.email.split("@")[0].toLowerCase() === needle
  );
  return match ? match.userId : null;
}

export function AITaskGeneratorModal({
  currentBoard,
  workspaces,
  onClose,
  onTasksCommitted,
}: AITaskGeneratorModalProps) {
  const editableBoards = useMemo(
    () =>
      workspaces
        .filter((ws) => ws.role !== "Viewer")
        .flatMap((ws) =>
          ws.boards.map((b) => ({
            boardId: b.id,
            label: `${ws.name} — ${b.title} (${ws.role})`,
          }))
        ),
    [workspaces]
  );

  const [targetBoardId, setTargetBoardId] = useState<string>(currentBoard.id);
  const [targetLists, setTargetLists] = useState<List[]>(currentBoard.lists);
  const [targetMembers, setTargetMembers] = useState<WorkspaceMemberInfo[]>(
    currentBoard.members
  );

  const [projectName, setProjectName] = useState("");
  const [projectDescription, setProjectDescription] = useState("");
  const [projectType, setProjectType] = useState<ProjectType>("Web Development");
  const [teamSize, setTeamSize] = useState("2-3 members");
  const [projectDuration, setProjectDuration] = useState("1 month");

  const [tasks, setTasks] = useState<AITaskDraft[]>([]);
  const [isGenerating, setIsGenerating] = useState(false);
  const [regeneratingId, setRegeneratingId] = useState<string | null>(null);
  const [isCommitting, setIsCommitting] = useState(false);

  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [errorCode, setErrorCode] = useState<string | null>(null);
  const [statusNote, setStatusNote] = useState<string | null>(null);

  const generateLockRef = useRef(false);
  const commitLockRef = useRef(false);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !isGenerating && !isCommitting) {
        onClose();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [isGenerating, isCommitting, onClose]);

  useEffect(() => {
    if (targetBoardId === currentBoard.id) {
      setTargetLists(currentBoard.lists);
      setTargetMembers(currentBoard.members);
      return;
    }

    const token = localStorage.getItem("auth_token") ?? "";
    let active = true;

    fetch(`${API_BASE_URL}/api/boards/${targetBoardId}`, {
      headers: { Authorization: `Bearer ${token}` },
    })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: Board | null) => {
        if (!active || !data) return;
        setTargetLists(data.lists);
        setTargetMembers(data.members);
        setTasks((prev) =>
          prev.map((t) => ({
            ...t,
            listId: resolveInitialListId(t.targetListName, data.lists),
            assigneeId: resolveAssigneeId(t.suggestedAssignee, data.members),
          }))
        );
      })
      .catch(() => {});

    return () => {
      active = false;
    };
  }, [targetBoardId, currentBoard.id, currentBoard.lists, currentBoard.members]);

  const mapRawToDraft = (raw: RawGeneratedTask): AITaskDraft => ({
    tempId: raw.tempId,
    selected: true,
    title: raw.title,
    description: raw.description,
    priority: raw.priority,
    estimatedTime: raw.estimatedTime,
    suggestedAssignee: raw.suggestedAssignee,
    assigneeId: resolveAssigneeId(raw.suggestedAssignee, targetMembers),
    category: raw.category,
    suggestedDeadline: raw.suggestedDeadline,
    requiredSkills: raw.requiredSkills ?? [],
    dependencies: raw.dependencies ?? [],
    targetListName: raw.targetListName,
    listId: resolveInitialListId(raw.targetListName, targetLists),
  });

  const handleGenerate = async (e?: FormEvent) => {
    e?.preventDefault();
    if (generateLockRef.current || isGenerating) return;

    if (projectName.trim().length < 2) {
      setErrorMsg("Please enter a Project Name (at least 2 characters).");
      return;
    }
    if (projectDescription.trim().length < 10) {
      setErrorMsg("Please enter a detailed Project Description (at least 10 characters).");
      return;
    }

    generateLockRef.current = true;
    setIsGenerating(true);
    setErrorMsg(null);
    setErrorCode(null);
    setStatusNote(null);

    const token = localStorage.getItem("auth_token") ?? "";
    try {
      const resp = await fetch(
        `${API_BASE_URL}/api/boards/${targetBoardId}/ai/generate-tasks`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            projectName: projectName.trim(),
            projectDescription: projectDescription.trim(),
            projectType,
            teamSize,
            projectDuration,
          }),
        }
      );

      const data = await resp.json();
      if (!resp.ok) {
        setErrorCode(data.code ?? null);
        setErrorMsg(data.error ?? "Failed to generate tasks.");
        return;
      }

      const generated: AITaskDraft[] = (data.tasks ?? []).map(mapRawToDraft);
      setTasks(generated);
      setStatusNote(
        `Generated ${generated.length} ordered tasks. Review, edit, or select which ones to add.`
      );
    } catch {
      setErrorMsg("Network error reaching the backend AI service.");
    } finally {
      setIsGenerating(false);
      generateLockRef.current = false;
    }
  };

  const handleRegenerateTask = async (task: AITaskDraft) => {
    if (regeneratingId || isGenerating) return;
    if (projectName.trim().length < 2 || projectDescription.trim().length < 10) {
      setErrorMsg("Enter Project Name and Description before regenerating a task.");
      return;
    }

    setRegeneratingId(task.tempId);
    setErrorMsg(null);
    setErrorCode(null);

    const token = localStorage.getItem("auth_token") ?? "";
    try {
      const resp = await fetch(
        `${API_BASE_URL}/api/boards/${targetBoardId}/ai/regenerate-task`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            projectName: projectName.trim(),
            projectDescription: projectDescription.trim(),
            projectType,
            teamSize,
            projectDuration,
            targetTask: {
              title: task.title,
              description: task.description,
              category: task.category,
            },
            existingTitles: tasks
              .filter((t) => t.tempId !== task.tempId)
              .map((t) => t.title),
          }),
        }
      );

      const data = await resp.json();
      if (!resp.ok) {
        setErrorCode(data.code ?? null);
        setErrorMsg(data.error ?? "Failed to regenerate task.");
        return;
      }

      if (data.task) {
        const replacement = mapRawToDraft(data.task);
        setTasks((prev) =>
          prev.map((t) =>
            t.tempId === task.tempId ? { ...replacement, selected: t.selected } : t
          )
        );
        setStatusNote(`Regenerated "${replacement.title}".`);
      }
    } catch {
      setErrorMsg("Network error while regenerating task.");
    } finally {
      setRegeneratingId(null);
    }
  };

  const updateTaskField = <K extends keyof AITaskDraft>(
    tempId: string,
    field: K,
    value: AITaskDraft[K]
  ) => {
    setTasks((prev) =>
      prev.map((t) => (t.tempId === tempId ? { ...t, [field]: value } : t))
    );
  };

  const handleDeleteTask = (tempId: string) => {
    setTasks((prev) => prev.filter((t) => t.tempId !== tempId));
  };

  const handleMoveTask = (index: number, direction: -1 | 1) => {
    const nextIdx = index + direction;
    if (nextIdx < 0 || nextIdx >= tasks.length) return;
    setTasks((prev) => {
      const copy = [...prev];
      const [moved] = copy.splice(index, 1);
      copy.splice(nextIdx, 0, moved);
      return copy;
    });
  };

  const handleAddBlankTask = () => {
    const defaultList = targetLists[0];
    const newDraft: AITaskDraft = {
      tempId: `manual-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      selected: true,
      title: "New Custom Task",
      description: "",
      priority: "Medium",
      estimatedTime: "4 hours",
      suggestedAssignee: null,
      assigneeId: null,
      category: "General",
      suggestedDeadline: null,
      requiredSkills: [],
      dependencies: [],
      targetListName: defaultList?.title ?? "To Do",
      listId: defaultList?.id ?? "",
    };
    setTasks((prev) => [...prev, newDraft]);
  };

  const selectedTasks = tasks.filter((t) => t.selected && t.title.trim() !== "");
  const allSelected = tasks.length > 0 && tasks.every((t) => t.selected);

  const toggleSelectAll = () => {
    const targetVal = !allSelected;
    setTasks((prev) => prev.map((t) => ({ ...t, selected: targetVal })));
  };

  const handleCommitToBoard = async () => {
    if (commitLockRef.current || isCommitting || selectedTasks.length === 0) {
      return;
    }

    commitLockRef.current = true;
    setIsCommitting(true);
    setErrorMsg(null);

    const token = localStorage.getItem("auth_token") ?? "";
    try {
      const resp = await fetch(
        `${API_BASE_URL}/api/boards/${targetBoardId}/ai/commit-tasks`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            tasks: selectedTasks.map((t) => ({
              title: t.title.trim(),
              description: t.description.trim() || null,
              priority: t.priority,
              estimatedTime: t.estimatedTime.trim() || null,
              category: t.category.trim() || null,
              suggestedAssignee: t.suggestedAssignee,
              assigneeId: t.assigneeId,
              suggestedDeadline: t.suggestedDeadline,
              requiredSkills: t.requiredSkills,
              dependencies: t.dependencies,
              targetListName: t.targetListName,
              listId: t.listId,
            })),
          }),
        }
      );

      const data = await resp.json();
      if (!resp.ok) {
        setErrorMsg(data.error ?? "Failed to save tasks to board.");
        return;
      }

      onTasksCommitted(targetBoardId, data.cards ?? []);
      onClose();
    } catch {
      setErrorMsg("Network error saving tasks to the board.");
    } finally {
      setIsCommitting(false);
      commitLockRef.current = false;
    }
  };

  return (
    <div
      onClick={(e) => {
        if (e.target === e.currentTarget && !isGenerating && !isCommitting) {
          onClose();
        }
      }}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-2 backdrop-blur-xs sm:p-4"
    >
      <div className="flex max-h-[94vh] w-full max-w-6xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white text-slate-900 shadow-2xl">
        {/* Modal Header */}
        <header className="flex items-center justify-between gap-4 border-b border-slate-200 bg-gradient-to-r from-indigo-600 via-purple-600 to-pink-500 px-5 py-4 text-white">
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-white/20 backdrop-blur-xs">
              <svg
                className="h-5 w-5 text-white"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth={2}
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="m12 3-1.912 5.813a2 2 0 0 1-1.275 1.275L3 12l5.813 1.912a2 2 0 0 1 1.275 1.275L12 21l1.912-5.813a2 2 0 0 1 1.275-1.275L21 12l-5.813-1.912a2 2 0 0 1-1.275-1.275L12 3Z" />
                <path d="M5 3v4" />
                <path d="M19 17v4" />
                <path d="M3 5h4" />
                <path d="M17 19h4" />
              </svg>
            </div>
            <div>
              <h2 className="text-base font-bold tracking-tight sm:text-lg">
                AI Task Generator
              </h2>
              <p className="text-xs text-white/85">
                Describe your project to generate an ordered, dependency-aware task plan.
              </p>
            </div>
          </div>

          <button
            type="button"
            disabled={isGenerating || isCommitting}
            onClick={onClose}
            className="rounded-lg px-2.5 py-1.5 text-sm font-semibold text-white/90 transition hover:bg-white/20 disabled:opacity-50"
            aria-label="Close AI Task Generator"
          >
            ✕
          </button>
        </header>

        {/* Body */}
        <div className="kanban-scroll flex-1 overflow-y-auto lg:grid lg:grid-cols-12 lg:overflow-hidden">
          {/* Left Panel: Project Inputs */}
          <form
            onSubmit={(e) => void handleGenerate(e)}
            className="space-y-4 border-b border-slate-200 bg-slate-50/70 p-5 lg:col-span-4 lg:overflow-y-auto lg:border-r lg:border-b-0"
          >
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">
                Target Workspace & Board
              </label>
              <select
                value={targetBoardId}
                onChange={(e) => setTargetBoardId(e.target.value)}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-800 focus:border-indigo-500 focus:outline-none"
              >
                {editableBoards.length > 0 ? (
                  editableBoards.map((b) => (
                    <option key={b.boardId} value={b.boardId}>
                      {b.label}
                    </option>
                  ))
                ) : (
                  <option value={currentBoard.id}>{currentBoard.title}</option>
                )}
              </select>
            </div>

            <div>
              <label
                htmlFor="ai-project-name"
                className="mb-1 block text-xs font-semibold text-slate-700"
              >
                Project Name <span className="text-rose-500">*</span>
              </label>
              <input
                id="ai-project-name"
                type="text"
                required
                value={projectName}
                onChange={(e) => setProjectName(e.target.value)}
                placeholder="e.g. College Management System"
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 placeholder-slate-400 focus:border-indigo-500 focus:outline-none"
              />
            </div>

            <div>
              <label
                htmlFor="ai-project-desc"
                className="mb-1 block text-xs font-semibold text-slate-700"
              >
                Project Description <span className="text-rose-500">*</span>
              </label>
              <textarea
                id="ai-project-desc"
                rows={4}
                required
                value={projectDescription}
                onChange={(e) => setProjectDescription(e.target.value)}
                placeholder="Describe core modules, users, goals, tech stack, and deliverables..."
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 placeholder-slate-400 focus:border-indigo-500 focus:outline-none"
              />
            </div>

            <div>
              <label
                htmlFor="ai-project-type"
                className="mb-1 block text-xs font-semibold text-slate-700"
              >
                Project Type
              </label>
              <select
                id="ai-project-type"
                value={projectType}
                onChange={(e) => setProjectType(e.target.value as ProjectType)}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none"
              >
                {PROJECT_TYPES.map((pt) => (
                  <option key={pt} value={pt}>
                    {pt}
                  </option>
                ))}
              </select>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label
                  htmlFor="ai-team-size"
                  className="mb-1 block text-xs font-semibold text-slate-700"
                >
                  Team Size
                </label>
                <select
                  id="ai-team-size"
                  value={teamSize}
                  onChange={(e) => setTeamSize(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none"
                >
                  {TEAM_SIZES.map((size) => (
                    <option key={size} value={size}>
                      {size}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label
                  htmlFor="ai-duration"
                  className="mb-1 block text-xs font-semibold text-slate-700"
                >
                  Project Duration
                </label>
                <select
                  id="ai-duration"
                  value={projectDuration}
                  onChange={(e) => setProjectDuration(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none"
                >
                  {PROJECT_DURATIONS.map((dur) => (
                    <option key={dur} value={dur}>
                      {dur}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <button
              type="submit"
              disabled={isGenerating || isCommitting}
              className="flex w-full items-center justify-center gap-2 rounded-lg bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white shadow-sm transition hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {isGenerating ? (
                <>
                  <span className="h-4 w-4 animate-spin rounded-full border-2 border-white/30 border-t-white" />
                  <span>Generating Tasks...</span>
                </>
              ) : (
                <>
                  <span>✦</span>
                  <span>Generate Tasks</span>
                </>
              )}
            </button>
          </form>

          {/* Right Panel: Editable Preview */}
          <div className="flex flex-col lg:col-span-8 lg:overflow-hidden">
            {/* Preview Toolbar */}
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-white px-5 py-3">
              <div className="flex items-center gap-3">
                <h3 className="text-sm font-semibold text-slate-800">
                  Task Preview ({tasks.length})
                </h3>
                {tasks.length > 0 && (
                  <button
                    type="button"
                    onClick={toggleSelectAll}
                    className="text-xs font-medium text-indigo-600 hover:underline"
                  >
                    {allSelected ? "Deselect all" : "Select all"}
                  </button>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={handleAddBlankTask}
                  disabled={isGenerating || isCommitting}
                  className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 transition hover:bg-slate-50 disabled:opacity-50"
                >
                  + Add Task
                </button>
                {tasks.length > 0 && (
                  <button
                    type="button"
                    onClick={() => void handleGenerate()}
                    disabled={isGenerating || isCommitting}
                    className="rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-1.5 text-xs font-semibold text-indigo-700 transition hover:bg-indigo-100 disabled:opacity-50"
                  >
                    ↻ Regenerate
                  </button>
                )}
              </div>
            </div>

            {/* Alerts / Loading / Task List */}
            <div className="kanban-scroll flex-1 space-y-3 overflow-y-auto bg-[#f1f2f4] p-4 sm:p-5">
              {errorMsg && (
                <div
                  role="alert"
                  className={`rounded-xl border p-4 text-xs ${
                    errorCode === "AI_NOT_CONFIGURED"
                      ? "border-amber-300 bg-amber-50 text-amber-900"
                      : "border-rose-200 bg-rose-50 text-rose-800"
                  }`}
                >
                  <p className="font-semibold">
                    {errorCode === "AI_NOT_CONFIGURED"
                      ? "AI API Key Required"
                      : "Unable to Complete AI Request"}
                  </p>
                  <p className="mt-1 leading-relaxed">{errorMsg}</p>
                </div>
              )}

              {statusNote && !errorMsg && (
                <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-3.5 py-2 text-xs font-medium text-emerald-800">
                  {statusNote}
                </div>
              )}

              {isGenerating && (
                <div className="flex flex-col items-center justify-center rounded-xl border border-indigo-200 bg-white p-8 text-center shadow-xs">
                  <div className="h-8 w-8 animate-spin rounded-full border-3 border-indigo-200 border-t-indigo-600" />
                  <p className="mt-3 text-sm font-semibold text-slate-800">
                    AI is analyzing "{projectName}"...
                  </p>
                  <p className="mt-1 text-xs text-slate-500">
                    Structuring ordered milestones, priorities, time estimates, and dependencies.
                  </p>
                </div>
              )}

              {!isGenerating && tasks.length === 0 && (
                <div className="rounded-xl border border-dashed border-slate-300 bg-white p-8 text-center">
                  <p className="text-sm font-semibold text-slate-700">
                    No generated tasks yet
                  </p>
                  <p className="mx-auto mt-1.5 max-w-md text-xs leading-relaxed text-slate-500">
                    Fill in your project details on the left and click{" "}
                    <strong>Generate Tasks</strong> to preview an ordered task breakdown
                    before saving to your board.
                  </p>
                </div>
              )}

              {tasks.map((task, idx) => {
                const isSingleRegenerating = regeneratingId === task.tempId;

                return (
                  <div
                    key={task.tempId}
                    className={`rounded-xl border bg-white p-4 shadow-sm transition ${
                      task.selected
                        ? "border-slate-200"
                        : "border-slate-200/70 opacity-60"
                    }`}
                  >
                    <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2.5">
                        <input
                          type="checkbox"
                          checked={task.selected}
                          onChange={(e) =>
                            updateTaskField(task.tempId, "selected", e.target.checked)
                          }
                          aria-label={`Select task ${task.title}`}
                          className="h-4 w-4 rounded border-slate-300 text-indigo-600"
                        />
                        <span className="rounded-md bg-slate-100 px-2 py-0.5 font-mono text-xs font-semibold text-slate-700">
                          #{idx + 1}
                        </span>
                        <span
                          className={`rounded-md border px-2 py-0.5 text-[11px] font-semibold ${
                            PRIORITY_BADGES[task.priority]
                          }`}
                        >
                          {task.priority}
                        </span>
                        {task.category && (
                          <span className="rounded-md bg-indigo-50 px-2 py-0.5 text-[11px] font-medium text-indigo-700">
                            {task.category}
                          </span>
                        )}
                      </div>

                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          disabled={idx === 0}
                          onClick={() => handleMoveTask(idx, -1)}
                          title="Move earlier"
                          className="rounded px-2 py-1 text-xs text-slate-500 hover:bg-slate-100 disabled:opacity-30"
                        >
                          ↑
                        </button>
                        <button
                          type="button"
                          disabled={idx === tasks.length - 1}
                          onClick={() => handleMoveTask(idx, 1)}
                          title="Move later"
                          className="rounded px-2 py-1 text-xs text-slate-500 hover:bg-slate-100 disabled:opacity-30"
                        >
                          ↓
                        </button>
                        <button
                          type="button"
                          disabled={isSingleRegenerating || isGenerating}
                          onClick={() => void handleRegenerateTask(task)}
                          className="rounded-md border border-slate-200 px-2.5 py-1 text-[11px] font-medium text-slate-600 hover:bg-slate-100 disabled:opacity-50"
                        >
                          {isSingleRegenerating ? "Regenerating..." : "↻ Regenerate"}
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDeleteTask(task.tempId)}
                          className="rounded-md border border-rose-200 px-2.5 py-1 text-[11px] font-medium text-rose-600 hover:bg-rose-50"
                        >
                          Delete
                        </button>
                      </div>
                    </div>

                    <div className="space-y-3">
                      <input
                        type="text"
                        value={task.title}
                        onChange={(e) =>
                          updateTaskField(task.tempId, "title", e.target.value)
                        }
                        placeholder="Task title"
                        className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-sm font-semibold text-slate-900 focus:border-indigo-500 focus:bg-white focus:outline-none"
                      />

                      <textarea
                        rows={2}
                        value={task.description}
                        onChange={(e) =>
                          updateTaskField(task.tempId, "description", e.target.value)
                        }
                        placeholder="Detailed task description..."
                        className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs text-slate-700 focus:border-indigo-500 focus:bg-white focus:outline-none"
                      />

                      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
                        <div>
                          <label className="mb-1 block text-[11px] font-medium text-slate-500">
                            Priority
                          </label>
                          <select
                            value={task.priority}
                            onChange={(e) =>
                              updateTaskField(
                                task.tempId,
                                "priority",
                                e.target.value as TaskPriority
                              )
                            }
                            className="w-full rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-800"
                          >
                            <option value="High">High</option>
                            <option value="Medium">Medium</option>
                            <option value="Low">Low</option>
                          </select>
                        </div>

                        <div>
                          <label className="mb-1 block text-[11px] font-medium text-slate-500">
                            Estimated Time
                          </label>
                          <input
                            type="text"
                            value={task.estimatedTime}
                            onChange={(e) =>
                              updateTaskField(
                                task.tempId,
                                "estimatedTime",
                                e.target.value
                              )
                            }
                            className="w-full rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-800"
                          />
                        </div>

                        <div>
                          <label className="mb-1 block text-[11px] font-medium text-slate-500">
                            Category
                          </label>
                          <input
                            type="text"
                            value={task.category}
                            onChange={(e) =>
                              updateTaskField(task.tempId, "category", e.target.value)
                            }
                            className="w-full rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-800"
                          />
                        </div>

                        <div>
                          <label className="mb-1 block text-[11px] font-medium text-slate-500">
                            Suggested Deadline
                          </label>
                          <input
                            type="date"
                            value={task.suggestedDeadline ?? ""}
                            onChange={(e) =>
                              updateTaskField(
                                task.tempId,
                                "suggestedDeadline",
                                e.target.value || null
                              )
                            }
                            className="w-full rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-800"
                          />
                        </div>

                        <div>
                          <label className="mb-1 block text-[11px] font-medium text-slate-500">
                            Target List
                          </label>
                          <select
                            value={task.listId}
                            onChange={(e) => {
                              const nextId = e.target.value;
                              const lst = targetLists.find((l) => l.id === nextId);
                              setTasks((prev) =>
                                prev.map((t) =>
                                  t.tempId === task.tempId
                                    ? {
                                        ...t,
                                        listId: nextId,
                                        targetListName: lst?.title ?? t.targetListName,
                                      }
                                    : t
                                )
                              );
                            }}
                            className="w-full rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-800"
                          >
                            {targetLists.map((lst) => (
                              <option key={lst.id} value={lst.id}>
                                {lst.title}
                              </option>
                            ))}
                          </select>
                        </div>

                        <div>
                          <label className="mb-1 block text-[11px] font-medium text-slate-500">
                            Assignee
                          </label>
                          <select
                            value={task.assigneeId ?? ""}
                            onChange={(e) =>
                              updateTaskField(
                                task.tempId,
                                "assigneeId",
                                e.target.value || null
                              )
                            }
                            className="w-full rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-800"
                          >
                            <option value="">
                              {task.suggestedAssignee
                                ? `Unmatched (${task.suggestedAssignee})`
                                : "Unassigned"}
                            </option>
                            {targetMembers.map((m) => (
                              <option key={m.userId} value={m.userId}>
                                {m.email}
                              </option>
                            ))}
                          </select>
                        </div>
                      </div>

                      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                        <div>
                          <label className="mb-1 block text-[11px] font-medium text-slate-500">
                            Required Skills (comma-separated)
                          </label>
                          <input
                            type="text"
                            value={task.requiredSkills.join(", ")}
                            onChange={(e) =>
                              updateTaskField(
                                task.tempId,
                                "requiredSkills",
                                e.target.value
                                  .split(",")
                                  .map((s) => s.trim())
                                  .filter(Boolean)
                              )
                            }
                            placeholder="React, Node.js, MongoDB"
                            className="w-full rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-800"
                          />
                        </div>

                        <div>
                          <label className="mb-1 block text-[11px] font-medium text-slate-500">
                            Dependencies (comma-separated)
                          </label>
                          <input
                            type="text"
                            value={task.dependencies.join(", ")}
                            onChange={(e) =>
                              updateTaskField(
                                task.tempId,
                                "dependencies",
                                e.target.value
                                  .split(",")
                                  .map((d) => d.trim())
                                  .filter(Boolean)
                              )
                            }
                            placeholder="None"
                            className="w-full rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-800"
                          />
                        </div>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Footer Action Bar */}
            <footer className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 bg-white px-5 py-3.5">
              <span className="text-xs text-slate-500">
                <strong className="text-slate-800">{selectedTasks.length}</strong>{" "}
                of {tasks.length} tasks selected to save
              </span>

              <div className="flex items-center gap-2.5">
                <button
                  type="button"
                  disabled={isCommitting}
                  onClick={onClose}
                  className="rounded-lg border border-slate-200 px-4 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-50 disabled:opacity-50"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={
                    isCommitting || isGenerating || selectedTasks.length === 0
                  }
                  onClick={() => void handleCommitToBoard()}
                  className="flex items-center gap-2 rounded-lg bg-emerald-600 px-4 py-2 text-xs font-semibold text-white shadow-xs transition hover:bg-emerald-700 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {isCommitting ? (
                    <>
                      <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-white/30 border-t-white" />
                      <span>Saving to Board...</span>
                    </>
                  ) : (
                    <span>
                      Add All Tasks to Board ({selectedTasks.length})
                    </span>
                  )}
                </button>
              </div>
            </footer>
          </div>
        </div>
      </div>
    </div>
  );
}
