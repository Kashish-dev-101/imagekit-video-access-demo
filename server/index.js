// Demo backend: the parts your own backend would own.
//
//   POST /api/login         pick a demo user (stands in for your real login)
//   GET  /api/me            who is logged in
//   POST /api/upload-token  authorise a browser upload (ImageKit Upload API V2, signed JWT)
//   POST /api/sign          THE ACCESS CHECK: sign a playback URL only if the user may watch it
//   GET  /api/videos        list videos in a destination (home feed or a site)
//   POST /api/thumbnail     choose a video's thumbnail: first frame, a picked frame or an uploaded image
//   GET  /api/transcript    a video's transcript (timed lines + plain text), in the original or a translated language
//   GET  /api/search        find videos by what is said in them, across everything the user may watch
//
// The ImageKit private key is used only in this file. It never reaches the browser.

const path = require("path");
const fs = require("fs");
const crypto = require("crypto");
const express = require("express");
const jwt = require("jsonwebtoken");
require("dotenv").config({ path: path.join(__dirname, "..", ".env") });

const {
  IMAGEKIT_PUBLIC_KEY,
  IMAGEKIT_PRIVATE_KEY,
  IMAGEKIT_URL_ENDPOINT, // e.g. https://ik.imagekit.io/your_imagekit_id
  DEMO_ROOT_FOLDER = "/video-demo",
  SIGNED_URL_TTL_SECONDS = "300",
  PORT = "3000",
  ACCESS_CODE = "", // set it on a shared/hosted demo: visitors enter it before picking a user
  MAX_UPLOAD_MB = "100",
  THUMBNAIL_FIELD = "thumbnail", // custom metadata field that stores each video's thumbnail choice
} = process.env;

for (const [name, value] of Object.entries({ IMAGEKIT_PUBLIC_KEY, IMAGEKIT_PRIVATE_KEY, IMAGEKIT_URL_ENDPOINT })) {
  if (!value) {
    console.error(`Missing ${name}. Copy .env.example to .env and fill it in.`);
    process.exit(1);
  }
}

const URL_ENDPOINT = IMAGEKIT_URL_ENDPOINT.replace(/\/$/, "");

// ─── Demo data ───────────────────────────────────────────────────────────────
// In a real app these come from your own user and site tables.

const USERS = {
  priya: { id: "priya", name: "Priya Shah", title: "Sales Director", sites: ["site-a"] },
  alex: { id: "alex", name: "Alex Kim", title: "Engineer", sites: [] },
};

// A destination is where a video is posted. Each maps to one ImageKit folder.
const DESTINATIONS = {
  home: { id: "home", label: "Home feed", folder: `${DEMO_ROOT_FOLDER}/public`, private: false, site: null },
  "site-a": { id: "site-a", label: "Sales Kick-off", folder: `${DEMO_ROOT_FOLDER}/site-a`, private: true, site: "site-a" },
};

function canView(user, destination) {
  if (!destination.site) return true; // home feed: any signed-in user
  return user.sites.includes(destination.site); // site: members only
}

// Who may change a video's thumbnail: on a site, its members; on the home feed, the person who posted it.
function canEdit(user, destination, uploaderId) {
  return destination.site ? canView(user, destination) : uploaderId === user.id;
}

function uploaderOf(file) {
  return (file.tags || []).find((t) => t.startsWith("uploaded-by-"))?.slice(12);
}

function destinationForPath(filePath) {
  return Object.values(DESTINATIONS).find((d) => filePath.startsWith(d.folder + "/"));
}

// ─── App setup ───────────────────────────────────────────────────────────────

const app = express();
app.use(express.json());
app.use(express.static(path.join(__dirname, "..", "public")));

// Access code for a shared demo. The cookie holds a hash of the code (keyed with the private key),
// so it can't be guessed and stops working if the code changes. No code set = open (local use).
const ACCESS_TOKEN = ACCESS_CODE ? crypto.createHmac("sha256", IMAGEKIT_PRIVATE_KEY).update(ACCESS_CODE).digest("hex") : "";

function readCookie(req, name) {
  const match = (req.headers.cookie || "").match(new RegExp(`(?:^|;\\s*)${name}=([^;]+)`));
  return match ? decodeURIComponent(match[1]) : undefined;
}

function hasAccess(req) {
  if (!ACCESS_TOKEN) return true;
  const given = readCookie(req, "demo_access") || "";
  return given.length === ACCESS_TOKEN.length && crypto.timingSafeEqual(Buffer.from(given), Buffer.from(ACCESS_TOKEN));
}

// Demo session: a plain cookie holding the user id. Replace with your real session.
function readUser(req) {
  if (!hasAccess(req)) return undefined;
  const id = readCookie(req, "demo_user");
  return id ? USERS[id] : undefined;
}

app.post("/api/access", (req, res) => {
  const code = String(req.body?.code || "");
  const ok = ACCESS_CODE && code.length === ACCESS_CODE.length && crypto.timingSafeEqual(Buffer.from(code), Buffer.from(ACCESS_CODE));
  if (!ok) return res.status(401).json({ message: "Wrong access code" });
  const secure = req.headers["x-forwarded-proto"] === "https" ? "; Secure" : "";
  res.setHeader("Set-Cookie", `demo_access=${ACCESS_TOKEN}; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000${secure}`);
  res.json({ ok: true });
});

function requireUser(req, res, next) {
  const user = readUser(req);
  if (!user) return res.status(401).json({ message: "Not signed in" });
  req.user = user;
  next();
}

app.post("/api/login", (req, res) => {
  if (!hasAccess(req)) return res.status(401).json({ message: "Enter the access code first", needsCode: true });
  const user = USERS[req.body?.userId];
  if (!user) return res.status(400).json({ message: "Unknown user" });
  res.setHeader("Set-Cookie", `demo_user=${user.id}; Path=/; HttpOnly; SameSite=Lax`);
  res.json(user);
});

app.get("/api/me", (req, res) => {
  if (!hasAccess(req)) return res.json({ needsCode: true });
  const user = readUser(req);
  res.json({
    user: user || null,
    users: Object.values(USERS),
    destinations: Object.values(DESTINATIONS),
    imagekitId: new URL(URL_ENDPOINT).pathname.split("/").filter(Boolean)[0], // the player needs the ImageKit ID
  });
});

// ─── Upload: authorise a direct browser → ImageKit upload ───────────────────
// The server, not the browser, decides the folder and whether the file is private.
// ImageKit checks that the upload request matches what was signed.

// With thumbnailFor (a video's fileId) it authorises a thumbnail image instead:
// stored in the video's folder under thumbnails/, with the same privacy as the video.

app.post("/api/upload-token", requireUser, async (req, res) => {
  const { fileName, destinationId, thumbnailFor } = req.body || {};
  if (!fileName) return res.status(400).json({ message: "fileName is required" });

  let uploadPayload;
  if (thumbnailFor) {
    const check = await videoForEdit(req.user, thumbnailFor);
    if (check.error) return res.status(check.status).json({ message: check.error });
    uploadPayload = {
      fileName,
      folder: `${check.destination.folder}/thumbnails`,
      useUniqueFileName: "true",
      isPrivateFile: String(check.destination.private),
      tags: `uploaded-by-${req.user.id},thumbnail-for-${thumbnailFor}`,
      checks: `"file.mime" : "image"`, // ImageKit rejects anything that isn't an image (it reads the file's bytes)
    };
  } else {
    const destination = DESTINATIONS[destinationId];
    if (!destination) return res.status(400).json({ message: "destinationId is required" });
    if (!canView(req.user, destination)) {
      return res.status(403).json({ message: `${req.user.name} is not a member of ${destination.label}` });
    }
    // Upload API V2: every value is a string, and the same fields are sent with the file.
    uploadPayload = {
      fileName,
      folder: destination.folder,
      useUniqueFileName: "true",
      isPrivateFile: String(destination.private),
      tags: `uploaded-by-${req.user.id}`,
      checks: `"file.size" <= "${Number(MAX_UPLOAD_MB) || 100}mb"`, // ImageKit refuses larger files
    };
  }

  const token = jwt.sign(uploadPayload, IMAGEKIT_PRIVATE_KEY, {
    expiresIn: 600, // ImageKit allows at most 3600 s
    header: { alg: "HS256", typ: "JWT", kid: IMAGEKIT_PUBLIC_KEY },
  });

  console.log(`[upload] ${req.user.name} → ${uploadPayload.folder} (${uploadPayload.isPrivateFile === "true" ? "private" : "public"})`);
  res.json({ token, uploadPayload });
});

// ─── Playback: the access check ──────────────────────────────────────────────
// The ImageKit player calls this (through signerFn) for every file it loads:
// the video, its poster, seek thumbnails and subtitles.

function signUrl(url, ttlSeconds) {
  // Same steps as ImageKit's documented signing pseudo-code.
  const expiry = Math.floor(Date.now() / 1000) + ttlSeconds;
  const toSign = url.slice(URL_ENDPOINT.length + 1) + expiry; // path (+ query) after "<endpoint>/"
  const signature = crypto.createHmac("sha1", IMAGEKIT_PRIVATE_KEY).update(toSign).digest("hex");
  const separator = url.includes("?") ? "&" : "?";
  return { signedUrl: `${url}${separator}ik-t=${expiry}&ik-s=${signature}`, expiry };
}

// The player (1.0.0-beta.9) builds poster and seek-thumbnail URLs from the
// already-signed video URL, so they arrive carrying the video's ik-t / ik-s.
// ImageKit reads the first pair, so drop any existing signature before re-signing.
function stripSignature(url) {
  const [base, query = ""] = url.split("?");
  const kept = query.split("&").filter((p) => p && !/^ik-(t|s)=/.test(p));
  return kept.length ? `${base}?${kept.join("&")}` : base;
}

app.post("/api/sign", requireUser, (req, res) => {
  const { ttl } = req.body || {};
  const url = typeof req.body?.url === "string" ? stripSignature(req.body.url) : undefined;
  if (typeof url !== "string" || !url.startsWith(URL_ENDPOINT + "/")) {
    return res.status(400).type("text").send("Only URLs on this account's endpoint are signed");
  }

  // Which file is this? Strip the endpoint, any transformation segment and the query.
  let filePath = new URL(url).pathname.slice(new URL(URL_ENDPOINT).pathname.length);
  filePath = decodeURIComponent(filePath.replace(/^\/tr:[^/]+/, ""));
  const destination = destinationForPath(filePath);

  if (!destination) {
    console.log(`[sign] DENY ${req.user.name}: ${filePath} is outside the demo folders`);
    return res.status(403).type("text").send("This file is not part of the demo");
  }
  if (!canView(req.user, destination)) {
    console.log(`[sign] DENY ${req.user.name}: not a member of ${destination.label}`);
    return res.status(403).type("text").send(`${req.user.name} is not a member of ${destination.label}`);
  }

  const ttlSeconds = Math.min(Math.max(Number(ttl) || Number(SIGNED_URL_TTL_SECONDS), 30), 3600);
  const { signedUrl, expiry } = signUrl(url, ttlSeconds);
  console.log(`[sign] ALLOW ${req.user.name}: ${filePath.split("/").pop()} for ${ttlSeconds}s`);
  res.setHeader("X-Link-Expires-At", String(expiry));
  res.type("text").send(signedUrl);
});

// ─── List videos in a destination ────────────────────────────────────────────
// Returns plain (unsigned) URLs. Private ones only play once /api/sign approves them.

async function listVideoFiles(destination) {
  const params = new URLSearchParams({ path: destination.folder, type: "file", sort: "DESC_CREATED", limit: "50" });
  const response = await imagekitApi(`/v1/files?${params}`);
  if (!response.ok) throw new Error(`ImageKit list failed (${response.status})`);
  const files = await response.json();
  return files.filter((f) => f.fileType === "non-image" && (f.mime || "").startsWith("video/"));
}

app.get("/api/videos", requireUser, async (req, res) => {
  const destination = DESTINATIONS[req.query.destinationId];
  if (!destination) return res.status(400).json({ message: "Unknown destination" });

  let files;
  try {
    files = await listVideoFiles(destination);
  } catch (err) {
    return res.status(502).json({ message: err.message });
  }
  const videos = files
    .map((f) => ({
      fileId: f.fileId,
      name: f.name,
      url: `${URL_ENDPOINT}${f.filePath}`,
      isPrivateFile: f.isPrivateFile,
      createdAt: f.createdAt,
      // Captions and chapters need speech. null = metadata not read yet, so let the player try.
      hasAudio: f.audioCodec ? true : f.duration ? false : null,
      duration: f.duration || null,
      uploadedBy: USERS[uploaderOf(f)]?.name || "Unknown",
      canEditThumbnail: canEdit(req.user, destination, uploaderOf(f)),
      thumbnail: thumbnailView(`${URL_ENDPOINT}${f.filePath}`, savedThumbnail(f)),
    }));

  res.json({ destination, viewerIsMember: canView(req.user, destination), videos });
});

// ─── Transcripts and search ─────────────────────────────────────────────────
// ImageKit's AI captions are a WebVTT file: <video URL>/ik-gensubtitle.vtt, and ?tr=lang-<code> for a
// translation. Requesting it makes ImageKit generate it if it doesn't exist yet (tested: a 30 s video that
// had never been played came back in about 13 s), so the backend can index a video right after upload.
// The transcript is the same text without the timings. Your app would send it to its own search service;
// here a small in-memory index stands in for that.

const transcriptCache = new Map(); // "<fileId>:<lang>" → { lines, status }
const LANG_CODE = /^[a-z]{2,3}(-[A-Za-z]{2,4})?$/;

function parseVtt(vtt) {
  const toSeconds = (t) => t.split(":").reduce((sum, part) => sum * 60 + Number(part), 0);
  return vtt
    .split(/\r?\n\r?\n/)
    .map((block) => {
      const rows = block.split(/\r?\n/);
      const timing = rows.findIndex((r) => r.includes("-->"));
      if (timing === -1) return null;
      const [start, end] = rows[timing].split("-->").map((t) => toSeconds(t.trim().split(" ")[0]));
      const text = rows.slice(timing + 1).join(" ").replace(/<[^>]+>/g, "").trim();
      return text ? { start, end, text } : null;
    })
    .filter(Boolean);
}

async function getTranscript(file, lang) {
  const key = `${file.fileId}:${lang || "orig"}`;
  const cached = transcriptCache.get(key);
  if (cached && cached.status === "ready") return cached;

  let url = `${URL_ENDPOINT}${file.filePath}/ik-gensubtitle.vtt`;
  if (lang) url += `?tr=lang-${lang}`;
  const started = Date.now();
  const response = await fetch(signUrl(url, 120).signedUrl); // private videos too: the backend signs its own request
  const seconds = ((Date.now() - started) / 1000).toFixed(1);
  let entry;
  if (response.ok && (response.headers.get("content-type") || "").includes("vtt")) {
    entry = { status: "ready", lines: parseVtt(await response.text()), seconds };
  } else {
    const reason = response.headers.get("ik-error") || `ImageKit returned ${response.status}`;
    entry = { status: /audio/i.test(reason) ? "no-speech" : "pending", lines: [], reason, seconds };
  }
  transcriptCache.set(key, entry);
  console.log(`[transcript] ${file.name} (${lang || "original"}): ${entry.status}, ${entry.lines.length} lines in ${seconds}s`);
  return entry;
}

async function fileForView(user, fileId) {
  if (typeof fileId !== "string" || !/^[A-Za-z0-9]+$/.test(fileId)) return { status: 400, error: "Bad fileId" };
  const response = await imagekitApi(`/v1/files/${fileId}/details`);
  if (!response.ok) return { status: 404, error: "Video not found" };
  const file = await response.json();
  const destination = destinationForPath(file.filePath);
  if (!destination) return { status: 403, error: "This video is not part of the demo" };
  if (!canView(user, destination)) return { status: 403, error: `${user.name} is not a member of ${destination.label}` };
  return { file, destination };
}

app.get("/api/transcript", requireUser, async (req, res) => {
  const lang = req.query.lang || "";
  if (lang && !LANG_CODE.test(lang)) return res.status(400).json({ message: "Bad language code" });
  const check = await fileForView(req.user, req.query.fileId);
  if (check.error) return res.status(check.status).json({ message: check.error });
  if (!check.file.audioCodec && check.file.duration) return res.json({ status: "no-speech", lines: [], text: "" });

  const t = await getTranscript(check.file, lang);
  res.json({ status: t.status, reason: t.reason, seconds: t.seconds, lines: t.lines, text: t.lines.map((l) => l.text).join(" ") });
});

app.get("/api/search", requireUser, async (req, res) => {
  const q = String(req.query.q || "").trim().toLowerCase();
  const lang = req.query.lang || "";
  if (q.length < 2) return res.status(400).json({ message: "Type at least 2 characters" });
  if (lang && !LANG_CODE.test(lang)) return res.status(400).json({ message: "Bad language code" });

  // Only destinations this user may watch: search never leaks a private site's words.
  const visible = Object.values(DESTINATIONS).filter((d) => canView(req.user, d));
  const terms = q.split(/\s+/);
  const results = [];
  for (const destination of visible) {
    for (const file of await listVideoFiles(destination)) {
      if (!file.audioCodec && file.duration) continue; // silent: nothing to search
      const t = await getTranscript(file, lang);
      const matches = t.lines.filter((l) => terms.every((term) => l.text.toLowerCase().includes(term)));
      const inTitle = terms.every((term) => file.name.toLowerCase().includes(term));
      if (matches.length || inTitle) {
        results.push({ fileId: file.fileId, name: file.name, destinationId: destination.id, destination: destination.label, matches, inTitle });
      }
    }
  }
  results.sort((a, b) => b.matches.length - a.matches.length);
  console.log(`[search] ${req.user.name} "${q}" (${lang || "original"}): ${results.length} videos`);
  res.json({ query: q, lang, searched: visible.map((d) => d.label), results });
});

// ─── Thumbnails ──────────────────────────────────────────────────────────────
// ImageKit makes a thumbnail from the video itself: <video URL>/ik-thumbnail.jpg (first frame).
// so-<seconds> picks another frame. Thumbnails accept w, h, ar, c, cm and fo with a fixed
// position (center, top, …); fo-auto (smart crop) works only on images, so it is used for uploads.
// Your app would keep the choice in its own video table. Here it is saved on the video itself in
// ImageKit, as JSON in a custom metadata field (default name "thumbnail"; create it once in the
// dashboard or with the Custom Metadata Fields API). That keeps the demo stateless, so it runs on
// serverless hosts too.

// The List Files API shows a metadata change after a minute or two, so recent saves are also kept
// in memory and win until the list catches up.
const recentThumbnails = new Map(); // fileId → choice

function savedThumbnail(file) {
  if (recentThumbnails.has(file.fileId)) return recentThumbnails.get(file.fileId);
  const raw = file.customMetadata?.[THUMBNAIL_FIELD];
  if (!raw) return undefined;
  try {
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
}

// Tile shapes for carousels and small players.
const SHAPES = { "16-9": "w-480,ar-16-9", "1-1": "w-320,ar-1-1", "4-5": "w-320,ar-4-5" };
const FRAME_FOCUS = ["center", "top", "bottom", "left", "right"];

// Builds the (unsigned) poster and tile URLs. Private ones are signed through /api/sign like everything else.
function thumbnailView(videoUrl, choice = { mode: "auto" }) {
  const { mode, seconds, imagePath, shape = "16-9", focus = "center" } = choice;
  const source = mode === "image" ? `${URL_ENDPOINT}${imagePath}` : `${videoUrl}/ik-thumbnail.jpg`;
  const frame = mode === "frame" ? [`so-${seconds}`] : [];
  const withTr = (parts) => (parts.length ? `${source}?tr=${parts.join(",")}` : source);
  return {
    ...choice,
    shape,
    focus: mode === "image" ? "auto" : focus,
    posterUrl: mode === "image" ? withTr(["w-1280", "c-at_max"]) : withTr(frame),
    tileUrl: withTr([...frame, SHAPES[shape], mode === "image" ? "fo-auto" : `fo-${focus}`]),
  };
}

function imagekitApi(apiPath, { method = "GET", body } = {}) {
  const auth = Buffer.from(`${IMAGEKIT_PRIVATE_KEY}:`).toString("base64");
  const headers = { Authorization: `Basic ${auth}` };
  if (body) headers["Content-Type"] = "application/json";
  return fetch(`https://api.imagekit.io${apiPath}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
}

// Looks the video up in ImageKit (never trust the browser about where a file lives) and checks edit rights.
async function videoForEdit(user, fileId) {
  if (typeof fileId !== "string" || !/^[A-Za-z0-9]+$/.test(fileId)) return { status: 400, error: "Bad fileId" };
  const response = await imagekitApi(`/v1/files/${fileId}/details`);
  if (!response.ok) return { status: 404, error: "Video not found" };
  const file = await response.json();
  const destination = destinationForPath(file.filePath);
  if (!destination) return { status: 403, error: "This video is not part of the demo" };
  if (!canEdit(user, destination, uploaderOf(file))) {
    const who = destination.site ? `members of ${destination.label}` : "the person who posted it";
    return { status: 403, error: `Only ${who} can change this thumbnail` };
  }
  return { file, destination };
}

// dryRun: true returns the URLs without saving, for the preview in the edit dialog.
app.post("/api/thumbnail", requireUser, async (req, res) => {
  const { fileId, mode, seconds, imagePath, shape = "16-9", focus = "center", dryRun } = req.body || {};
  const check = await videoForEdit(req.user, fileId);
  if (check.error) {
    console.log(`[thumbnail] DENY ${req.user.name}: ${check.error}`);
    return res.status(check.status).json({ message: check.error });
  }
  const { file, destination } = check;

  if (!SHAPES[shape]) return res.status(400).json({ message: "Unknown tile shape" });
  const choice = { mode, shape };
  if (mode === "frame") {
    const s = Math.round(Number(seconds) * 10) / 10;
    if (!(s >= 0) || (file.duration && s > file.duration)) return res.status(400).json({ message: "That time is outside the video" });
    if (!FRAME_FOCUS.includes(focus)) return res.status(400).json({ message: "Unknown focus" });
    Object.assign(choice, { seconds: s, focus });
  } else if (mode === "image") {
    // Only images in this video's own thumbnails folder, so a private video can't borrow another site's image.
    if (typeof imagePath !== "string" || !imagePath.startsWith(`${destination.folder}/thumbnails/`) || imagePath.includes("..")) {
      return res.status(400).json({ message: "Thumbnail image must be in this video's thumbnails folder" });
    }
    choice.imagePath = imagePath;
  } else if (mode === "auto") {
    choice.focus = FRAME_FOCUS.includes(focus) ? focus : "center";
  } else {
    return res.status(400).json({ message: "mode must be auto, frame or image" });
  }

  const view = thumbnailView(`${URL_ENDPOINT}${file.filePath}`, choice);
  if (dryRun) return res.json(view);

  const saved = { ...choice, updatedBy: req.user.id, updatedAt: new Date().toISOString() };
  const update = await imagekitApi(`/v1/files/${fileId}/details`, {
    method: "PATCH",
    body: { customMetadata: { [THUMBNAIL_FIELD]: JSON.stringify(saved) } },
  });
  if (!update.ok) {
    const detail = await update.text();
    console.log(`[thumbnail] save failed (${update.status}): ${detail}`);
    return res.status(502).json({ message: `Couldn't save the thumbnail choice in ImageKit (${update.status}). Is the "${THUMBNAIL_FIELD}" custom metadata field created?` });
  }
  recentThumbnails.set(fileId, saved);
  console.log(`[thumbnail] ${req.user.name} set ${file.name} → ${mode}${mode === "frame" ? ` at ${choice.seconds}s` : ""}, tile ${shape}`);
  res.json(thumbnailView(`${URL_ENDPOINT}${file.filePath}`, saved));
});

module.exports = app;

// `npm start` runs this file directly. Serverless hosts (netlify/functions/api.js) import the app instead.
if (require.main === module) {
  app.listen(Number(PORT), () => {
    console.log(`Demo running at http://localhost:${PORT}`);
  });
}
