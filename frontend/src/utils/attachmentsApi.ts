import { API_BASE_URL } from "../socket";
import type { Card, CardAttachment } from "../types/board";

export const ALLOWED_ATTACHMENT_EXTENSIONS = [
  ".pdf",
  ".jpg",
  ".jpeg",
  ".png",
  ".webp",
  ".doc",
  ".docx",
  ".txt",
  ".xls",
  ".xlsx",
  ".ppt",
  ".pptx",
] as const;

export const ACCEPT_ATTACHMENT_ATTR = ALLOWED_ATTACHMENT_EXTENSIONS.join(",");

export const MAX_ATTACHMENT_SIZE_MB = 10;
export const MAX_ATTACHMENT_SIZE_BYTES = MAX_ATTACHMENT_SIZE_MB * 1024 * 1024;

export function validateClientAttachmentFile(file: File): string | null {
  const name = file.name || "";
  const dotIdx = name.lastIndexOf(".");
  const ext = dotIdx >= 0 ? name.slice(dotIdx).toLowerCase() : "";

  if (!ALLOWED_ATTACHMENT_EXTENSIONS.includes(ext as (typeof ALLOWED_ATTACHMENT_EXTENSIONS)[number])) {
    return `"${name}" is not a supported file format.`;
  }

  if (file.size <= 0) {
    return `"${name}" is empty (0 bytes).`;
  }

  if (file.size > MAX_ATTACHMENT_SIZE_BYTES) {
    return `"${name}" exceeds the ${MAX_ATTACHMENT_SIZE_MB} MB file size limit.`;
  }

  return null;
}

export function getAttachmentUrl(
  attachmentId: string,
  mode: "attachment" | "inline" = "attachment"
): string {
  const token = localStorage.getItem("auth_token") ?? "";
  return `${API_BASE_URL}/api/attachments/${encodeURIComponent(
    attachmentId
  )}/download?mode=${mode}&token=${encodeURIComponent(token)}`;
}

export async function listTaskAttachments(cardId: string): Promise<CardAttachment[]> {
  const token = localStorage.getItem("auth_token") ?? "";
  const resp = await fetch(
    `${API_BASE_URL}/api/cards/${encodeURIComponent(cardId)}/attachments`,
    {
      headers: { Authorization: `Bearer ${token}` },
    }
  );
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    throw new Error(data.error ?? "Failed to load task attachments.");
  }
  return Array.isArray(data.attachments) ? data.attachments : [];
}

export interface UploadAttachmentsProgress {
  loaded: number;
  total: number;
  percent: number;
}

export interface UploadAttachmentsResult {
  attachments: CardAttachment[];
  card?: Card;
  existingAttachments?: CardAttachment[];
}

export function uploadTaskAttachmentsWithProgress(params: {
  cardId: string;
  files: File[];
  onProgress: (progress: UploadAttachmentsProgress) => void;
  onRegisterAbort: (abortFn: () => void) => void;
}): Promise<UploadAttachmentsResult> {
  const { cardId, files, onProgress, onRegisterAbort } = params;
  const token = localStorage.getItem("auth_token") ?? "";

  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open(
      "POST",
      `${API_BASE_URL}/api/cards/${encodeURIComponent(cardId)}/attachments`,
      true
    );
    xhr.setRequestHeader("Authorization", `Bearer ${token}`);

    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable && event.total > 0) {
        const percent = Math.min(100, Math.round((event.loaded / event.total) * 100));
        onProgress({ loaded: event.loaded, total: event.total, percent });
      }
    };

    xhr.onabort = () => {
      const err = new Error("Upload cancelled.");
      err.name = "AbortError";
      reject(err);
    };

    xhr.onerror = () => {
      reject(new Error("Network error occurred during upload."));
    };

    xhr.onload = () => {
      let data: Record<string, unknown> = {};
      try {
        data = xhr.responseText ? JSON.parse(xhr.responseText) : {};
      } catch {
        data = {};
      }

      if (xhr.status >= 200 && xhr.status < 300) {
        onProgress({ loaded: 1, total: 1, percent: 100 });
        resolve({
          attachments: Array.isArray(data.attachments)
            ? (data.attachments as CardAttachment[])
            : [],
          card: data.card as Card | undefined,
          existingAttachments: Array.isArray(data.existingAttachments)
            ? (data.existingAttachments as CardAttachment[])
            : undefined,
        });
        return;
      }

      const errorMessage =
        typeof data.error === "string"
          ? data.error
          : `Upload failed with status ${xhr.status}.`;
      reject(new Error(errorMessage));
    };

    const formData = new FormData();
    for (const file of files) {
      formData.append("files", file);
    }

    onRegisterAbort(() => xhr.abort());
    xhr.send(formData);
  });
}

export async function fetchAttachmentBlob(
  attachmentId: string,
  mode: "inline" | "attachment" = "inline",
  signal?: AbortSignal
): Promise<{ blob: Blob; contentType: string; fileName: string | null }> {
  const token = localStorage.getItem("auth_token") ?? "";
  const resp = await fetch(
    `${API_BASE_URL}/api/attachments/${encodeURIComponent(
      attachmentId
    )}/download?mode=${mode}`,
    {
      headers: { Authorization: `Bearer ${token}` },
      signal,
    }
  );

  if (!resp.ok) {
    let message = `Failed to load file (${resp.status})`;
    try {
      const payload = await resp.json();
      if (payload?.error) message = payload.error;
    } catch {
      // Ignore non-JSON error body
    }
    throw new Error(message);
  }

  const blob = await resp.blob();
  const contentType = resp.headers.get("Content-Type") || blob.type || "";
  const disposition = resp.headers.get("Content-Disposition") || "";

  let fileName: string | null = null;
  const starMatch = disposition.match(/filename\*=UTF-8''([^;]+)/i);
  if (starMatch?.[1]) {
    try {
      fileName = decodeURIComponent(starMatch[1]);
    } catch {
      fileName = starMatch[1];
    }
  } else {
    const plainMatch = disposition.match(/filename="([^"]+)"/i);
    if (plainMatch?.[1]) {
      fileName = plainMatch[1];
    }
  }

  return { blob, contentType, fileName };
}

export async function downloadTaskAttachment(
  attachment: Pick<CardAttachment, "id" | "originalFileName">
): Promise<void> {
  const { blob, fileName } = await fetchAttachmentBlob(attachment.id, "attachment");
  const blobUrl = URL.createObjectURL(blob);
  try {
    const link = document.createElement("a");
    link.href = blobUrl;
    link.download = attachment.originalFileName || fileName || "download";
    link.rel = "noopener noreferrer";
    document.body.appendChild(link);
    link.click();
    link.remove();
  } finally {
    window.setTimeout(() => URL.revokeObjectURL(blobUrl), 2500);
  }
}

export async function deleteTaskAttachment(
  attachmentId: string
): Promise<{ deletedId: string; card?: Card; attachments?: CardAttachment[] }> {
  const token = localStorage.getItem("auth_token") ?? "";
  const resp = await fetch(
    `${API_BASE_URL}/api/attachments/${encodeURIComponent(attachmentId)}`,
    {
      method: "DELETE",
      headers: { Authorization: `Bearer ${token}` },
    }
  );
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    throw new Error(data.error ?? "Failed to delete attachment.");
  }
  return {
    deletedId: data.deletedAttachmentId ?? data.deletedId ?? attachmentId,
    card: data.card as Card | undefined,
    attachments: Array.isArray(data.attachments)
      ? (data.attachments as CardAttachment[])
      : undefined,
  };
}
