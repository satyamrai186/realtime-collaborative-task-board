export const PROJECT_TYPES = [
  "Web Development",
  "Mobile App",
  "Marketing",
  "Research",
  "College Project",
  "Business",
  "Other",
];

const VALID_PRIORITIES = new Set(["High", "Medium", "Low"]);
const DEFAULT_TIMEOUT_MS = 25_000;

export class AIValidationError extends Error {
  constructor(message) {
    super(message);
    this.name = "AIValidationError";
    this.statusCode = 400;
    this.code = "INVALID_INPUT";
  }
}

export class AIConfigError extends Error {
  constructor(
    message = "AI Task Generator is not configured. Add GEMINI_API_KEY or OPENAI_API_KEY (or AI_API_KEY) to backend/.env and restart the backend."
  ) {
    super(message);
    this.name = "AIConfigError";
    this.statusCode = 503;
    this.code = "AI_NOT_CONFIGURED";
  }
}

export class AIUpstreamError extends Error {
  constructor(message, statusCode = 502, code = "AI_PROVIDER_ERROR") {
    super(message);
    this.name = "AIUpstreamError";
    this.statusCode = statusCode;
    this.code = code;
  }
}

export function createRateLimiter({ maxRequests = 10, windowMs = 60_000 } = {}) {
  const buckets = new Map();

  return function checkRateLimit(userId) {
    const key = String(userId);
    const now = Date.now();
    const cutoff = now - windowMs;
    const timestamps = (buckets.get(key) || []).filter((t) => t > cutoff);

    if (timestamps.length >= maxRequests) {
      const oldest = timestamps[0];
      const retryAfterSeconds = Math.max(1, Math.ceil((oldest + windowMs - now) / 1000));
      buckets.set(key, timestamps);
      return { allowed: false, retryAfterSeconds };
    }

    timestamps.push(now);
    buckets.set(key, timestamps);
    return { allowed: true, retryAfterSeconds: 0 };
  };
}

export function validateGeneratePayload(body) {
  if (!body || typeof body !== "object") {
    throw new AIValidationError("Request body must be a JSON object.");
  }

  const projectName = String(body.projectName ?? "").trim();
  const projectDescription = String(body.projectDescription ?? "").trim();
  const projectType = String(body.projectType ?? "").trim();
  const teamSize = String(body.teamSize ?? "").trim();
  const projectDuration = String(body.projectDuration ?? "").trim();

  if (projectName.length < 2 || projectName.length > 120) {
    throw new AIValidationError("Project Name must be between 2 and 120 characters.");
  }
  if (projectDescription.length < 10 || projectDescription.length > 3000) {
    throw new AIValidationError(
      "Project Description must be between 10 and 3000 characters."
    );
  }
  if (!PROJECT_TYPES.includes(projectType)) {
    throw new AIValidationError(
      `Project Type must be one of: ${PROJECT_TYPES.join(", ")}.`
    );
  }
  if (!teamSize || teamSize.length > 40) {
    throw new AIValidationError("Valid Team Size selection is required.");
  }
  if (!projectDuration || projectDuration.length > 60) {
    throw new AIValidationError("Valid Project Duration selection is required.");
  }

  return {
    projectName,
    projectDescription,
    projectType,
    teamSize,
    projectDuration,
  };
}

export function validateRegeneratePayload(body) {
  const project = validateGeneratePayload(body);
  const targetTask = body.targetTask;
  if (!targetTask || typeof targetTask !== "object") {
    throw new AIValidationError("targetTask object is required.");
  }

  const targetTitle = String(targetTask.title ?? "").trim();
  if (!targetTitle) {
    throw new AIValidationError("targetTask.title is required.");
  }

  const existingTitles = Array.isArray(body.existingTitles)
    ? body.existingTitles.map((t) => String(t).trim()).filter(Boolean).slice(0, 30)
    : [];

  const instruction = String(body.instruction ?? "").trim().slice(0, 400);

  return {
    ...project,
    targetTask: {
      title: targetTitle,
      description: String(targetTask.description ?? "").trim(),
      category: String(targetTask.category ?? "").trim(),
    },
    existingTitles,
    instruction,
  };
}

function getProviderConfig() {
  const geminiKey = process.env.GEMINI_API_KEY?.trim();
  const openaiKey = process.env.OPENAI_API_KEY?.trim() || process.env.AI_API_KEY?.trim();
  const preferred = process.env.AI_PROVIDER?.trim().toLowerCase();

  if ((preferred === "gemini" || !preferred) && geminiKey) {
    return {
      provider: "gemini",
      apiKey: geminiKey,
      model: process.env.AI_MODEL?.trim() || "gemini-2.5-flash",
    };
  }

  if (openaiKey) {
    return {
      provider: "openai",
      apiKey: openaiKey,
      baseUrl: (process.env.AI_BASE_URL?.trim() || "https://api.openai.com/v1").replace(
        /\/+$/,
        ""
      ),
      model: process.env.AI_MODEL?.trim() || "gpt-4o-mini",
    };
  }

  if (geminiKey) {
    return {
      provider: "gemini",
      apiKey: geminiKey,
      model: process.env.AI_MODEL?.trim() || "gemini-2.5-flash",
    };
  }

  throw new AIConfigError();
}

function extractJsonObject(rawText) {
  const trimmed = String(rawText ?? "").trim();
  if (!trimmed) {
    throw new AIUpstreamError("AI provider returned an empty response.");
  }

  const unfenced = trimmed
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();

  try {
    return JSON.parse(unfenced);
  } catch {
    const start = unfenced.indexOf("{");
    const end = unfenced.lastIndexOf("}");
    if (start !== -1 && end > start) {
      try {
        return JSON.parse(unfenced.slice(start, end + 1));
      } catch {
        // Fall through
      }
    }
    throw new AIUpstreamError("AI provider returned malformed JSON output.");
  }
}

function normalizePriority(raw) {
  const normalized = String(raw ?? "").trim().toLowerCase();
  if (normalized === "high") return "High";
  if (normalized === "low") return "Low";
  if (normalized === "medium" || VALID_PRIORITIES.has(raw)) return "Medium";
  return "Medium";
}

function normalizeDeadline(raw) {
  if (!raw || typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const dt = new Date(trimmed);
  if (Number.isNaN(dt.getTime())) return null;
  return dt.toISOString().slice(0, 10);
}

export function normalizeGeneratedTask(raw, idx, defaultListName = "To Do") {
  if (!raw || typeof raw !== "object") return null;

  const title = String(raw.title ?? "").trim().slice(0, 200);
  if (!title) return null;

  const description = String(raw.description ?? "").trim().slice(0, 1500);
  const priority = normalizePriority(raw.priority);
  const estimatedTime = String(raw.estimatedTime ?? "4 hours").trim().slice(0, 60) || "4 hours";
  const category = String(raw.category ?? "General").trim().slice(0, 60) || "General";
  const suggestedAssignee = raw.suggestedAssignee
    ? String(raw.suggestedAssignee).trim().slice(0, 120)
    : null;
  const suggestedDeadline = normalizeDeadline(raw.suggestedDeadline);

  const requiredSkills = Array.isArray(raw.requiredSkills)
    ? raw.requiredSkills.map((s) => String(s).trim()).filter(Boolean).slice(0, 8)
    : [];

  const dependencies = Array.isArray(raw.dependencies)
    ? raw.dependencies.map((d) => String(d).trim()).filter(Boolean).slice(0, 6)
    : [];

  const targetListName = String(raw.targetListName ?? defaultListName).trim() || defaultListName;

  return {
    tempId: `ai-task-${Date.now()}-${idx}-${Math.random().toString(36).slice(2, 7)}`,
    title,
    description,
    priority,
    estimatedTime,
    suggestedAssignee,
    category,
    suggestedDeadline,
    requiredSkills,
    dependencies,
    targetListName,
  };
}

function buildGeneratePrompt(input, { listNames, memberEmails }) {
  const todayIso = new Date().toISOString().slice(0, 10);
  const defaultList = listNames[0] || "To Do";

  return [
    "You are an expert technical project manager inside TeamFlow.",
    "Break down the user's project into 6 to 12 concrete, actionable Kanban tasks ordered logically from initial setup/planning through implementation, testing, and deployment.",
    "",
    `Today's date (UTC): ${todayIso}`,
    `Project Name: ${input.projectName}`,
    `Project Type: ${input.projectType}`,
    `Team Size: ${input.teamSize}`,
    `Project Duration: ${input.projectDuration}`,
    `Project Description: ${input.projectDescription}`,
    `Available Board Columns (Lists): ${listNames.join(", ") || "To Do, In Progress, Done"}`,
    `Available Team Members (optional emails for suggestedAssignee): ${memberEmails.join(", ") || "None"}`,
    "",
    "Return ONLY a JSON object with this exact shape:",
    "{",
    '  "tasks": [',
    "    {",
    '      "title": "Short imperative task title",',
    '      "description": "Clear acceptance criteria and technical implementation notes",',
    '      "priority": "High" | "Medium" | "Low",',
    '      "estimatedTime": "e.g. 6 hours or 2 days",',
    '      "suggestedAssignee": "matching member email or null",',
    '      "category": "e.g. Planning, Database, UI/UX, Auth, Backend, Frontend, Testing, DevOps, Marketing",',
    '      "suggestedDeadline": "YYYY-MM-DD within the project duration starting from today",',
    '      "requiredSkills": ["Skill 1", "Skill 2"],',
    '      "dependencies": ["Exact title of prerequisite task from earlier in this array, or empty"],',
    `      "targetListName": "${defaultList}"`,
    "    }",
    "  ]",
    "}",
  ].join("\n");
}

function buildRegeneratePrompt(input, { listNames, memberEmails }) {
  const todayIso = new Date().toISOString().slice(0, 10);
  const defaultList = listNames[0] || "To Do";

  return [
    "You are an expert technical project manager inside TeamFlow.",
    "Regenerate ONE single improved replacement task for this project, keeping it distinct from the other tasks.",
    "",
    `Today's date (UTC): ${todayIso}`,
    `Project Name: ${input.projectName}`,
    `Project Type: ${input.projectType}`,
    `Team Size: ${input.teamSize}`,
    `Project Duration: ${input.projectDuration}`,
    `Project Description: ${input.projectDescription}`,
    `Task to replace: "${input.targetTask.title}" (${input.targetTask.description || "no description"})`,
    input.instruction ? `User refinement instruction: ${input.instruction}` : "",
    `Other existing tasks in plan: ${input.existingTitles.join("; ") || "None"}`,
    `Available Board Columns: ${listNames.join(", ") || "To Do"}`,
    `Available Team Members: ${memberEmails.join(", ") || "None"}`,
    "",
    "Return ONLY a JSON object with this exact shape:",
    "{",
    '  "task": {',
    '    "title": "...",',
    '    "description": "...",',
    '    "priority": "High" | "Medium" | "Low",',
    '    "estimatedTime": "...",',
    '    "suggestedAssignee": "matching member email or null",',
    '    "category": "...",',
    '    "suggestedDeadline": "YYYY-MM-DD",',
    '    "requiredSkills": ["..."],',
    '    "dependencies": ["..."],',
    `    "targetListName": "${defaultList}"`,
    "  }",
    "}",
  ]
    .filter(Boolean)
    .join("\n");
}

async function callAIProvider(promptText) {
  const cfg = getProviderConfig();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), DEFAULT_TIMEOUT_MS);

  try {
    if (cfg.provider === "gemini") {
      const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
        cfg.model
      )}:generateContent`;

      const resp = await fetch(endpoint, {
        method: "POST",
        signal: controller.signal,
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": cfg.apiKey,
        },
        body: JSON.stringify({
          contents: [{ role: "user", parts: [{ text: promptText }] }],
          generationConfig: {
            temperature: 0.4,
            responseMimeType: "application/json",
          },
        }),
      });

      if (resp.status === 429) {
        throw new AIUpstreamError(
          "AI provider rate limit reached. Please wait a moment and try again.",
          429,
          "AI_RATE_LIMITED"
        );
      }

      if (!resp.ok) {
        throw new AIUpstreamError(
          `AI provider request failed with status ${resp.status}.`,
          502,
          "AI_PROVIDER_ERROR"
        );
      }

      const payload = await resp.json();
      const text = payload?.candidates?.[0]?.content?.parts?.[0]?.text;
      return extractJsonObject(text);
    }

    // OpenAI / OpenAI-compatible Chat Completions API
    const resp = await fetch(`${cfg.baseUrl}/chat/completions`, {
      method: "POST",
      signal: controller.signal,
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${cfg.apiKey}`,
      },
      body: JSON.stringify({
        model: cfg.model,
        temperature: 0.4,
        response_format: { type: "json_object" },
        messages: [
          {
            role: "system",
            content: "You generate structured JSON project plans for a Kanban task board.",
          },
          { role: "user", content: promptText },
        ],
      }),
    });

    if (resp.status === 429) {
      throw new AIUpstreamError(
        "AI provider rate limit reached. Please wait a moment and try again.",
        429,
        "AI_RATE_LIMITED"
      );
    }

    if (!resp.ok) {
      throw new AIUpstreamError(
        `AI provider request failed with status ${resp.status}.`,
        502,
        "AI_PROVIDER_ERROR"
      );
    }

    const payload = await resp.json();
    const text = payload?.choices?.[0]?.message?.content;
    return extractJsonObject(text);
  } catch (err) {
    if (err instanceof AIConfigError || err instanceof AIUpstreamError) {
      throw err;
    }
    if (err?.name === "AbortError") {
      throw new AIUpstreamError(
        "AI generation timed out. Please try again.",
        504,
        "AI_TIMEOUT"
      );
    }
    throw new AIUpstreamError(
      "Unable to reach AI provider service.",
      502,
      "AI_NETWORK_ERROR"
    );
  } finally {
    clearTimeout(timer);
  }
}

export async function generateProjectTasks(input, context) {
  const prompt = buildGeneratePrompt(input, context);
  const parsed = await callAIProvider(prompt);
  const defaultList = context.listNames[0] || "To Do";

  const rawTasks = Array.isArray(parsed?.tasks) ? parsed.tasks : [];
  const tasks = rawTasks
    .map((item, idx) => normalizeGeneratedTask(item, idx, defaultList))
    .filter(Boolean);

  if (tasks.length === 0) {
    throw new AIUpstreamError(
      "AI provider did not return any valid tasks.",
      502,
      "AI_EMPTY_OUTPUT"
    );
  }

  return tasks;
}

export async function regenerateSingleTask(input, context) {
  const prompt = buildRegeneratePrompt(input, context);
  const parsed = await callAIProvider(prompt);
  const defaultList = context.listNames[0] || "To Do";

  const rawTask = parsed?.task ?? (Array.isArray(parsed?.tasks) ? parsed.tasks[0] : null);
  const normalized = normalizeGeneratedTask(rawTask, 0, defaultList);

  if (!normalized) {
    throw new AIUpstreamError(
      "AI provider did not return a valid replacement task.",
      502,
      "AI_EMPTY_OUTPUT"
    );
  }

  return normalized;
}
