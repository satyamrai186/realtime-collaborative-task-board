import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { connectDB } from "../src/db.js";
import { ActivityLog, TaskAttachment } from "../src/models.js";
import {
  connectSocket,
  resetCollections,
  seedTestBoard,
  stopTestServer,
  waitForEvent,
} from "./testHelpers.js";

const PDF_BYTES = Buffer.from("%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF\n");
const PNG_BYTES = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
]);
const JPG_BYTES = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);
const WEBP_BYTES = Buffer.from([
  0x52, 0x49, 0x46, 0x46, 0x18, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50,
]);
const ZIP_OFFICE_BYTES = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x00, 0x00]);
const OLE2_OFFICE_BYTES = Buffer.from([
  0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0x00, 0x00,
]);
const TXT_BYTES = Buffer.from("Sprint meeting notes and checklist\n");

describe("Feature 15: File Sharing & Task Attachments", () => {
  let ctx;
  let tempUploadDir;

  beforeAll(async () => {
    tempUploadDir = await fsp.mkdtemp(path.join(os.tmpdir(), "taskboard-att-test-"));
    process.env.UPLOAD_STORAGE_DIR = tempUploadDir;
    process.env.MAX_ATTACHMENT_SIZE_MB = "1"; // 1 MB limit in test env for crisp oversize check

    await connectDB();
    const { app, httpServer, io } = createApp({
      uploadRateLimitMax: 8,
      uploadRateLimitWindowMs: 60_000,
    });
    await new Promise((resolve) => httpServer.listen(0, "127.0.0.1", resolve));
    const addr = httpServer.address();
    ctx = { app, httpServer, io, baseUrl: `http://127.0.0.1:${addr.port}` };
  }, 60000);

  afterAll(async () => {
    delete process.env.UPLOAD_STORAGE_DIR;
    delete process.env.MAX_ATTACHMENT_SIZE_MB;
    await stopTestServer(ctx.httpServer, ctx.io);
    await fsp.rm(tempUploadDir, { recursive: true, force: true }).catch(() => {});
  });

  beforeEach(async () => {
    await resetCollections();
    const entries = await fsp.readdir(tempUploadDir).catch(() => []);
    await Promise.all(
      entries.map((e) => fsp.rm(path.join(tempUploadDir, e), { recursive: true, force: true }))
    );
  });

  it("uploads PDF, images (PNG/JPG/WEBP), TXT, DOCX, XLSX, PPTX, persists metadata to DB, stores files safely on disk, and preserves bytes on download", async () => {
    const seed = await seedTestBoard();

    // Multi-file upload (PDF + PNG)
    const multiRes = await request(ctx.app)
      .post(`/api/cards/${seed.cardId}/attachments`)
      .set("Authorization", `Bearer ${seed.ownerToken}`)
      .attach("files", PDF_BYTES, { filename: "project-report.pdf", contentType: "application/pdf" })
      .attach("files", PNG_BYTES, { filename: "design.png", contentType: "image/png" });

    expect(multiRes.status).toBe(201);
    expect(multiRes.body.attachments).toHaveLength(2);
    expect(multiRes.body.attachments[0].fileType).toBe("pdf");
    expect(multiRes.body.attachments[0].previewSupported).toBe(true);
    expect(multiRes.body.attachments[1].fileType).toBe("image");
    expect(multiRes.body.attachments[1].originalFileName).toBe("design.png");

    // Single batch with Office formats, JPG, WEBP, TXT
    const officeRes = await request(ctx.app)
      .post(`/api/tasks/${seed.cardId}/attachments`)
      .set("Authorization", `Bearer ${seed.memberToken}`)
      .attach("files", ZIP_OFFICE_BYTES, {
        filename: "specs.docx",
        contentType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      })
      .attach("files", ZIP_OFFICE_BYTES, {
        filename: "budget.xlsx",
        contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      })
      .attach("files", ZIP_OFFICE_BYTES, {
        filename: "deck.pptx",
        contentType: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
      })
      .attach("files", OLE2_OFFICE_BYTES, {
        filename: "legacy.doc",
        contentType: "application/msword",
      })
      .attach("files", JPG_BYTES, { filename: "photo.jpg", contentType: "image/jpeg" })
      .attach("files", WEBP_BYTES, { filename: "hero.webp", contentType: "image/webp" })
      .attach("files", TXT_BYTES, { filename: "notes.txt", contentType: "text/plain" });

    expect(officeRes.status).toBe(201);
    expect(officeRes.body.attachments).toHaveLength(7);

    // Verify all 9 exist on list endpoint & DB uses server-generated unique storage keys
    const listRes = await request(ctx.app)
      .get(`/api/cards/${seed.cardId}/attachments`)
      .set("Authorization", `Bearer ${seed.ownerToken}`);
    expect(listRes.status).toBe(200);
    expect(listRes.body.attachments).toHaveLength(9);

    const dbRows = await TaskAttachment.find({ taskId: seed.cardId }).lean();
    expect(dbRows).toHaveLength(9);
    for (const row of dbRows) {
      expect(row.storedFileName).not.toBe(row.originalFileName);
      expect(fs.existsSync(path.join(tempUploadDir, row.storagePath))).toBe(true);
    }

    // Verify download preserves exact filename & uncorrupted bytes
    const pdfId = multiRes.body.attachments[0].id;
    const dlRes = await request(ctx.app)
      .get(`/api/attachments/${pdfId}/download`)
      .set("Authorization", `Bearer ${seed.memberToken}`);
    expect(dlRes.status).toBe(200);
    expect(dlRes.headers["content-disposition"]).toContain("project-report.pdf");
    expect(dlRes.headers["x-content-type-options"]).toBe("nosniff");
    expect(Buffer.compare(Buffer.from(dlRes.body), PDF_BYTES)).toBe(0);
  });

  it("rejects dangerous/unsupported extensions, spoofed file signatures, and oversized files", async () => {
    const seed = await seedTestBoard();

    // Unsupported extension (.exe / .html / .js)
    const exeRes = await request(ctx.app)
      .post(`/api/cards/${seed.cardId}/attachments`)
      .set("Authorization", `Bearer ${seed.ownerToken}`)
      .attach("files", Buffer.from("MZ\x90\x00"), {
        filename: "malware.exe",
        contentType: "application/octet-stream",
      });
    expect(exeRes.status).toBe(400);

    // Spoofed PDF whose bytes are actually HTML/script instead of %PDF-
    const spoofedPdf = await request(ctx.app)
      .post(`/api/cards/${seed.cardId}/attachments`)
      .set("Authorization", `Bearer ${seed.ownerToken}`)
      .attach("files", Buffer.from("<script>alert('xss')</script>"), {
        filename: "evil.pdf",
        contentType: "application/pdf",
      });
    expect(spoofedPdf.status).toBe(400);

    // File exceeding MAX_ATTACHMENT_SIZE_MB (1 MB in this test suite)
    const oversizedBuf = Buffer.alloc(1024 * 1024 + 512, 0x41);
    const bigRes = await request(ctx.app)
      .post(`/api/cards/${seed.cardId}/attachments`)
      .set("Authorization", `Bearer ${seed.ownerToken}`)
      .attach("files", oversizedBuf, {
        filename: "huge.txt",
        contentType: "text/plain",
      });
    expect(bigRes.status).toBe(413);

    expect(await TaskAttachment.countDocuments({ taskId: seed.cardId })).toBe(0);
    const filesOnDisk = await fsp.readdir(tempUploadDir);
    expect(filesOnDisk).toHaveLength(0);
  });

  it("enforces strict RBAC for Viewer and outsider, prevents deleted URL access, syncs real-time Socket.IO & Activity Feed", async () => {
    const seed = await seedTestBoard();
    const ownerSocket = await connectSocket(ctx.baseUrl, seed.ownerToken);
    const memberSocket = await connectSocket(ctx.baseUrl, seed.memberToken);

    // Viewer cannot upload
    const viewerUpload = await request(ctx.app)
      .post(`/api/cards/${seed.cardId}/attachments`)
      .set("Authorization", `Bearer ${seed.viewerToken}`)
      .attach("files", TXT_BYTES, { filename: "v.txt", contentType: "text/plain" });
    expect(viewerUpload.status).toBe(403);

    // Real-time upload notifications + activity log
    const rtUploadPromise = waitForEvent(memberSocket, "attachment_uploaded");
    const activityPromise = waitForEvent(
      memberSocket,
      "activity_logged",
      3000,
      (a) => a.actionType === "uploaded_attachment"
    );

    const uploadRes = await request(ctx.app)
      .post(`/api/cards/${seed.cardId}/attachments`)
      .set("Authorization", `Bearer ${seed.ownerToken}`)
      .attach("files", PDF_BYTES, {
        filename: "project-report.pdf",
        contentType: "application/pdf",
      })
      .attach("files", PNG_BYTES, {
        filename: "keep-me.png",
        contentType: "image/png",
      });
    expect(uploadRes.status).toBe(201);

    const rtUpload = await rtUploadPromise;
    expect(rtUpload.cardId).toBe(seed.cardId);
    expect(rtUpload.attachments).toHaveLength(2);
    const actEvt = await activityPromise;
    expect(actEvt.details).toContain("uploaded");
    expect(actEvt.details).toContain("Initial Card");

    const [pdfAtt, pngAtt] = uploadRes.body.attachments;

    // Authorized Viewer CAN read & download
    const viewerDl = await request(ctx.app)
      .get(`/api/attachments/${pdfAtt.id}/download`)
      .set("Authorization", `Bearer ${seed.viewerToken}`);
    expect(viewerDl.status).toBe(200);

    // Unauthenticated & Outsider CANNOT download or delete
    const unauthDl = await request(ctx.app).get(`/api/attachments/${pdfAtt.id}/download`);
    expect(unauthDl.status).toBe(401);

    const outsiderDl = await request(ctx.app)
      .get(`/api/attachments/${pdfAtt.id}/download`)
      .set("Authorization", `Bearer ${seed.outsiderToken}`);
    expect(outsiderDl.status).toBe(403);

    const viewerDel = await request(ctx.app)
      .delete(`/api/attachments/${pdfAtt.id}`)
      .set("Authorization", `Bearer ${seed.viewerToken}`);
    expect(viewerDel.status).toBe(403);

    // Delete first attachment -> real-time attachment_deleted + activity log + removes disk file + blocks old URL
    const rtDelPromise = waitForEvent(memberSocket, "attachment_deleted");
    const delActivityPromise = waitForEvent(
      memberSocket,
      "activity_logged",
      3000,
      (a) => a.actionType === "deleted_attachment"
    );

    const delRes = await request(ctx.app)
      .delete(`/api/attachments/${pdfAtt.id}`)
      .set("Authorization", `Bearer ${seed.ownerToken}`);
    expect(delRes.status).toBe(200);
    expect(delRes.body.attachments).toHaveLength(1);
    expect(delRes.body.attachments[0].id).toBe(pngAtt.id);

    const rtDel = await rtDelPromise;
    expect(rtDel.attachmentId).toBe(pdfAtt.id);
    const delAct = await delActivityPromise;
    expect(delAct.details).toContain("deleted project-report.pdf from Initial Card");

    // Old URL must return 404 after deletion; remaining attachment still downloads fine
    const staleUrlRes = await request(ctx.app)
      .get(`/api/attachments/${pdfAtt.id}/download`)
      .set("Authorization", `Bearer ${seed.ownerToken}`);
    expect(staleUrlRes.status).toBe(404);

    const keptUrlRes = await request(ctx.app)
      .get(`/api/attachments/${pngAtt.id}/download`)
      .set("Authorization", `Bearer ${seed.ownerToken}`);
    expect(keptUrlRes.status).toBe(200);

    expect(await ActivityLog.countDocuments({ actionType: "deleted_attachment" })).toBe(1);

    ownerSocket.disconnect();
    memberSocket.disconnect();
  });

  it("enforces upload rate limit (429)", async () => {
    const seed = await seedTestBoard();
    for (let i = 0; i < 8; i += 1) {
      const ok = await request(ctx.app)
        .post(`/api/cards/${seed.cardId}/attachments`)
        .set("Authorization", `Bearer ${seed.ownerToken}`)
        .attach("files", TXT_BYTES, { filename: `f${i}.txt`, contentType: "text/plain" });
      expect(ok.status).toBe(201);
    }
    const limited = await request(ctx.app)
      .post(`/api/cards/${seed.cardId}/attachments`)
      .set("Authorization", `Bearer ${seed.ownerToken}`)
      .attach("files", TXT_BYTES, { filename: "overflow.txt", contentType: "text/plain" });
    expect(limited.status).toBe(429);
  });
});
