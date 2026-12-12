import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type DragEvent,
} from "react";
import type { Card, CardAttachment, TaskAttachmentFileType } from "../types/board";
import {
  ACCEPT_ATTACHMENT_ATTR,
  MAX_ATTACHMENT_SIZE_MB,
  deleteTaskAttachment,
  downloadTaskAttachment,
  fetchAttachmentBlob,
  listTaskAttachments,
  uploadTaskAttachmentsWithProgress,
  validateClientAttachmentFile,
} from "../utils/attachmentsApi";
import {
  formatFileSize,
  getAvatarColor,
  getDisplayName,
  getInitials,
} from "../utils/avatar";
import { AttachmentPreviewModal } from "./AttachmentPreviewModal";

interface TaskAttachmentsSectionProps {
  cardId: string;
  attachments: CardAttachment[];
  isReadOnly: boolean;
  onCardUpdated: (card: Card) => void;
  onAttachmentsSynced: (attachments: CardAttachment[]) => void;
}

function getFileTypeBadge(fileType: TaskAttachmentFileType): {
  label: string;
  className: string;
} {
  switch (fileType) {
    case "pdf":
      return { label: "PDF", className: "bg-rose-500/20 text-rose-300 border-rose-500/30" };
    case "image":
      return { label: "IMG", className: "bg-emerald-500/20 text-emerald-300 border-emerald-500/30" };
    case "doc":
      return { label: "DOC", className: "bg-sky-500/20 text-sky-300 border-sky-500/30" };
    case "excel":
      return { label: "XLS", className: "bg-green-500/20 text-green-300 border-green-500/30" };
    case "powerpoint":
      return { label: "PPT", className: "bg-amber-500/20 text-amber-300 border-amber-500/30" };
    case "text":
    default:
      return { label: "TXT", className: "bg-slate-600/40 text-slate-200 border-slate-500/40" };
  }
}

function AttachmentThumbnail({
  attachment,
}: {
  attachment: CardAttachment;
}) {
  const [thumbUrl, setThumbUrl] = useState<string | null>(null);
  const badge = getFileTypeBadge(attachment.fileType);

  useEffect(() => {
    if (attachment.fileType !== "image") {
      setThumbUrl(null);
      return;
    }

    const controller = new AbortController();
    let createdUrl: string | null = null;

    fetchAttachmentBlob(attachment.id, "inline", controller.signal)
      .then(({ blob }) => {
        if (controller.signal.aborted) return;
        createdUrl = URL.createObjectURL(blob);
        setThumbUrl(createdUrl);
      })
      .catch(() => {
        if (!controller.signal.aborted) setThumbUrl(null);
      });

    return () => {
      controller.abort();
      if (createdUrl) URL.revokeObjectURL(createdUrl);
    };
  }, [attachment.id, attachment.fileType]);

  if (attachment.fileType === "image" && thumbUrl) {
    return (
      <img
        src={thumbUrl}
        alt={attachment.originalFileName}
        className="h-10 w-10 shrink-0 rounded-lg border border-slate-700 object-cover"
      />
    );
  }

  return (
    <div
      className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border text-[10px] font-bold tracking-wide ${badge.className}`}
    >
      {badge.label}
    </div>
  );
}

export function TaskAttachmentsSection({
  cardId,
  attachments,
  isReadOnly,
  onCardUpdated,
  onAttachmentsSynced,
}: TaskAttachmentsSectionProps) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const abortUploadRef = useRef<(() => void) | null>(null);

  const [loadingList, setLoadingList] = useState(false);
  const [isDraggingOver, setIsDraggingOver] = useState(false);
  const [isUploading, setIsUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(0);
  const [uploadingFileNames, setUploadingFileNames] = useState<string[]>([]);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  const [previewAttachment, setPreviewAttachment] =
    useState<CardAttachment | null>(null);
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const [confirmDeleteTarget, setConfirmDeleteTarget] =
    useState<CardAttachment | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const onAttachmentsSyncedRef = useRef(onAttachmentsSynced);
  onAttachmentsSyncedRef.current = onAttachmentsSynced;

  // Sync latest attachments list cleanly when the modal opens or card switches
  useEffect(() => {
    let active = true;
    setLoadingList(true);
    listTaskAttachments(cardId)
      .then((fresh) => {
        if (active) {
          onAttachmentsSyncedRef.current(fresh);
        }
      })
      .catch(() => {
        // Keep existing card.attachments hydrated from board load if offline/transient error
      })
      .finally(() => {
        if (active) setLoadingList(false);
      });

    return () => {
      active = false;
    };
  }, [cardId]);

  useEffect(() => {
    if (!successMessage) return;
    const timer = window.setTimeout(() => setSuccessMessage(null), 4000);
    return () => window.clearTimeout(timer);
  }, [successMessage]);

  const handleFilesSelected = useCallback(
    async (fileList: FileList | File[]) => {
      if (isReadOnly || isUploading) return;
      const incoming = Array.from(fileList);
      if (incoming.length === 0) return;

      setErrorMessage(null);
      setSuccessMessage(null);

      const validationErrors: string[] = [];
      const validFiles: File[] = [];
      for (const file of incoming) {
        const err = validateClientAttachmentFile(file);
        if (err) {
          validationErrors.push(err);
        } else {
          validFiles.push(file);
        }
      }

      if (validFiles.length === 0) {
        setErrorMessage(validationErrors.join(" "));
        return;
      }

      setIsUploading(true);
      setUploadProgress(0);
      setUploadingFileNames(validFiles.map((f) => f.name));

      try {
        const result = await uploadTaskAttachmentsWithProgress({
          cardId,
          files: validFiles,
          onProgress: ({ percent }) => setUploadProgress(percent),
          onRegisterAbort: (abortFn) => {
            abortUploadRef.current = abortFn;
          },
        });

        if (result.card) {
          onCardUpdated(result.card);
        } else if (result.existingAttachments) {
          onAttachmentsSynced(result.existingAttachments);
        }

        const count = result.attachments.length || validFiles.length;
        setSuccessMessage(
          count === 1
            ? `Uploaded "${validFiles[0].name}".`
            : `Uploaded ${count} files successfully.`
        );
        if (validationErrors.length > 0) {
          setErrorMessage(`Skipped invalid file(s): ${validationErrors.join(" ")}`);
        }
      } catch (err) {
        if (err instanceof Error && err.name === "AbortError") {
          setErrorMessage("Upload cancelled.");
        } else {
          setErrorMessage(
            err instanceof Error ? err.message : "Failed to upload attachments."
          );
        }
      } finally {
        abortUploadRef.current = null;
        setIsUploading(false);
        setUploadProgress(0);
        setUploadingFileNames([]);
      }
    },
    [cardId, isReadOnly, isUploading, onAttachmentsSynced, onCardUpdated]
  );

  const handleFileInputChange = (e: ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (files && files.length > 0) {
      void handleFilesSelected(files);
    }
    e.target.value = "";
  };

  const handleDragOver = (e: DragEvent<HTMLDivElement>) => {
    if (isReadOnly || isUploading) return;
    e.preventDefault();
    e.stopPropagation();
    if (!isDraggingOver) setIsDraggingOver(true);
  };

  const handleDragLeave = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDraggingOver(false);
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    if (isReadOnly || isUploading) return;
    e.preventDefault();
    e.stopPropagation();
    setIsDraggingOver(false);
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      void handleFilesSelected(e.dataTransfer.files);
    }
  };

  const handleDownload = async (attachment: CardAttachment) => {
    setErrorMessage(null);
    setDownloadingId(attachment.id);
    try {
      await downloadTaskAttachment(attachment);
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : "Failed to download file."
      );
    } finally {
      setDownloadingId(null);
    }
  };

  const handleConfirmDelete = async () => {
    if (!confirmDeleteTarget || isReadOnly || deletingId) return;
    const target = confirmDeleteTarget;
    setDeletingId(target.id);
    setErrorMessage(null);
    setSuccessMessage(null);
    try {
      const res = await deleteTaskAttachment(target.id);
      if (res.card) {
        onCardUpdated(res.card);
      } else if (res.attachments) {
        onAttachmentsSynced(res.attachments);
      } else {
        onAttachmentsSynced(attachments.filter((a) => a.id !== target.id));
      }
      if (previewAttachment?.id === target.id) {
        setPreviewAttachment(null);
      }
      setConfirmDeleteTarget(null);
      setSuccessMessage(`Deleted "${target.originalFileName}".`);
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : "Failed to delete attachment."
      );
    } finally {
      setDeletingId(null);
    }
  };

  return (
    <section className="mb-5">
      <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-400">
          Attachments ({attachments.length})
        </h3>
        {!isReadOnly && (
          <>
            <input
              ref={fileInputRef}
              type="file"
              multiple
              accept={ACCEPT_ATTACHMENT_ATTR}
              onChange={handleFileInputChange}
              className="hidden"
            />
            <button
              type="button"
              disabled={isUploading}
              onClick={() => fileInputRef.current?.click()}
              className="rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-semibold text-sky-300 transition hover:bg-slate-700 disabled:opacity-50"
            >
              {isUploading ? `Uploading (${uploadProgress}%)...` : "+ Upload File"}
            </button>
          </>
        )}
      </div>

      {/* Drag & Drop Area */}
      {!isReadOnly && (
        <div
          onDragOver={handleDragOver}
          onDragLeave={handleDragLeave}
          onDrop={handleDrop}
          onClick={() => {
            if (!isUploading) fileInputRef.current?.click();
          }}
          role="button"
          tabIndex={0}
          onKeyDown={(e) => {
            if ((e.key === "Enter" || e.key === " ") && !isUploading) {
              e.preventDefault();
              fileInputRef.current?.click();
            }
          }}
          className={`mb-3 flex cursor-pointer flex-col items-center justify-center rounded-xl border border-dashed px-4 py-3 text-center transition ${
            isDraggingOver
              ? "border-sky-400 bg-sky-500/10 text-sky-200"
              : "border-slate-700 bg-slate-800/40 text-slate-400 hover:border-slate-500 hover:bg-slate-800/70"
          }`}
        >
          <p className="text-xs font-medium text-slate-200">
            {isDraggingOver
              ? "Drop files here to attach them"
              : "Drag & drop files here, or click to browse multiple files"}
          </p>
          <p className="mt-0.5 text-[11px] text-slate-400">
            PDF, Images (JPG/PNG/WEBP), DOC/DOCX, TXT, Excel, PowerPoint · Max{" "}
            {MAX_ATTACHMENT_SIZE_MB} MB per file
          </p>
        </div>
      )}

      {/* Upload Progress Indicator */}
      {isUploading && (
        <div className="mb-3 rounded-xl border border-sky-500/30 bg-sky-950/30 p-3">
          <div className="mb-1.5 flex items-center justify-between gap-2 text-xs">
            <span className="truncate font-medium text-sky-200">
              Uploading{" "}
              {uploadingFileNames.length === 1
                ? uploadingFileNames[0]
                : `${uploadingFileNames.length} files`}
              ...
            </span>
            <div className="flex items-center gap-2.5 shrink-0">
              <span className="font-semibold text-sky-300">{uploadProgress}%</span>
              <button
                type="button"
                onClick={() => abortUploadRef.current?.()}
                className="rounded border border-rose-500/40 bg-rose-500/10 px-2 py-0.5 text-[11px] font-medium text-rose-300 hover:bg-rose-500/20"
              >
                Cancel
              </button>
            </div>
          </div>
          <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-800">
            <div
              className="h-full rounded-full bg-sky-500 transition-all duration-150"
              style={{ width: `${uploadProgress}%` }}
            />
          </div>
        </div>
      )}

      {/* Alerts */}
      {errorMessage && (
        <div className="mb-3 rounded-lg border border-rose-500/30 bg-rose-950/40 px-3 py-2 text-xs text-rose-300">
          {errorMessage}
        </div>
      )}
      {successMessage && (
        <div className="mb-3 rounded-lg border border-emerald-500/30 bg-emerald-950/40 px-3 py-2 text-xs text-emerald-300">
          {successMessage}
        </div>
      )}

      {/* List / Loading / Empty State */}
      {loadingList && attachments.length === 0 ? (
        <div className="flex items-center gap-2 rounded-lg border border-slate-800 bg-slate-800/40 px-3 py-3 text-xs text-slate-400">
          <div className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-slate-600 border-t-sky-400" />
          <span>Loading attachments...</span>
        </div>
      ) : attachments.length === 0 ? (
        <p className="rounded-lg border border-slate-800 bg-slate-800/30 px-3 py-3 text-center text-xs text-slate-500">
          No files attached yet.
        </p>
      ) : (
        <ul className="space-y-2">
          {attachments.map((att) => {
            const uploaderName = getDisplayName(
              att.uploadedByName,
              att.uploadedByEmail
            );
            return (
              <li
                key={att.id}
                className="flex flex-col gap-2.5 rounded-xl border border-slate-800 bg-slate-800/60 p-2.5 text-xs transition hover:border-slate-700 sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="flex min-w-0 flex-1 items-center gap-3">
                  <button
                    type="button"
                    onClick={() => setPreviewAttachment(att)}
                    className="shrink-0 focus:outline-none"
                    title={
                      att.previewSupported
                        ? "Preview file"
                        : "View file details"
                    }
                  >
                    <AttachmentThumbnail attachment={att} />
                  </button>

                  <div className="min-w-0 flex-1">
                    <button
                      type="button"
                      onClick={() => setPreviewAttachment(att)}
                      className="block max-w-full truncate text-left font-medium text-slate-100 hover:text-sky-300 hover:underline"
                      title={att.originalFileName}
                    >
                      {att.originalFileName}
                    </button>

                    <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-slate-400">
                      <span>{formatFileSize(att.fileSize)}</span>
                      <span>·</span>
                      <span className="inline-flex items-center gap-1.5">
                        <span
                          className="inline-flex h-4 w-4 items-center justify-center rounded-full text-[9px] font-bold text-white"
                          style={{
                            backgroundColor: getAvatarColor(
                              att.uploadedByAvatarColor,
                              att.uploadedByEmail
                            ),
                          }}
                        >
                          {getInitials(att.uploadedByName, att.uploadedByEmail)}
                        </span>
                        <span className="text-slate-300">{uploaderName}</span>
                      </span>
                      <span>·</span>
                      <span>{new Date(att.createdAt).toLocaleString()}</span>
                    </div>
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-end gap-1.5 shrink-0">
                  {att.previewSupported ? (
                    <button
                      type="button"
                      onClick={() => setPreviewAttachment(att)}
                      className="rounded-lg border border-slate-700 bg-slate-900/70 px-2.5 py-1 text-[11px] font-medium text-slate-200 hover:border-sky-500/40 hover:text-sky-300"
                    >
                      Preview
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setPreviewAttachment(att)}
                      className="rounded-lg border border-slate-800 px-2 py-1 text-[11px] text-slate-400 hover:border-slate-700 hover:text-slate-200"
                    >
                      Details
                    </button>
                  )}

                  <button
                    type="button"
                    disabled={downloadingId === att.id}
                    onClick={() => void handleDownload(att)}
                    className="rounded-lg border border-slate-700 bg-slate-900/70 px-2.5 py-1 text-[11px] font-medium text-sky-300 hover:bg-slate-700 disabled:opacity-50"
                  >
                    {downloadingId === att.id ? "..." : "Download"}
                  </button>

                  {!isReadOnly && (
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteTarget(att)}
                      className="rounded-lg border border-slate-700 bg-slate-900/70 px-2.5 py-1 text-[11px] font-medium text-rose-300 hover:border-rose-500/40 hover:bg-rose-500/10"
                    >
                      Delete
                    </button>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}

      {/* Delete Confirmation Dialog */}
      {confirmDeleteTarget && (
        <div
          className="fixed inset-0 z-[75] flex items-center justify-center bg-black/75 p-4 backdrop-blur-xs"
          onClick={() => !deletingId && setConfirmDeleteTarget(null)}
        >
          <div
            className="w-full max-w-sm rounded-2xl border border-slate-700 bg-slate-900 p-5 text-slate-100 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <h4 className="text-sm font-semibold text-white">
              Delete attachment?
            </h4>
            <p className="mt-1.5 text-xs leading-relaxed text-slate-400">
              Are you sure you want to permanently delete{" "}
              <span className="font-medium text-slate-200">
                {confirmDeleteTarget.originalFileName}
              </span>
              ? The file will be removed from storage and any existing links will
              stop working.
            </p>
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                disabled={Boolean(deletingId)}
                onClick={() => setConfirmDeleteTarget(null)}
                className="rounded-lg border border-slate-700 px-3 py-1.5 text-xs text-slate-300 hover:bg-slate-800"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={Boolean(deletingId)}
                onClick={() => void handleConfirmDelete()}
                className="rounded-lg bg-rose-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-rose-500 disabled:opacity-60"
              >
                {deletingId ? "Deleting..." : "Delete File"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* File Preview Modal */}
      <AttachmentPreviewModal
        attachment={previewAttachment}
        onClose={() => setPreviewAttachment(null)}
      />
    </section>
  );
}
