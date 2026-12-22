const express = require("express");
const multer = require("multer");
const path = require("path");
const fs = require("fs");
const crypto = require("crypto");
const sharp = require("sharp");

sharp.concurrency(1);
sharp.cache(false);

const app = express();
const PORT = process.env.PORT || 3000;
const ROOT = path.join(__dirname, "..");
const DATA_DIR = process.env.DATA_DIR
  ? path.resolve(process.env.DATA_DIR)
  : path.join(ROOT, "uploads");
const UPLOAD_DIR = DATA_DIR;
const META_FILE = path.join(UPLOAD_DIR, "manifest.json");
const STATS_FILE = path.join(UPLOAD_DIR, "stats.json");
const DELETE_PASSWORD = String(process.env.DELETE_PASSWORD || "1014");
const THUMB_DIR = path.join(UPLOAD_DIR, "thumbs");
const PREVIEW_DIR = path.join(UPLOAD_DIR, "previews");
const DERIVED = {
  thumb: { dir: THUMB_DIR, size: 480, quality: 72 },
  preview: { dir: PREVIEW_DIR, size: 1600, quality: 80 },
};
const derivedJobs = new Map();

if (!fs.existsSync(UPLOAD_DIR)) {
  fs.mkdirSync(UPLOAD_DIR, { recursive: true });
}
for (const dir of [THUMB_DIR, PREVIEW_DIR]) {
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
}

const IMAGE_EXTS = new Set([".jpg", ".jpeg", ".png", ".webp", ".gif", ".heic", ".heif"]);
const WORD_EXTS = new Set([".doc", ".docx"]);
const ALLOWED_EXTS = new Set([...IMAGE_EXTS, ...WORD_EXTS]);

const ALLOWED_MIME = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
  "image/heic",
  "image/heif",
  "application/msword",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
]);

function kindFrom(mimeType, ext) {
  if (WORD_EXTS.has(ext) || mimeType.includes("word") || mimeType.includes("officedocument.wordprocessingml")) {
    return "document";
  }
  return "photo";
}

/**
 * Browsers/multer often send non-ASCII names as Latin-1 bytes of UTF-8,
 * or as percent-encoded strings. Normalize to real Unicode (e.g. 中文檔名).
 */
function decodeOriginalName(name) {
  if (!name || typeof name !== "string") return name || "";

  let decoded = name.trim();

  try {
    if (/%[0-9A-Fa-f]{2}/.test(decoded)) {
      decoded = decodeURIComponent(decoded.replace(/\+/g, "%20"));
    }
  } catch {
    // keep current value
  }

  const hasCjk = /[\u4e00-\u9fff\u3400-\u4dbf\uf900-\ufaff]/.test(decoded);
  if (!hasCjk) {
    try {
      const asUtf8 = Buffer.from(decoded, "latin1").toString("utf8");
      if (
        asUtf8 &&
        asUtf8 !== decoded &&
        !asUtf8.includes("\uFFFD") &&
        /[\u4e00-\u9fff\u3400-\u4dbf\uf900-\ufaff]/.test(asUtf8)
      ) {
        decoded = asUtf8;
      }
    } catch {
      // keep current value
    }
  }

  // Strip path segments some clients include
  decoded = decoded.replace(/^.*[/\\]/, "");
  return decoded || name;
}

function contentDisposition(filename) {
  const fallback = String(filename || "file")
    .replace(/[^\x20-\x7E]/g, "_")
    .replace(/["\\]/g, "_") || "file";
  const encoded = encodeURIComponent(filename || "file").replace(
    /[!'()*]/g,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`
  );
  return `attachment; filename="${fallback}"; filename*=UTF-8''${encoded}`;
}

function readManifest() {
  try {
    if (!fs.existsSync(META_FILE)) return [];
    const items = JSON.parse(fs.readFileSync(META_FILE, "utf8"));
    if (!Array.isArray(items)) return [];

    let changed = false;
    const normalized = items.map((item) => {
      const originalName = decodeOriginalName(item.originalName || item.filename || "");
      const id = item.id || (item.filename ? path.parse(item.filename).name : "");
      if (
        (originalName && originalName !== item.originalName) ||
        (id && id !== item.id)
      ) {
        changed = true;
        return { ...item, id: id || item.id, originalName: originalName || item.originalName };
      }
      return item;
    });

    if (changed) writeManifest(normalized);
    return normalized;
  } catch {
    return [];
  }
}

function writeManifest(items) {
  fs.writeFileSync(META_FILE, JSON.stringify(items, null, 2), "utf8");
}

function extForFile(file) {
  const fromName = path.extname(file.originalname).toLowerCase();
  if (ALLOWED_EXTS.has(fromName)) return fromName;

  const mimeMap = {
    "image/jpeg": ".jpg",
    "image/png": ".png",
    "image/webp": ".webp",
    "image/gif": ".gif",
    "image/heic": ".heic",
    "image/heif": ".heif",
    "application/msword": ".doc",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document": ".docx",
  };
  return mimeMap[file.mimetype] || ".bin";
}

function isAllowedFile(file) {
  const ext = path.extname(file.originalname).toLowerCase();
  if (ALLOWED_MIME.has(file.mimetype)) return true;
  if (file.mimetype.startsWith("image/") && IMAGE_EXTS.has(ext)) return true;
  if (WORD_EXTS.has(ext)) return true;
  return false;
}

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, UPLOAD_DIR),
  filename: (_req, file, cb) => {
    const safeExt = extForFile(file);
    cb(null, `${Date.now()}-${crypto.randomBytes(6).toString("hex")}${safeExt}`);
  },
});

const upload = multer({
  storage,
  limits: { fileSize: 25 * 1024 * 1024, files: 20 },
  fileFilter: (_req, file, cb) => {
    if (isAllowedFile(file)) {
      cb(null, true);
    } else {
      cb(new Error("只接受相片（JPG、PNG、WebP、GIF）或 Word 文件（DOC、DOCX）"));
    }
  },
});

function defaultStats() {
  return {
    pageViews: 0,
    uniqueVisitors: 0,
    filePreviews: 0,
    visitors: {},
    files: {},
  };
}

function readStats() {
  try {
    if (!fs.existsSync(STATS_FILE)) return defaultStats();
    const data = JSON.parse(fs.readFileSync(STATS_FILE, "utf8"));
    return { ...defaultStats(), ...data, visitors: data.visitors || {}, files: data.files || {} };
  } catch {
    return defaultStats();
  }
}

function writeStats(stats) {
  fs.writeFileSync(STATS_FILE, JSON.stringify(stats, null, 2), "utf8");
}

function publicStats(stats) {
  const fileViews = {};
  for (const [id, count] of Object.entries(stats.files || {})) {
    fileViews[id] = Number(count) || 0;
  }
  return {
    pageViews: Number(stats.pageViews) || 0,
    uniqueVisitors: Number(stats.uniqueVisitors) || 0,
    filePreviews: Number(stats.filePreviews) || 0,
    fileViews,
  };
}

function visitorIdFromCookie(req) {
  const raw = req.headers.cookie || "";
  const match = raw.match(/(?:^|;\s*)yunlu_vid=([^;]+)/);
  return match ? decodeURIComponent(match[1]) : "";
}

function setVisitorCookie(res, visitorId) {
  res.setHeader(
    "Set-Cookie",
    `yunlu_vid=${encodeURIComponent(visitorId)}; Path=/; Max-Age=31536000; SameSite=Lax`
  );
}

function toRecord(file) {
  const ext = path.extname(file.filename).toLowerCase();
  return {
    id: path.parse(file.filename).name,
    filename: file.filename,
    originalName: decodeOriginalName(file.originalname),
    size: file.size,
    mimeType: file.mimetype,
    kind: kindFrom(file.mimetype, ext),
    url: `/uploads/${file.filename}`,
    createdAt: Date.now(),
  };
}

function listFiles() {
  const views = readStats().files || {};
  return readManifest()
    .map((item) => {
      const ext = path.extname(item.filename || "").toLowerCase();
      const kind = item.kind || kindFrom(item.mimeType || "", ext);
      const id = encodeURIComponent(fileKey(item) || item.id || "");
      return {
        ...item,
        kind,
        previewCount: Number(views[item.id] || item.previewCount || 0),
        ...(kind === "document"
          ? {}
          : {
              thumbUrl: `/api/files/${id}/thumb`,
              previewUrl: `/api/files/${id}/preview`,
            }),
      };
    })
    .sort((a, b) => b.createdAt - a.createdAt);
}

function deleteById(id) {
  const manifest = readManifest();
  const item = manifest.find((entry) => entry.id === id);
  if (!item) return null;

  const filePath = path.join(UPLOAD_DIR, item.filename);
  if (fs.existsSync(filePath)) {
    fs.unlinkSync(filePath);
  }

  writeManifest(manifest.filter((entry) => entry.id !== id));
  removeDerived(item);
  return item;
}

function sanitizeDisplayName(name, fallbackExt) {
  let decoded = decodeOriginalName(String(name || ""));
  decoded = decoded.replace(/[\u0000-\u001f\u007f]/g, "");
  decoded = decoded.replace(/[<>:"|?*]/g, "_");
  decoded = decoded.replace(/^.*[/\\]/, "").trim();
  decoded = decoded.replace(/^\.+/, "").replace(/\.+$/, "").trim();
  if (!decoded) return "";

  const ext = path.extname(decoded).toLowerCase();
  const stem = (ext ? decoded.slice(0, -ext.length) : decoded).replace(/[. ]+$/g, "").trim();
  if (!stem) return "";

  const keepExt = ALLOWED_EXTS.has(fallbackExt)
    ? fallbackExt
    : ALLOWED_EXTS.has(ext)
      ? ext
      : "";
  let next = keepExt ? `${stem}${keepExt}` : stem;
  if (next.length > 180) {
    next = `${stem.slice(0, Math.max(1, 180 - keepExt.length))}${keepExt}`;
  }
  return next;
}

function fileKey(entry) {
  if (entry?.id) return String(entry.id);
  if (entry?.filename) return path.parse(entry.filename).name;
  return "";
}

function safeFileId(id) {
  const value = String(id || "");
  return /^[A-Za-z0-9._-]+$/.test(value) ? value : "";
}

function derivedPath(kind, id) {
  return path.join(DERIVED[kind].dir, `${id}.jpg`);
}

function removeDerived(item) {
  const id = safeFileId(fileKey(item) || item.id);
  if (!id) return;
  for (const kind of Object.keys(DERIVED)) {
    const dest = derivedPath(kind, id);
    if (fs.existsSync(dest)) fs.unlinkSync(dest);
  }
}

async function ensureDerived(item, kind) {
  const id = safeFileId(fileKey(item) || item.id);
  if (!id || !DERIVED[kind]) {
    const err = new Error("invalid id");
    err.code = "EINVAL";
    throw err;
  }

  const dest = derivedPath(kind, id);
  if (fs.existsSync(dest) && fs.statSync(dest).size > 0) return dest;

  const jobKey = `${kind}:${id}`;
  if (derivedJobs.has(jobKey)) return derivedJobs.get(jobKey);

  const job = (async () => {
    if (fs.existsSync(dest) && fs.statSync(dest).size > 0) return dest;
    const src = path.join(UPLOAD_DIR, item.filename);
    if (!fs.existsSync(src)) {
      const err = new Error("missing");
      err.code = "ENOENT";
      throw err;
    }

    const spec = DERIVED[kind];
    const tmp = `${dest}.${process.pid}.${Date.now()}.tmp`;
    try {
      await sharp(src, { failOn: "none", limitInputPixels: 100_000_000 })
        .rotate()
        .resize({
          width: spec.size,
          height: spec.size,
          fit: "inside",
          withoutEnlargement: true,
        })
        .jpeg({ quality: spec.quality })
        .toFile(tmp);
      fs.renameSync(tmp, dest);
      return dest;
    } catch (err) {
      try {
        if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
      } catch {
        // ignore cleanup failure
      }
      throw err;
    }
  })().finally(() => derivedJobs.delete(jobKey));

  derivedJobs.set(jobKey, job);
  return job;
}

function queueThumb(item) {
  if (!item || item.kind === "document") return;
  ensureDerived(item, "thumb").catch((err) => {
    console.warn(`thumb failed for ${item.filename}: ${err.message}`);
  });
}

async function backfillThumbs() {
  const photos = readManifest().filter((item) => {
    const ext = path.extname(item.filename || "").toLowerCase();
    const kind = item.kind || kindFrom(item.mimeType || "", ext);
    return kind !== "document";
  });

  for (const item of photos) {
    try {
      await ensureDerived(item, "thumb");
    } catch (err) {
      console.warn(`thumb failed for ${item.filename}: ${err.message}`);
    }
  }
  console.log(`Thumbnails ready for ${photos.length} photos`);
}

function findManifestIndex(manifest, id) {
  const wanted = String(id || "");
  if (!wanted) return -1;
  return manifest.findIndex((entry) => {
    const key = fileKey(entry);
    return key === wanted || entry.filename === wanted;
  });
}

function extFromItem(item) {
  const fromName = path.extname(item.originalName || item.filename || "").toLowerCase();
  if (ALLOWED_EXTS.has(fromName)) return fromName;
  const mimeMap = {
    "image/jpeg": ".jpg",
    "image/png": ".png",
    "image/webp": ".webp",
    "image/gif": ".gif",
    "image/heic": ".heic",
    "image/heif": ".heif",
    "application/msword": ".doc",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document": ".docx",
  };
  return mimeMap[item.mimeType] || fromName;
}

function renameById(id, requestedName) {
  const manifest = readManifest();
  const index = findManifestIndex(manifest, id);
  if (index < 0) return { error: "not_found" };

  const item = manifest[index];
  const nextName = sanitizeDisplayName(requestedName, extFromItem(item));
  if (!nextName) return { error: "invalid_name" };

  const updated = { ...item, id: fileKey(item) || item.id, originalName: nextName };
  manifest[index] = updated;
  writeManifest(manifest);
  return { item: updated };
}

function submittedDeletePassword(req) {
  const header = req.get("x-delete-password");
  const body = req.body && typeof req.body === "object" ? req.body.password : "";
  const query = req.query && req.query.password;
  return String(header || body || query || "");
}

function passwordsMatch(input, expected) {
  const a = Buffer.from(String(input));
  const b = Buffer.from(String(expected));
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function requireDeletePassword(req, res, next) {
  if (!passwordsMatch(submittedDeletePassword(req), DELETE_PASSWORD)) {
    return res.status(401).json({ error: "密碼不正確，未能拆除" });
  }
  next();
}

app.use((req, res, next) => {
  const origin = req.headers.origin || "*";
  res.setHeader("Access-Control-Allow-Origin", origin);
  res.setHeader("Vary", "Origin");
  res.setHeader("Access-Control-Allow-Methods", "GET,POST,DELETE,OPTIONS");
  res.setHeader(
    "Access-Control-Allow-Headers",
    "Content-Type, Authorization, X-Delete-Password"
  );
  res.setHeader("Access-Control-Allow-Credentials", "true");
  if (req.method === "OPTIONS") {
    return res.sendStatus(204);
  }
  next();
});

app.use(express.json());
app.use(
  express.static(path.join(ROOT, "public"), {
    setHeaders(res, filePath) {
      if (filePath.endsWith("manifest.webmanifest")) {
        res.setHeader("Content-Type", "application/manifest+json; charset=utf-8");
      }
      if (filePath.endsWith("sw.js")) {
        res.setHeader("Cache-Control", "no-cache");
        res.setHeader("Service-Worker-Allowed", "/");
      }
    },
  })
);
app.use("/uploads", express.static(UPLOAD_DIR));

async function sendDerivedImage(req, res, kind) {
  const wanted = String(req.params.id || "");
  const item = listFiles().find((entry) => entry.id === wanted || fileKey(entry) === wanted);
  if (!item) {
    return res.status(404).json({ error: "搵唔到檔案" });
  }
  if (item.kind === "document") {
    return res.status(404).json({ error: "呢個唔係相片" });
  }

  try {
    const filePath = await ensureDerived(item, kind);
    res.setHeader("Content-Type", "image/jpeg");
    res.setHeader("Cache-Control", "public, max-age=604800");
    return res.sendFile(filePath);
  } catch (err) {
    console.warn(`${kind} failed for ${wanted}: ${err.message}`);
    if (err.code === "ENOENT") {
      return res.status(404).json({ error: "檔案已唔存在" });
    }
    return res.status(500).json({ error: "未能產生預覽" });
  }
}

app.get("/api/files/:id/thumb", (req, res) => {
  sendDerivedImage(req, res, "thumb");
});

app.get("/api/files/:id/preview", (req, res) => {
  sendDerivedImage(req, res, "preview");
});

app.get("/api/files/:id/download", (req, res) => {
  const item = listFiles().find((entry) => entry.id === req.params.id);
  if (!item) {
    return res.status(404).json({ error: "搵唔到檔案" });
  }

  const filePath = path.join(UPLOAD_DIR, item.filename);
  if (!fs.existsSync(filePath)) {
    return res.status(404).json({ error: "檔案已唔存在" });
  }

  res.setHeader("Content-Type", item.mimeType || "application/octet-stream");
  res.setHeader("Content-Disposition", contentDisposition(item.originalName || item.filename));
  res.sendFile(filePath);
});

app.get("/api/files", (_req, res) => {
  res.json({ files: listFiles() });
});

app.post("/api/files", upload.array("files", 20), (req, res) => {
  const files = req.files || [];
  if (!files.length) {
    return res.status(400).json({ error: "未揀到檔案" });
  }

  const added = files.map(toRecord);
  writeManifest([...added, ...readManifest()]);
  added.forEach(queueThumb);
  res.status(201).json({ files: added });
});

app.delete("/api/files/:id", requireDeletePassword, (req, res) => {
  const item = deleteById(req.params.id);
  if (!item) {
    return res.status(404).json({ error: "搵唔到檔案" });
  }
  res.json({ ok: true });
});

app.post("/api/files/:id/delete", requireDeletePassword, (req, res) => {
  const item = deleteById(req.params.id);
  if (!item) {
    return res.status(404).json({ error: "搵唔到檔案" });
  }
  res.json({ ok: true });
});

app.post("/api/files/:id/rename", (req, res) => {
  const name = req.body && typeof req.body === "object" ? req.body.name : "";
  const result = renameById(req.params.id, name);
  if (result.error === "not_found") {
    return res.status(404).json({ error: "搵唔到檔案" });
  }
  if (result.error === "invalid_name") {
    return res.status(400).json({ error: "請輸入有效檔名" });
  }
  res.json({ ok: true, file: result.item });
});

// Backward-compatible photo endpoints
app.get("/api/photos", (_req, res) => {
  const photos = listFiles().filter((item) => item.kind === "photo");
  res.json({ photos });
});

app.post("/api/photos", upload.array("photos", 20), (req, res) => {
  const files = req.files || [];
  if (!files.length) {
    return res.status(400).json({ error: "未揀到相片" });
  }

  const added = files.map(toRecord);
  writeManifest([...added, ...readManifest()]);
  added.forEach(queueThumb);
  res.status(201).json({ photos: added, files: added });
});

app.delete("/api/photos/:id", requireDeletePassword, (req, res) => {
  const item = deleteById(req.params.id);
  if (!item) {
    return res.status(404).json({ error: "搵唔到相片" });
  }
  res.json({ ok: true });
});

/* ---------- Tutoring Centre API (cloud JSON storage) ---------- */
const TUTOR_DIR = path.join(UPLOAD_DIR, "tutor");
if (!fs.existsSync(TUTOR_DIR)) fs.mkdirSync(TUTOR_DIR, { recursive: true });

function tutorFile(name) { return path.join(TUTOR_DIR, name); }

function readTutorJSON(name) {
  try {
    const p = tutorFile(name);
    if (!fs.existsSync(p)) return name === "info.json" ? {} : [];
    const data = JSON.parse(fs.readFileSync(p, "utf8"));
    return data;
  } catch { return name === "info.json" ? {} : []; }
}

function writeTutorJSON(name, data) {
  fs.writeFileSync(tutorFile(name), JSON.stringify(data, null, 2), "utf8");
}

app.get("/api/tutor/courses", (_req, res) => {
  res.json({ courses: readTutorJSON("courses.json") });
});

app.post("/api/tutor/courses", (req, res) => {
  const courses = readTutorJSON("courses.json");
  const body = req.body || {};
  if (body.id) {
    const idx = courses.findIndex((c) => c.id === body.id);
    if (idx >= 0) {
      courses[idx] = { ...courses[idx], ...body, updatedAt: Date.now() };
    } else {
      return res.status(404).json({ error: "搵唔到課程" });
    }
  } else {
    courses.push({
      id: `crs-${Date.now()}-${crypto.randomBytes(4).toString("hex")}`,
      ...body,
      createdAt: Date.now(),
    });
  }
  writeTutorJSON("courses.json", courses);
  res.json({ ok: true, courses });
});

app.delete("/api/tutor/courses/:id", requireDeletePassword, (req, res) => {
  let courses = readTutorJSON("courses.json");
  const before = courses.length;
  courses = courses.filter((c) => c.id !== req.params.id);
  if (courses.length === before) return res.status(404).json({ error: "搵唔到課程" });
  writeTutorJSON("courses.json", courses);
  res.json({ ok: true });
});

app.get("/api/tutor/announcements", (_req, res) => {
  const items = readTutorJSON("announcements.json");
  items.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  res.json({ announcements: items });
});

app.post("/api/tutor/announcements", (req, res) => {
  const items = readTutorJSON("announcements.json");
  const body = req.body || {};
  if (body.id) {
    const idx = items.findIndex((a) => a.id === body.id);
    if (idx >= 0) {
      items[idx] = { ...items[idx], ...body, updatedAt: Date.now() };
    } else {
      return res.status(404).json({ error: "搵唔到公告" });
    }
  } else {
    items.push({
      id: `ann-${Date.now()}-${crypto.randomBytes(4).toString("hex")}`,
      ...body,
      createdAt: Date.now(),
    });
  }
  writeTutorJSON("announcements.json", items);
  res.json({ ok: true, announcements: items });
});

app.delete("/api/tutor/announcements/:id", requireDeletePassword, (req, res) => {
  let items = readTutorJSON("announcements.json");
  const before = items.length;
  items = items.filter((a) => a.id !== req.params.id);
  if (items.length === before) return res.status(404).json({ error: "搵唔到公告" });
  writeTutorJSON("announcements.json", items);
  res.json({ ok: true });
});

app.get("/api/tutor/info", (_req, res) => {
  res.json({ info: readTutorJSON("info.json") });
});

app.post("/api/tutor/info", (req, res) => {
  const info = { ...readTutorJSON("info.json"), ...req.body, updatedAt: Date.now() };
  writeTutorJSON("info.json", info);
  res.json({ ok: true, info });
});

app.get("/api/tutor/teachers", (_req, res) => {
  const teachers = readTutorJSON("teachers.json");
  teachers.sort((a, b) => (a.name || "").localeCompare(b.name || "", "zh-Hant"));
  res.json({ teachers });
});

app.post("/api/tutor/teachers", (req, res) => {
  const teachers = readTutorJSON("teachers.json");
  const body = req.body || {};
  if (!body.name || !String(body.name).trim()) {
    return res.status(400).json({ error: "請填寫導師姓名" });
  }

  if (body.id) {
    const idx = teachers.findIndex((t) => t.id === body.id);
    if (idx >= 0) {
      teachers[idx] = { ...teachers[idx], ...body, updatedAt: Date.now() };
    } else {
      return res.status(404).json({ error: "搵唔到導師" });
    }
  } else {
    teachers.push({
      id: `tch-${Date.now()}-${crypto.randomBytes(4).toString("hex")}`,
      name: String(body.name).trim(),
      subject: body.subject || "",
      qualification: body.qualification || "",
      experience: body.experience || "",
      bio: body.bio || "",
      photoUrl: body.photoUrl || "",
      createdAt: Date.now(),
    });
  }
  writeTutorJSON("teachers.json", teachers);
  res.json({ ok: true, teachers });
});

app.delete("/api/tutor/teachers/:id", requireDeletePassword, (req, res) => {
  let teachers = readTutorJSON("teachers.json");
  const before = teachers.length;
  teachers = teachers.filter((t) => t.id !== req.params.id);
  if (teachers.length === before) return res.status(404).json({ error: "搵唔到導師" });
  writeTutorJSON("teachers.json", teachers);
  res.json({ ok: true });
});

app.get("/api/stats", (_req, res) => {
  res.json(publicStats(readStats()));
});

app.post("/api/stats/visit", (req, res) => {
  const stats = readStats();
  let visitorId = visitorIdFromCookie(req);
  const now = Date.now();
  const isNew = !visitorId || !stats.visitors[visitorId];

  if (!visitorId) {
    visitorId = crypto.randomBytes(12).toString("hex");
  }

  stats.pageViews += 1;
  if (isNew) {
    stats.uniqueVisitors += 1;
  }
  stats.visitors[visitorId] = now;
  writeStats(stats);
  setVisitorCookie(res, visitorId);
  res.json(publicStats(stats));
});

app.post("/api/stats/preview", (req, res) => {
  const id = String(req.body?.id || "").trim();
  if (!id) {
    return res.status(400).json({ error: "未指定檔案" });
  }

  const exists = readManifest().some((entry) => entry.id === id);
  if (!exists) {
    return res.status(404).json({ error: "搵唔到檔案" });
  }

  const stats = readStats();
  stats.filePreviews += 1;
  stats.files[id] = (Number(stats.files[id]) || 0) + 1;
  writeStats(stats);
  res.json({ ...publicStats(stats), previewCount: stats.files[id] });
});

app.get("/api/health", (_req, res) => {
  const stats = readStats();
  res.json({
    ok: true,
    service: "yunlu-upload",
    dataDir: UPLOAD_DIR,
    files: readManifest().length,
    pageViews: stats.pageViews,
    uniqueVisitors: stats.uniqueVisitors,
    filePreviews: stats.filePreviews,
  });
});

app.use((err, _req, res, _next) => {
  if (err instanceof multer.MulterError) {
    if (err.code === "LIMIT_FILE_SIZE") {
      return res.status(400).json({ error: "檔案太大，上限 25MB" });
    }
    return res.status(400).json({ error: err.message });
  }
  res.status(400).json({ error: err.message || "上載失敗" });
});

app.listen(PORT, "0.0.0.0", () => {
  console.log(`Yunlu upload running at http://0.0.0.0:${PORT}`);
  console.log(`Data directory: ${UPLOAD_DIR}`);
  backfillThumbs().catch((err) => {
    console.warn(`thumbnail backfill failed: ${err.message}`);
  });
});
