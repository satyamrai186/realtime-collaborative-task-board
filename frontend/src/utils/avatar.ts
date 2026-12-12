import { API_BASE_URL } from "../socket";

const PALETTE = [
  "#4f46e5",
  "#0284c7",
  "#059669",
  "#d97706",
  "#dc2626",
  "#7c3aed",
  "#db2777",
  "#0d9488",
];

export function getDisplayName(name?: string | null, email?: string | null): string {
  if (name && name.trim()) return name.trim();
  if (email && email.includes("@")) return email.split("@")[0];
  return email || "User";
}

export function getInitials(name?: string | null, email?: string | null): string {
  const display = getDisplayName(name, email);
  const parts = display.trim().split(/\s+/);
  if (parts.length >= 2) {
    return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
  }
  return display.slice(0, 2).toUpperCase() || "U";
}

export function getAvatarColor(avatarColor?: string | null, email = ""): string {
  if (avatarColor) return avatarColor;
  let hash = 0;
  for (let i = 0; i < email.length; i += 1) {
    hash = (hash * 31 + email.charCodeAt(i)) >>> 0;
  }
  return PALETTE[hash % PALETTE.length];
}

export function getAuthorizedFileUrl(fileId: string): string {
  const token = localStorage.getItem("auth_token") ?? "";
  return `${API_BASE_URL}/api/files/${fileId}?token=${encodeURIComponent(token)}`;
}

export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === "string" ? reader.result : "";
      resolve(result);
    };
    reader.onerror = () => reject(new Error("Failed reading file."));
    reader.readAsDataURL(file);
  });
}

export async function uploadWorkspaceFile(
  workspaceId: string,
  file: File
): Promise<{ fileId: string; fileName: string; mimeType: string; size: number }> {
  if (file.size > 5 * 1024 * 1024) {
    throw new Error("File size exceeds 5 MB limit.");
  }
  const contentBase64 = await readFileAsBase64(file);
  const token = localStorage.getItem("auth_token") ?? "";
  const resp = await fetch(`${API_BASE_URL}/api/workspaces/${workspaceId}/files`, {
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
  });
  const data = await resp.json();
  if (!resp.ok) {
    throw new Error(data.error ?? "Upload failed.");
  }
  return data;
}
