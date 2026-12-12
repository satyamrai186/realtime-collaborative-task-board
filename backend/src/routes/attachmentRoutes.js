import fs from "node:fs";
import mongoose from "mongoose";
import multer from "multer";
import {
  ActivityLog,
  Board,
  Card,
  EDITABLE_ROLES,
  List,
  TaskAttachment,
  deriveDisplayName,
  serializeActivity,
  serializeCard,
  serializeTaskAttachment,
} from "../models.js";
import {
  getAttachmentsForSingleCard,
  getReactionsForSingleCard,
} from "../collaborationService.js";
import {
  attachmentExistsOnDisk,
  deleteAttachmentFromDisk,
  getMaxAttachmentBytes,
  saveAttachmentBufferToDisk,
  validateAttachmentUpload,
} from "../storage/attachmentStorage.js";

function runMulterFields(uploadMiddleware, req, res) {
  return new Promise((resolve, reject) => {
    uploadMiddleware(req, res, (err) => {
      if (err) reject(err);
      else resolve();
    });
  });
}

export function registerAttachmentRoutes({
  app,
  io,
  decodeAccessToken,
  getWorkspaceRole,
  requireAuth,
  checkUploadRateLimit,
}) {
  async function resolveCardWithBoard(cardId) {
    if (!mongoose.isValidObjectId(cardId)) return null;
    const card = await Card.findById(cardId);
    if (!card) return null;
    const taskList = await List.findById(card.listId);
    const board = taskList ? await Board.findById(taskList.boardId) : null;
    if (!board) return null;
    return { card, taskList, board };
  }

  // 1. List attachments for a task/card
  async function handleListAttachments(req, res) {
    const resolved = await resolveCardWithBoard(req.params.cardId);
    if (!resolved) {
      return res.status(404).json({ error: "Task not found" });
    }
    const role = await getWorkspaceRole(req.user._id, resolved.board.workspaceId);
    if (!role) {
      return res.status(403).json({ error: "Forbidden: not a workspace member" });
    }
    const attachments = await getAttachmentsForSingleCard(resolved.card._id);
    return res.json({ attachments });
  }

  app.get("/api/cards/:cardId/attachments", requireAuth, handleListAttachments);
  app.get("/api/tasks/:cardId/attachments", requireAuth, handleListAttachments);

  // 2. Upload single or multiple attachments to a task/card (multipart/form-data OR JSON)
  async function handleUploadAttachments(req, res) {
    const resolved = await resolveCardWithBoard(req.params.cardId);
    if (!resolved) {
      return res.status(404).json({ error: "Task not found" });
    }

    const { card, board } = resolved;
    const role = await getWorkspaceRole(req.user._id, board.workspaceId);
    if (!role || !EDITABLE_ROLES.has(role)) {
      return res
        .status(403)
        .json({ error: "Forbidden: Viewers and non-members cannot upload attachments" });
    }

    const rate = checkUploadRateLimit(req.user._id);
    if (!rate.allowed) {
      res.setHeader("Retry-After", String(rate.retryAfterSeconds));
      return res.status(429).json({
        error: `Upload rate limit exceeded. Try again in ${rate.retryAfterSeconds}s.`,
      });
    }

    const maxBytes = getMaxAttachmentBytes();
    const upload = multer({
      storage: multer.memoryStorage(),
      limits: {
        fileSize: maxBytes,
        files: 10,
      },
    }).fields([
      { name: "files", maxCount: 10 },
      { name: "file", maxCount: 1 },
    ]);

    const contentType = String(req.headers["content-type"] || "").toLowerCase();
    let rawFiles = [];

    if (contentType.includes("multipart/form-data")) {
      try {
        await runMulterFields(upload, req, res);
      } catch (err) {
        if (err instanceof multer.MulterError) {
          if (err.code === "LIMIT_FILE_SIZE") {
            const maxMb = (maxBytes / (1024 * 1024)).toFixed(0);
            return res
              .status(413)
              .json({ error: `File exceeds the maximum allowed size of ${maxMb} MB.` });
          }
          if (err.code === "LIMIT_FILE_COUNT" || err.code === "LIMIT_UNEXPECTED_FILE") {
            return res.status(400).json({ error: "Maximum 10 files can be uploaded per batch." });
          }
          return res.status(400).json({ error: err.message });
        }
        return res.status(400).json({ error: "Invalid multipart upload request." });
      }

      const multipartFiles = [
        ...((req.files && req.files.files) || []),
        ...((req.files && req.files.file) || []),
      ];
      rawFiles = multipartFiles.map((f) => ({
        originalName: f.originalname,
        declaredMimeType: f.mimetype,
        buffer: f.buffer,
      }));
    } else if (req.body && req.body.fileName && req.body.contentBase64) {
      const rawB64 = String(req.body.contentBase64)
        .replace(/^data:[^;]+;base64,/, "")
        .trim();
      const buffer = Buffer.from(rawB64, "base64");
      rawFiles = [
        {
          originalName: req.body.fileName,
          declaredMimeType: req.body.mimeType,
          buffer,
        },
      ];
    }

    if (rawFiles.length === 0) {
      return res.status(400).json({ error: "No files were provided for upload." });
    }

    // Validate ALL files before storing anything to disk
    let validatedList;
    try {
      validatedList = rawFiles.map((item) => validateAttachmentUpload(item));
    } catch (err) {
      return res.status(err.statusCode || 400).json({ error: err.message });
    }

    const writtenPaths = [];
    const createdDocs = [];
    const actorName = deriveDisplayName(req.user);

    try {
      for (let i = 0; i < rawFiles.length; i += 1) {
        const meta = validatedList[i];
        const stored = await saveAttachmentBufferToDisk({
          buffer: rawFiles[i].buffer,
          extension: meta.extension,
        });
        writtenPaths.push(stored.storagePath);

        const doc = await TaskAttachment.create({
          taskId: card._id,
          workspaceId: board.workspaceId,
          boardId: board._id,
          uploadedBy: req.user._id,
          originalFileName: meta.originalFileName,
          storedFileName: stored.storedFileName,
          fileType: meta.fileType,
          mimeType: meta.mimeType,
          fileSize: meta.fileSize,
          storagePath: stored.storagePath,
        });
        await doc.populate("uploadedBy", "email name avatarColor");
        createdDocs.push(doc);
      }

      const prevSnapshot = serializeCard(
        card,
        await getReactionsForSingleCard(card._id),
        await getAttachmentsForSingleCard(card._id)
      );

      const updatedCard = await Card.findByIdAndUpdate(
        card._id,
        { $inc: { version: 1 } },
        { new: true }
      ).populate("assigneeId", "email name avatarColor");

      const [reactions, allAttachments] = await Promise.all([
        getReactionsForSingleCard(card._id),
        getAttachmentsForSingleCard(card._id),
      ]);
      const cardDto = serializeCard(updatedCard, reactions, allAttachments);
      const uploadedDtos = createdDocs.map(serializeTaskAttachment);

      for (const attDto of uploadedDtos) {
        const logEntry = await ActivityLog.create({
          workspaceId: board.workspaceId,
          boardId: board._id,
          cardId: card._id,
          userId: req.user._id,
          actionType: "uploaded_attachment",
          details: `${actorName} uploaded ${attDto.originalFileName} to ${card.title}.`,
          metadata: {
            attachmentId: attDto.id,
            fileName: attDto.originalFileName,
            fileType: attDto.fileType,
            fileSize: attDto.fileSize,
          },
          previousState: prevSnapshot,
          newState: cardDto,
          isUndone: true,
        });
        await logEntry.populate("userId", "email name avatarColor");
        io.to(`workspace_${String(board.workspaceId)}`).emit(
          "activity_logged",
          serializeActivity(logEntry)
        );
      }

      io.to(`workspace_${String(board.workspaceId)}`).emit("attachment_uploaded", {
        workspaceId: String(board.workspaceId),
        boardId: String(board._id),
        cardId: String(card._id),
        attachments: allAttachments,
        addedAttachments: uploadedDtos,
        uploadedBy: String(req.user._id),
        uploadedByName: actorName,
      });

      io.emit("board_sync", {
        event: "board_sync",
        sourceSid: null,
        serverTimestamp: new Date().toISOString(),
        card: cardDto,
      });

      return res.status(201).json({
        attachments: uploadedDtos,
        card: cardDto,
      });
    } catch (err) {
      await Promise.all(writtenPaths.map((p) => deleteAttachmentFromDisk(p)));
      if (createdDocs.length > 0) {
        await TaskAttachment.deleteMany({ _id: { $in: createdDocs.map((d) => d._id) } });
      }
      console.error("[Attachments] Upload failed:", err);
      return res.status(500).json({ error: "Server error while storing attachments." });
    }
  }

  app.post("/api/cards/:cardId/attachments", requireAuth, handleUploadAttachments);
  app.post("/api/tasks/:cardId/attachments", requireAuth, handleUploadAttachments);

  // 3. Authenticated Download / Safe Preview Endpoint
  app.get("/api/attachments/:attachmentId/download", async (req, res) => {
    const header = req.headers.authorization || "";
    const bearerToken = header.startsWith("Bearer ") ? header.slice(7).trim() : null;
    const queryToken = typeof req.query.token === "string" ? req.query.token.trim() : null;
    const user = await decodeAccessToken(bearerToken || queryToken);
    if (!user) {
      return res.status(401).json({ error: "Invalid or missing token" });
    }

    const { attachmentId } = req.params;
    if (!mongoose.isValidObjectId(attachmentId)) {
      return res.status(404).json({ error: "Attachment not found" });
    }

    const att = await TaskAttachment.findById(attachmentId);
    if (!att) {
      return res.status(404).json({ error: "Attachment not found or has been deleted" });
    }

    const role = await getWorkspaceRole(user._id, att.workspaceId);
    if (!role) {
      return res.status(403).json({ error: "Forbidden: unauthorized attachment access" });
    }

    const fullPath = await attachmentExistsOnDisk(att.storagePath);
    if (!fullPath) {
      return res.status(404).json({ error: "Attachment file is no longer available in storage" });
    }

    const isInlineMode =
      req.query.mode === "inline" &&
      (att.fileType === "image" || att.fileType === "pdf" || att.fileType === "text");
    const dispositionType = isInlineMode ? "inline" : "attachment";
    const fallbackName = att.originalFileName.replace(/["\\\r\n]/g, "_");
    const encodedName = encodeURIComponent(att.originalFileName);

    res.setHeader("Content-Type", att.mimeType);
    res.setHeader("Content-Length", String(att.fileSize));
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cache-Control", "private, no-store, max-age=0");
    res.setHeader(
      "Content-Disposition",
      `${dispositionType}; filename="${fallbackName}"; filename*=UTF-8''${encodedName}`
    );

    const stream = fs.createReadStream(fullPath);
    stream.on("error", (err) => {
      console.error("[Attachments] Stream read error:", err);
      if (!res.headersSent) {
        res.status(500).json({ error: "Failed to read attachment from storage" });
      } else {
        res.end();
      }
    });
    return stream.pipe(res);
  });

  // 4. Delete Attachment (Removes DB record + Storage file + Syncs real-time & Activity)
  async function handleDeleteAttachment(req, res) {
    const { attachmentId, cardId } = req.params;
    if (!mongoose.isValidObjectId(attachmentId)) {
      return res.status(404).json({ error: "Attachment not found" });
    }
    if (cardId && !mongoose.isValidObjectId(cardId)) {
      return res.status(404).json({ error: "Task not found" });
    }

    const att = await TaskAttachment.findById(attachmentId);
    if (!att || (cardId && String(att.taskId) !== String(cardId))) {
      return res.status(404).json({ error: "Attachment not found" });
    }

    const card = await Card.findById(att.taskId);
    const taskList = card ? await List.findById(card.listId) : null;
    const board = taskList ? await Board.findById(taskList.boardId) : null;
    const wsId = board ? board.workspaceId : att.workspaceId;

    const role = await getWorkspaceRole(req.user._id, wsId);
    if (!role || !EDITABLE_ROLES.has(role)) {
      return res
        .status(403)
        .json({ error: "Forbidden: Viewers and non-members cannot delete attachments" });
    }

    const prevSnapshot = card
      ? serializeCard(
          card,
          await getReactionsForSingleCard(card._id),
          await getAttachmentsForSingleCard(card._id)
        )
      : null;

    await TaskAttachment.deleteOne({ _id: att._id });
    await deleteAttachmentFromDisk(att.storagePath);

    let cardDto = null;
    let remainingAttachments = [];
    if (card) {
      const updatedCard = await Card.findByIdAndUpdate(
        card._id,
        { $inc: { version: 1 } },
        { new: true }
      ).populate("assigneeId", "email name avatarColor");

      const [reactions, allAtts] = await Promise.all([
        getReactionsForSingleCard(card._id),
        getAttachmentsForSingleCard(card._id),
      ]);
      remainingAttachments = allAtts;
      cardDto = updatedCard ? serializeCard(updatedCard, reactions, allAtts) : null;
    }

    const actorName = deriveDisplayName(req.user);
    const taskTitle = card?.title || "Task";
    const logEntry = await ActivityLog.create({
      workspaceId: wsId,
      boardId: board ? board._id : att.boardId,
      cardId: att.taskId,
      userId: req.user._id,
      actionType: "deleted_attachment",
      details: `${actorName} deleted ${att.originalFileName} from ${taskTitle}.`,
      metadata: {
        attachmentId: String(att._id),
        fileName: att.originalFileName,
      },
      previousState: prevSnapshot,
      newState: cardDto,
      isUndone: true,
    });
    await logEntry.populate("userId", "email name avatarColor");

    io.to(`workspace_${String(wsId)}`).emit("attachment_deleted", {
      workspaceId: String(wsId),
      boardId: String(board ? board._id : att.boardId),
      cardId: String(att.taskId),
      attachmentId: String(att._id),
      originalFileName: att.originalFileName,
      deletedBy: String(req.user._id),
      deletedByName: actorName,
      attachments: remainingAttachments,
    });

    if (cardDto) {
      io.emit("board_sync", {
        event: "board_sync",
        sourceSid: null,
        serverTimestamp: new Date().toISOString(),
        card: cardDto,
      });
    }

    io.to(`workspace_${String(wsId)}`).emit(
      "activity_logged",
      serializeActivity(logEntry)
    );

    return res.json({
      deletedAttachmentId: String(att._id),
      attachments: remainingAttachments,
      card: cardDto,
    });
  }

  app.delete("/api/attachments/:attachmentId", requireAuth, handleDeleteAttachment);
  app.delete("/api/cards/:cardId/attachments/:attachmentId", requireAuth, handleDeleteAttachment);
}
