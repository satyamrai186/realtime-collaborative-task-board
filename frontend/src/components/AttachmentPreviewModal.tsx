import { useEffect, useState } from "react";
import type { CardAttachment } from "../types/board";
import {
  downloadTaskAttachment,
  fetchAttachmentBlob,
} from "../utils/attachmentsApi";
import { formatFileSize, getDisplayName } from "../utils/avatar";

interface AttachmentPreviewModalProps {
  attachment: CardAttachment | null;
  onClose: () => void;
}

const MIN_ZOOM = 50;
const MAX_ZOOM = 250;
const ZOOM_STEP = 25;

export function AttachmentPreviewModal({
  attachment,
  onClose,
}: AttachmentPreviewModalProps) {
  const [blobUrl, setBlobUrl] = useState<string | null>(null);
  const [textContent, setTextContent] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [downloading, setDownloading] = useState(false);
  const [zoom, setZoom] = useState(100);

  useEffect(() => {
    if (!attachment) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation?.();
        onClose();
      }
    };
    document.addEventListener("keydown", handleKey, true);
    return () => document.removeEventListener("keydown", handleKey, true);
  }, [attachment, onClose]);

  useEffect(() => {
    setZoom(100);
    setBlobUrl(null);
    setTextContent(null);
    setError(null);

    if (!attachment || !attachment.previewSupported) {
      setLoading(false);
      return;
    }

    const controller = new AbortController();
    let createdObjectUrl: string | null = null;
    setLoading(true);

    fetchAttachmentBlob(attachment.id, "inline", controller.signal)
      .then(async ({ blob }) => {
        if (controller.signal.aborted) return;

        if (attachment.fileType === "text") {
          const text = await blob.text();
          if (!controller.signal.aborted) {
            setTextContent(text);
          }
          return;
        }

        const typedBlob =
          attachment.fileType === "pdf" && blob.type !== "application/pdf"
            ? new Blob([blob], { type: "application/pdf" })
            : blob;

        createdObjectUrl = URL.createObjectURL(typedBlob);
        if (!controller.signal.aborted) {
          setBlobUrl(createdObjectUrl);
        } else {
          URL.revokeObjectURL(createdObjectUrl);
        }
      })
      .catch((err) => {
        if (controller.signal.aborted) return;
        setError(
          err instanceof Error ? err.message : "Failed to load file preview."
        );
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setLoading(false);
        }
      });

    return () => {
      controller.abort();
      if (createdObjectUrl) {
        URL.revokeObjectURL(createdObjectUrl);
      }
    };
  }, [attachment]);

  if (!attachment) return null;

  const handleDownload = async () => {
    setDownloading(true);
    setError(null);
    try {
      await downloadTaskAttachment(attachment);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to download file.");
    } finally {
      setDownloading(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center bg-black/80 p-3 backdrop-blur-xs sm:p-6"
      onClick={onClose}
    >
      <div
        className="flex max-h-[92vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-slate-700 bg-slate-900 text-slate-100 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 px-4 py-3 sm:px-5">
          <div className="min-w-0 flex-1">
            <h3
              className="truncate text-sm font-semibold text-white sm:text-base"
              title={attachment.originalFileName}
            >
              {attachment.originalFileName}
            </h3>
            <p className="mt-0.5 text-[11px] text-slate-400">
              {attachment.fileType.toUpperCase()} · {formatFileSize(attachment.fileSize)} · Uploaded by{" "}
              {getDisplayName(attachment.uploadedByName, attachment.uploadedByEmail)} ·{" "}
              {new Date(attachment.createdAt).toLocaleString()}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {attachment.fileType === "image" && attachment.previewSupported && (
              <div className="flex items-center rounded-lg border border-slate-700 bg-slate-800 px-1 py-0.5 text-xs">
                <button
                  type="button"
                  disabled={zoom <= MIN_ZOOM}
                  onClick={() => setZoom((z) => Math.max(MIN_ZOOM, z - ZOOM_STEP))}
                  className="rounded px-2 py-1 text-slate-300 hover:bg-slate-700 disabled:opacity-40"
                  title="Zoom out"
                >
                  −
                </button>
                <button
                  type="button"
                  onClick={() => setZoom(100)}
                  className="px-2 py-1 font-medium text-slate-200 hover:text-white"
                  title="Reset zoom to 100%"
                >
                  {zoom}%
                </button>
                <button
                  type="button"
                  disabled={zoom >= MAX_ZOOM}
                  onClick={() => setZoom((z) => Math.min(MAX_ZOOM, z + ZOOM_STEP))}
                  className="rounded px-2 py-1 text-slate-300 hover:bg-slate-700 disabled:opacity-40"
                  title="Zoom in"
                >
                  +
                </button>
              </div>
            )}

            <button
              type="button"
              disabled={downloading}
              onClick={() => void handleDownload()}
              className="rounded-lg bg-sky-600 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-sky-500 disabled:opacity-60"
            >
              {downloading ? "Downloading..." : "Download"}
            </button>

            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-slate-700 px-2.5 py-1.5 text-xs text-slate-300 hover:bg-slate-800 hover:text-white"
              aria-label="Close preview"
            >
              ✕
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="kanban-scroll flex min-h-[280px] flex-1 items-center justify-center overflow-auto bg-slate-950/70 p-4">
          {loading ? (
            <div className="flex flex-col items-center gap-2 text-xs text-slate-400">
              <div className="h-7 w-7 animate-spin rounded-full border-2 border-slate-700 border-t-sky-400" />
              <span>Loading preview...</span>
            </div>
          ) : error ? (
            <div className="max-w-md rounded-xl border border-rose-500/30 bg-rose-950/40 p-5 text-center">
              <p className="text-sm font-medium text-rose-200">{error}</p>
              <button
                type="button"
                onClick={() => void handleDownload()}
                className="mt-3 rounded-lg bg-slate-800 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-700"
              >
                Try Direct Download
              </button>
            </div>
          ) : !attachment.previewSupported ? (
            <div className="max-w-md rounded-xl border border-slate-800 bg-slate-900/90 p-6 text-center shadow-lg">
              <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-xl bg-slate-800 text-xl font-bold text-sky-300">
                {attachment.fileType === "doc"
                  ? "DOC"
                  : attachment.fileType === "excel"
                  ? "XLS"
                  : "PPT"}
              </div>
              <h4 className="text-sm font-semibold text-white">
                In-browser preview is not available for this format
              </h4>
              <p className="mt-1.5 text-xs leading-relaxed text-slate-400">
                Browser sandboxes cannot reliably render Word, Excel, or PowerPoint files
                without conversion. Download{" "}
                <span className="font-medium text-slate-200">
                  {attachment.originalFileName}
                </span>{" "}
                ({formatFileSize(attachment.fileSize)}) to view it in its native application.
              </p>
              <button
                type="button"
                disabled={downloading}
                onClick={() => void handleDownload()}
                className="mt-4 rounded-lg bg-sky-600 px-4 py-2 text-xs font-semibold text-white hover:bg-sky-500 disabled:opacity-60"
              >
                {downloading ? "Downloading..." : "Download File"}
              </button>
            </div>
          ) : attachment.fileType === "image" && blobUrl ? (
            <div className="flex max-h-[75vh] w-full items-center justify-center overflow-auto">
              <img
                src={blobUrl}
                alt={attachment.originalFileName}
                style={{
                  width: zoom === 100 ? "auto" : `${zoom}%`,
                  maxWidth: zoom === 100 ? "100%" : "none",
                }}
                className="max-h-[72vh] rounded-lg object-contain shadow-lg transition-all duration-150"
              />
            </div>
          ) : attachment.fileType === "pdf" && blobUrl ? (
            <iframe
              src={`${blobUrl}#toolbar=1`}
              title={attachment.originalFileName}
              className="h-[72vh] w-full rounded-lg border border-slate-800 bg-white"
            />
          ) : attachment.fileType === "text" && textContent !== null ? (
            <pre className="max-h-[72vh] w-full overflow-auto rounded-xl border border-slate-800 bg-slate-900 p-4 font-mono text-xs leading-relaxed whitespace-pre-wrap text-slate-200">
              {textContent || "(Empty text file)"}
            </pre>
          ) : null}
        </div>
      </div>
    </div>
  );
}
