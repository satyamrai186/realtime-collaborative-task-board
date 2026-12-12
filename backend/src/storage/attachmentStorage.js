import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_UPLOAD_DIR = path.resolve(MODULE_DIR, "../../uploads/attachments");

export function getMaxAttachmentBytes() {
  const mb = Number(process.env.MAX_ATTACHMENT_SIZE_MB || 10);
  if (!Number.isFinite(mb) || mb <= 0) return 10 * 1024 * 1024;
  return Math.floor(mb * 1024 * 1024);
}

export function getUploadStorageDir() {
  const configured = process.env.UPLOAD_STORAGE_DIR?.trim();
  return configured ? path.resolve(configured) : DEFAULT_UPLOAD_DIR;
}

const EXTENSION_RULES = {
  ".pdf": {
    fileType: "pdf",
    canonicalMime: "application/pdf",
    allowedMimes: new Set(["application/pdf", "application/octet-stream"]),
    checkBytes: (buf) => buf.length >= 5 && buf.subarray(0, 5).toString("ascii") === "%PDF-",
  },
  ".jpg": {
    fileType: "image",
    canonicalMime: "image/jpeg",
    allowedMimes: new Set(["image/jpeg", "image/jpg", "image/pjpeg", "application/octet-stream"]),
    checkBytes: (buf) => buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff,
  },
  ".jpeg": {
    fileType: "image",
    canonicalMime: "image/jpeg",
    allowedMimes: new Set(["image/jpeg", "image/jpg", "image/pjpeg", "application/octet-stream"]),
    checkBytes: (buf) => buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff,
  },
  ".png": {
    fileType: "image",
    canonicalMime: "image/png",
    allowedMimes: new Set(["image/png", "application/octet-stream"]),
    checkBytes: (buf) =>
      buf.length >= 8 &&
      buf[0] === 0x89 &&
      buf[1] === 0x50 &&
      buf[2] === 0x4e &&
      buf[3] === 0x47 &&
      buf[4] === 0x0d &&
      buf[5] === 0x0a &&
      buf[6] === 0x1a &&
      buf[7] === 0x0a,
  },
  ".webp": {
    fileType: "image",
    canonicalMime: "image/webp",
    allowedMimes: new Set(["image/webp", "application/octet-stream"]),
    checkBytes: (buf) =>
      buf.length >= 12 &&
      buf.subarray(0, 4).toString("ascii") === "RIFF" &&
      buf.subarray(8, 12).toString("ascii") === "WEBP",
  },
  ".doc": {
    fileType: "doc",
    canonicalMime: "application/msword",
    allowedMimes: new Set(["application/msword", "application/octet-stream"]),
    checkBytes: hasOle2Signature,
  },
  ".docx": {
    fileType: "doc",
    canonicalMime:
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    allowedMimes: new Set([
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      "application/zip",
      "application/octet-stream",
    ]),
    checkBytes: hasZipSignature,
  },
  ".xls": {
    fileType: "excel",
    canonicalMime: "application/vnd.ms-excel",
    allowedMimes: new Set(["application/vnd.ms-excel", "application/octet-stream"]),
    checkBytes: hasOle2Signature,
  },
  ".xlsx": {
    fileType: "excel",
    canonicalMime:
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    allowedMimes: new Set([
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "application/zip",
      "application/octet-stream",
    ]),
    checkBytes: hasZipSignature,
  },
  ".ppt": {
    fileType: "powerpoint",
    canonicalMime: "application/vnd.ms-powerpoint",
    allowedMimes: new Set(["application/vnd.ms-powerpoint", "application/octet-stream"]),
    checkBytes: hasOle2Signature,
  },
  ".pptx": {
    fileType: "powerpoint",
    canonicalMime:
      "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    allowedMimes: new Set([
      "application/vnd.openxmlformats-officedocument.presentationml.presentation",
      "application/zip",
      "application/octet-stream",
    ]),
    checkBytes: hasZipSignature,
  },
  ".txt": {
    fileType: "text",
    canonicalMime: "text/plain",
    allowedMimes: new Set(["text/plain", "application/octet-stream"]),
    checkBytes: isSafePlainText,
  },
};

function hasZipSignature(buf) {
  return (
    buf.length >= 4 &&
    buf[0] === 0x50 &&
    buf[1] === 0x4b &&
    ((buf[2] === 0x03 && buf[3] === 0x04) || (buf[2] === 0x05 && buf[3] === 0x06))
  );
}

function hasOle2Signature(buf) {
  return (
    buf.length >= 8 &&
    buf[0] === 0xd0 &&
    buf[1] === 0xcf &&
    buf[2] === 0x11 &&
    buf[3] === 0xe0 &&
    buf[4] === 0xa1 &&
    buf[5] === 0xb1 &&
    buf[6] === 0x1a &&
    buf[7] === 0xe1
  );
}

function isSafePlainText(buf) {
  if (buf.length === 0) return false;
  // Reject Windows PE ("MZ"), ELF, shebang scripts, or binary null bytes
  if (buf.length >= 2 && buf[0] === 0x4d && buf[1] === 0x5a) return false;
  if (buf.length >= 4 && buf[0] === 0x7f && buf.subarray(1, 4).toString("ascii") === "ELF") {
    return false;
  }
  for (let i = 0; i < Math.min(buf.length, 8192); i += 1) {
    const b = buf[i];
    if (b === 0x00) return false;
  }
  return true;
}

export function sanitizeDisplayFileName(rawName) {
  const base = path.basename(String(rawName ?? "attachment")).replace(/[\r\n<>:"/\\|?*\x00-\x1f]/g, "_").trim();
  return (base || "attachment").slice(0, 140);
}

export function validateAttachmentUpload({ originalName, declaredMimeType, buffer }) {
  const safeName = sanitizeDisplayFileName(originalName);
  const ext = path.extname(safeName).toLowerCase();
  const rule = EXTENSION_RULES[ext];

  if (!rule) {
    const err = new Error(
      `Unsupported file extension "${ext || "unknown"}". Allowed formats: .pdf, .jpg, .jpeg, .png, .webp, .doc, .docx, .txt, .xls, .xlsx, .ppt, .pptx.`
    );
    err.statusCode = 400;
    throw err;
  }

  if (!buffer || !Buffer.isBuffer(buffer) || buffer.length === 0) {
    const err = new Error(`File "${safeName}" is empty.`);
    err.statusCode = 400;
    throw err;
  }

  const maxBytes = getMaxAttachmentBytes();
  if (buffer.length > maxBytes) {
    const maxMb = (maxBytes / (1024 * 1024)).toFixed(0);
    const err = new Error(`File "${safeName}" exceeds the ${maxMb} MB limit.`);
    err.statusCode = 413;
    throw err;
  }

  const normalizedDeclared = String(declaredMimeType ?? "").split(";")[0].trim().toLowerCase();
  if (normalizedDeclared && !rule.allowedMimes.has(normalizedDeclared)) {
    const err = new Error(
      `Invalid MIME type "${normalizedDeclared}" for file "${safeName}".`
    );
    err.statusCode = 400;
    throw err;
  }

  if (!rule.checkBytes(buffer)) {
    const err = new Error(
      `File content signature of "${safeName}" does not match ${ext} format.`
    );
    err.statusCode = 400;
    throw err;
  }

  return {
    originalFileName: safeName,
    extension: ext,
    fileType: rule.fileType,
    mimeType: rule.canonicalMime,
    fileSize: buffer.length,
  };
}

export function resolveSafeStoragePath(storageKey) {
  const baseDir = getUploadStorageDir();
  const cleanKey = path.basename(String(storageKey ?? "").trim());
  if (!cleanKey || cleanKey !== String(storageKey ?? "").trim() || cleanKey.includes("..")) {
    throw new Error("Invalid storage key.");
  }
  const fullPath = path.resolve(baseDir, cleanKey);
  if (!fullPath.startsWith(baseDir + path.sep)) {
    throw new Error("Path traversal attempt detected.");
  }
  return fullPath;
}

export async function saveAttachmentBufferToDisk({ buffer, extension }) {
  const baseDir = getUploadStorageDir();
  await fsp.mkdir(baseDir, { recursive: true });
  const storedFileName = `${crypto.randomUUID()}${extension}`;
  const fullPath = resolveSafeStoragePath(storedFileName);
  await fsp.writeFile(fullPath, buffer);
  return {
    storedFileName,
    storagePath: storedFileName,
  };
}

export async function attachmentExistsOnDisk(storageKey) {
  try {
    const fullPath = resolveSafeStoragePath(storageKey);
    await fsp.access(fullPath, fs.constants.R_OK);
    return fullPath;
  } catch {
    return null;
  }
}

export async function deleteAttachmentFromDisk(storageKey) {
  try {
    const fullPath = resolveSafeStoragePath(storageKey);
    await fsp.unlink(fullPath);
  } catch (err) {
    if (err?.code !== "ENOENT") {
      console.error("[AttachmentStorage] Failed removing file:", err);
    }
  }
}
