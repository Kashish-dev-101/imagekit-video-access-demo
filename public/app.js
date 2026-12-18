// Front end of the demo: what would live in your web app.
// The ImageKit player never sees the user. signerFn (below) asks our backend
// to sign each file the player loads, and the browser's session cookie tells
// the backend who is asking.

import { videoPlayer } from "https://esm.sh/@imagekit/video-player@1.0.0-beta.9";

let IMAGEKIT_ID; // the "your_imagekit_id" part of the URL endpoint, sent by the backend from .env

const els = {
  userSelect: document.querySelector("#user-select"),
  navItems: document.querySelectorAll(".nav-item"),
  breadcrumb: document.querySelector("#breadcrumb"),
  title: document.querySelector("#page-title"),
  meta: document.querySelector("#page-meta"),
  note: document.querySelector("#access-note"),
  composer: document.querySelector("#composer"),
  composerAvatar: document.querySelector("#composer-avatar"),
  composerSub: document.querySelector("#composer-sub"),
  fileInput: document.querySelector("#file-input"),
  fileLabel: document.querySelector("#file-label"),
  uploadBtn: document.querySelector("#upload-btn"),
  progress: document.querySelector("#progress"),
  progressBar: document.querySelector("#progress-bar"),
  uploadStatus: document.querySelector("#upload-status"),
  feed: document.querySelector("#feed"),
  ttl: document.querySelector("#ttl-select"),
  techToggle: document.querySelector("#tech-toggle"),
  log: document.querySelector("#log"),
  lastLink: document.querySelector("#last-link"),
  lastLinkMeta: document.querySelector("#last-link-meta"),
  copyLink: document.querySelector("#copy-link"),
  openLink: document.querySelector("#open-link"),
  langSelect: document.querySelector("#lang-select"),
  featureBoxes: document.querySelectorAll("#feature-list input"),
  hotkeyHint: document.querySelector("#hotkey-hint"),
  searchForm: document.querySelector("#search-form"),
  searchInput: document.querySelector("#search-input"),
  searchResults: document.querySelector("#search-results"),
};

const state = { user: null, users: [], destinations: [], current: "home", players: [], playersById: {}, lastSignedVideoUrl: null };

// ─── Activity log ────────────────────────────────────────────────────────────

function log(message, kind = "info", tech) {
  const entry = document.createElement("div");
  entry.className = `log-entry ${kind}`;
  entry.innerHTML = `<span class="when">${new Date().toLocaleTimeString()}</span>`;
  entry.append(message);
  els.log.prepend(entry);
  if (tech) {
    const t = document.createElement("div");
    t.className = "log-entry tech";
    t.textContent = tech;
    els.log.prepend(t);
  }
}

els.techToggle.addEventListener("change", () => els.log.classList.toggle("show-tech", els.techToggle.checked));

function initials(name) {
  return name.split(" ").map((p) => p[0]).join("").slice(0, 2).toUpperCase();
}

function resourceKind(url) {
  const p = new URL(url).pathname;
  if (new URL(url).searchParams.get("tr") === "orig-true") return "original file (download)";
  if (p.includes("/thumbnails/")) return "custom thumbnail";
  if (p.endsWith("/ik-thumbnail.jpg")) return /(^|,)ar-/.test(new URL(url).searchParams.get("tr") || "") ? "tile thumbnail" : "poster";
  if (p.includes("seek-thumbnail")) return "seek thumbnails";
  if (p.endsWith(".transcript")) return "AI captions and chapters";
  if (p.endsWith("ik-gensubtitle.vtt")) {
    const lang = new URL(url).searchParams.get("tr")?.match(/lang-(\w+)/)?.[1];
    return `${LANGUAGES[lang] || lang} captions`;
  }
  if (p.endsWith("ik-genchapter.vtt")) {
    const lang = new URL(url).searchParams.get("tr")?.match(/lang-(\w+)/)?.[1];
    return lang ? `${LANGUAGES[lang] || lang} chapters` : "AI chapters";
  }
  if (p.endsWith(".vtt")) return "subtitles";
  return "video";
}

// ─── Player features ────────────────────────────────────────────────────────
// In a real app these would come from the customer's (or the page's) settings.
// Here the panel on the right stands in for them.

const LANGUAGES = { es: "Spanish", fr: "French", de: "German", hi: "Hindi", ja: "Japanese" };
const SETTINGS_KEY = "player-features";

function readFeatures() {
  const f = { language: els.langSelect.value };
  els.featureBoxes.forEach((b) => (f[b.dataset.feature] = b.checked));
  return f;
}

(function restoreFeatures() {
  const saved = JSON.parse(localStorage.getItem(SETTINGS_KEY) || "null");
  if (!saved) return;
  els.langSelect.value = saved.language || "";
  els.featureBoxes.forEach((b) => {
    if (b.dataset.feature in saved) b.checked = saved[b.dataset.feature];
  });
})();

function onFeaturesChanged() {
  const f = readFeatures();
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(f));
  els.hotkeyHint.hidden = !f.hotkeys;
  log("Player features changed, players reloaded", "info", JSON.stringify(f));
  renderFeed();
}
els.langSelect.addEventListener("change", onFeaturesChanged);
els.featureBoxes.forEach((b) => b.addEventListener("change", onFeaturesChanged));

const SPEEDS = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];

// The ImageKit player already handles the arrow keys (seek ±10 s) for
// accessibility. Video.js lets the app add its own keys on top; this set
// follows common player conventions and your app can map any key it wants.
function hotkeys(event) {
  if (event.metaKey || event.ctrlKey || event.altKey) return;
  const player = this;
  const nextSpeed = (dir) => {
    const i = SPEEDS.indexOf(player.playbackRate());
    return SPEEDS[Math.min(SPEEDS.length - 1, Math.max(0, (i === -1 ? 3 : i) + dir))];
  };
  const actions = {
    " ": () => (player.paused() ? player.play() : player.pause()),
    k: () => (player.paused() ? player.play() : player.pause()),
    m: () => player.muted(!player.muted()),
    f: () => (player.isFullscreen() ? player.exitFullscreen() : player.requestFullscreen()),
    c: () => {
      const list = player.textTracks();
      const tracks = [];
      for (let i = 0; i < list.length; i++) if (["subtitles", "captions"].includes(list[i].kind)) tracks.push(list[i]);
      const showing = tracks.find((t) => t.mode === "showing");
      if (showing) showing.mode = "disabled";
      else if (tracks[0]) tracks[0].mode = "showing";
    },
    ">": () => player.playbackRate(nextSpeed(1)),
    "<": () => player.playbackRate(nextSpeed(-1)),
  };
  const fn = actions[event.key] || actions[event.key.toLowerCase()];
  if (fn) {
    event.preventDefault();
    fn();
  }
}

function playerOptions(f, onDenied) {
  const ikOptions = {
    imagekitId: IMAGEKIT_ID,
    seekThumbnails: f.seekThumbnails,
    hideContextMenu: f.hideContextMenu,
    floatingWhenNotVisible: f.floating ? "right" : null,
    signerFn: makeSigner(onDenied),
  };
  if (f.logo) {
    ikOptions.logo = {
      showLogo: true,
      logoImageUrl: "https://ik.imagekit.io/Kashish12345/tr:h-64/Demo-Kit/Images/logos/imagekit-logo-white.png",
      logoOnclickUrl: "https://imagekit.io",
      logoAltText: "ImageKit",
    };
  }
  const videoJsOptions = {
    fluid: true,
    playbackRates: f.speeds ? SPEEDS : undefined,
    userActions: { hotkeys: f.hotkeys ? hotkeys : false },
  };
  return { ikOptions, videoJsOptions };
}

function sourceOptions(video, f) {
  const source = { src: video.url, info: { title: video.name, description: `Posted by ${video.uploadedBy}` } };
  const speech = video.hasAudio !== false; // silent clips have nothing to transcribe
  if (f.captions && speech) {
    const track = { autoGenerate: true, default: !f.language, maxChars: 60, highlightWords: f.highlightWords };
    // Only the viewer's language is requested: each translation is billed per minute.
    if (f.language) track.translations = [{ langCode: f.language, label: LANGUAGES[f.language], default: true }];
    source.textTracks = [track];
  }
  if (f.chapters && speech) source.chapters = true;
  // A chosen thumbnail replaces the player's automatic first frame. The player still signs it through signerFn.
  if (video.thumbnail.mode !== "auto") source.poster = { src: video.thumbnail.posterUrl };
  return source;
}

// ─── Download button ────────────────────────────────────────────────────────
// A Video.js button in the control bar. The download link goes through the same
// signing route as playback, so non-members are refused here too.
//   tr=orig-true            the original file, not the optimised one (signed)
//   ik-attachment=true      ImageKit sends "Content-Disposition: attachment", so the browser saves it
//   ik-attachment-filename  the saved file's name (ImageKit adds the extension)
// ImageKit leaves the ik-attachment parameters out of the signature check (tested):
// sign the URL first, then add them. Signing a URL that contains them returns 403.

const DOWNLOAD_ICON = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 4v11"/><path d="m7 10 5 5 5-5"/><path d="M5 20h14"/></svg>';

function addDownloadButton(player, video, signer) {
  const controlBar = player.getChild("ControlBar");
  const fullscreen = controlBar.getChild("FullscreenToggle");
  const index = fullscreen ? controlBar.children().indexOf(fullscreen) : undefined;
  const button = controlBar.addChild("button", { controlText: "Download video", className: "vjs-download-button" }, index);
  button.el().querySelector(".vjs-icon-placeholder").innerHTML = DOWNLOAD_ICON;

  button.on("click", async () => {
    const name = video.name.replace(/_[A-Za-z0-9_-]{9}(?=\.[^.]+$)/, "").replace(/\.[^.]+$/, "");
    try {
      const signed = await signer(`${video.url}?tr=orig-true`);
      const href = `${signed}&ik-attachment=true&ik-attachment-filename=${encodeURIComponent(name)}`;
      const a = Object.assign(document.createElement("a"), { href, rel: "noopener" });
      document.body.append(a);
      a.click();
      a.remove();
    } catch {
      /* refusal is already logged and shown by the signer */
    }
  });
}

// ─── signerFn: the access check, seen from the browser ──────────────────────
// Called by the player every time it needs a file. Only the URL is passed in;
// our backend gets the user from the session cookie that fetch sends.

function makeSigner(onDenied) {
  return async (url) => {
    const segments = new URL(url).pathname.split("/");
    const fileName = segments.find((s) => /\.(mp4|mov|webm|mkv|avi)$/i.test(s)) || segments.pop();
    const type = resourceKind(url);
    const kind = `${type} of ${fileName.replace(/_[A-Za-z0-9-]{9}(?=\.)/, "")}`;
    const res = await fetch("/api/sign", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url, ttl: Number(els.ttl.value) }),
    });
    const body = await res.text();

    if (!res.ok) {
      log(`Backend refused to sign the ${kind}: ${body}`, "deny", `POST /api/sign → ${res.status}\n${url}`);
      onDenied(body);
      throw new Error(body);
    }

    const expiresAt = Number(res.headers.get("X-Link-Expires-At"));
    const minutes = Math.round((expiresAt * 1000 - Date.now()) / 60000);
    log(`Backend signed the ${kind} for ${state.user.name} (valid ${minutes < 1 ? "under a minute" : minutes + " min"})`, "allow", `POST /api/sign → 200\n${body}`);

    if (type === "video") {
      state.lastSignedVideoUrl = body;
      els.lastLink.hidden = false;
      els.lastLinkMeta.textContent = `Signed for ${state.user.name} · expires at ${new Date(expiresAt * 1000).toLocaleTimeString()}`;
      els.openLink.href = body;
    }
    return body;
  };
}

els.copyLink.addEventListener("click", async () => {
  await navigator.clipboard.writeText(state.lastSignedVideoUrl);
  els.copyLink.textContent = "Copied";
  setTimeout(() => (els.copyLink.textContent = "Copy link"), 1500);
});

// Signing failures surface as rejected promises inside the player; we show our own message instead.
window.addEventListener("unhandledrejection", (e) => {
  if (String(e.reason).includes("Signing failed") || String(e.reason).includes("not a member")) e.preventDefault();
});

// ─── Users and navigation ───────────────────────────────────────────────────

// A shared demo asks for an access code first (the server sets ACCESS_CODE). The page waits here
// until the server accepts it, then carries on as normal.
function askForAccessCode() {
  return new Promise((resolve) => {
    const gate = document.createElement("div");
    gate.className = "access-gate";
    gate.innerHTML = `
      <form class="access-card">
        <h2>Video on ImageKit · Demo</h2>
        <p>Enter the access code you were given.</p>
        <input type="password" name="code" autocomplete="current-password" placeholder="Access code" required autofocus />
        <button type="submit">Open the demo</button>
        <p class="access-error" hidden></p>
      </form>`;
    document.body.append(gate);
    const form = gate.querySelector("form");
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const res = await fetch("/api/access", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ code: form.code.value }) });
      if (res.ok) {
        gate.remove();
        resolve();
      } else {
        const err = gate.querySelector(".access-error");
        err.textContent = (await res.json()).message || "Wrong access code";
        err.hidden = false;
      }
    });
  });
}

async function loadMe() {
  let res = await fetch("/api/me");
  let data = await res.json();
  if (data.needsCode) {
    await askForAccessCode();
    res = await fetch("/api/me");
    data = await res.json();
  }
  Object.assign(state, { user: data.user, users: data.users, destinations: data.destinations });
  IMAGEKIT_ID = data.imagekitId;
  els.userSelect.innerHTML = data.users
    .map((u) => `<option value="${u.id}">${u.name} · ${u.sites.length ? "member of Sales Kick-off" : "not a member"}</option>`)
    .join("");
  if (!state.user) await login(data.users[0].id);
  els.userSelect.value = state.user.id;
}

async function login(userId) {
  const res = await fetch("/api/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ userId }) });
  state.user = await res.json();
}

els.userSelect.addEventListener("change", async () => {
  await login(els.userSelect.value);
  log(`Signed in as ${state.user.name}`);
  render();
});

els.navItems.forEach((btn) =>
  btn.addEventListener("click", () => {
    state.current = btn.dataset.destination;
    render();
  })
);

// ─── Upload: browser → ImageKit directly, authorised by our backend ─────────

els.fileInput.addEventListener("change", () => {
  const file = els.fileInput.files[0];
  els.fileLabel.textContent = file ? `${file.name} · ${(file.size / 1048576).toFixed(1)} MB` : "Choose a video";
});

function setStatus(text, kind = "") {
  els.uploadStatus.textContent = text;
  els.uploadStatus.className = `status ${kind}`;
}

els.uploadBtn.addEventListener("click", async () => {
  const file = els.fileInput.files[0];
  if (!file) return setStatus("Choose a video first.", "err");

  els.uploadBtn.disabled = true;
  setStatus("Asking the backend for permission to upload…");

  try {
    const auth = await fetch("/api/upload-token", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ fileName: file.name, destinationId: state.current }),
    });
    const authBody = await auth.json();
    if (!auth.ok) {
      log(`Backend refused the upload: ${authBody.message}`, "deny");
      throw new Error(authBody.message);
    }
    const { token, uploadPayload } = authBody;
    log(`Backend authorised the upload to ${uploadPayload.folder} (${uploadPayload.isPrivateFile === "true" ? "private" : "public"} file)`, "allow", `JWT issued, fields: ${JSON.stringify(uploadPayload)}`);

    // Same fields that were signed into the JWT, plus the file and the token.
    const form = new FormData();
    form.append("file", file);
    form.append("token", token);
    Object.entries(uploadPayload).forEach(([k, v]) => form.append(k, v));

    setStatus("Uploading to ImageKit…");
    els.progress.hidden = false;
    const uploaded = await uploadWithProgress(form, (share) => (els.progressBar.style.width = `${share * 100}%`));
    log(`Uploaded "${uploaded.name}" straight from the browser to ImageKit`, "info", `fileId ${uploaded.fileId} · ${uploaded.filePath}`);
    setStatus("Posted. ImageKit prepares the video the first time it is played.", "ok");
    indexTranscript(uploaded); // don't wait: the feed can show while the transcript is made
    els.fileInput.value = "";
    els.fileLabel.textContent = "Choose a video";
    await renderFeed();
  } catch (err) {
    setStatus(err.message, "err");
  } finally {
    els.uploadBtn.disabled = false;
    setTimeout(() => (els.progress.hidden = true), 800);
  }
});

function uploadWithProgress(form, onProgress) {
  // XMLHttpRequest, because fetch has no upload progress events.
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", "https://upload.imagekit.io/api/v2/files/upload");
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress(e.loaded / e.total);
    };
    xhr.onload = () => {
      const body = JSON.parse(xhr.responseText || "{}");
      xhr.status < 300 ? resolve(body) : reject(new Error(body.message || `Upload failed (${xhr.status})`));
    };
    xhr.onerror = () => reject(new Error("Network error during upload"));
    onProgress(0);
    xhr.send(form);
  });
}

// ─── Page rendering ─────────────────────────────────────────────────────────

function disposePlayers() {
  state.players.forEach((p) => p.dispose());
  state.players = [];
  state.playersById = {};
}

async function render() {
  const dest = state.destinations.find((d) => d.id === state.current);
  els.navItems.forEach((b) => b.classList.toggle("active", b.dataset.destination === dest.id));
  els.breadcrumb.textContent = dest.site ? "Sites › Sales Kick-off" : "Home";
  els.title.textContent = dest.label;
  els.meta.textContent = dest.private
    ? "Private site · videos are private files and play only through a signed link"
    : "Visible to everyone in the company";

  const member = !dest.site || state.user.sites.includes(dest.site);
  els.composer.hidden = !member;
  els.composerAvatar.textContent = initials(state.user.name);
  els.composerSub.textContent = `Posting as ${state.user.name} to ${dest.label}`;

  els.note.hidden = member;
  els.note.innerHTML = `<strong>Note:</strong> ${state.user.name} is not a member of this site. A real app would normally hide these posts. They are shown here so you can see what happens when someone gets hold of a video link.`;

  await renderFeed();
}

let feedLoad = 0;

async function renderFeed() {
  const load = ++feedLoad; // switching pages mid-load must not mix two feeds
  disposePlayers();
  els.feed.innerHTML = "";
  const res = await fetch(`/api/videos?destinationId=${state.current}`);
  const data = await res.json();
  if (load !== feedLoad) return;
  if (!res.ok) {
    els.feed.innerHTML = `<p class="feed-empty">${data.message}</p>`;
    return;
  }
  if (!data.videos.length) {
    els.feed.innerHTML = `<p class="feed-empty">No videos yet. Post the first one above.</p>`;
    return;
  }
  data.videos.forEach((v) => renderPost(v));
}

function renderPost(video) {
  const card = document.createElement("article");
  card.className = "card post";
  card.innerHTML = `
    <div class="post-head">
      <div class="avatar">${initials(video.uploadedBy)}</div>
      <div>
        <div class="post-name">${video.uploadedBy}${video.isPrivateFile ? '<span class="lock">Private file</span>' : ""}</div>
        <div class="post-meta">${new Date(video.createdAt).toLocaleString()}</div>
      </div>
      <div class="post-tile">
        <div class="tile-label">Tile thumbnail<br />${THUMB_MODE_LABEL[video.thumbnail.mode]}</div>
        <img alt="Tile thumbnail" hidden />
        ${video.canEditThumbnail ? '<button class="btn-secondary edit-thumb">Edit thumbnail</button>' : ""}
      </div>
    </div>
    <p class="post-file">${video.name}${video.hasAudio === false ? " · no audio, so no captions or chapters" : ""}</p>
    <div class="player-wrap"><video class="video-js" controls preload="metadata"></video></div>`;

  els.feed.append(card); // the player needs its element in the page before it starts
  const wrap = card.querySelector(".player-wrap");
  const showDenied = (reason) => {
    if (wrap.querySelector(".denied")) return;
    wrap.classList.add("is-denied");
    const overlay = document.createElement("div");
    overlay.className = "denied";
    overlay.innerHTML = `<div><div class="denied-title">You don't have access to this video</div><div class="denied-sub">${reason}</div></div>`;
    wrap.append(overlay);
  };

  const f = readFeatures();
  const videoEl = card.querySelector("video");
  if (f.lightSkin) videoEl.classList.add("video-js-skin-light");
  const { ikOptions, videoJsOptions } = playerOptions(f, showDenied);
  const player = videoPlayer(videoEl, ikOptions, videoJsOptions);
  player.src(sourceOptions(video, f));
  if (f.download) addDownloadButton(player, video, ikOptions.signerFn);
  state.players.push(player);
  state.playersById[video.fileId] = player;
  if (video.hasAudio !== false) addTranscriptPanel(card, video, player);

  // The small tile thumbnail goes through the same access check (Alex gets nothing for the private site).
  const tile = card.querySelector(".post-tile img");
  makeSigner(() => card.querySelector(".post-tile").remove())(video.thumbnail.tileUrl)
    .then((signed) => {
      tile.src = signed;
      tile.hidden = false;
    })
    .catch(() => {});
  card.querySelector(".edit-thumb")?.addEventListener("click", () => openThumbnailEditor(video));
}

// ─── Transcript and search ──────────────────────────────────────────────────
// The backend reads ImageKit's AI captions (ik-gensubtitle.vtt) and drops the timings to get the
// transcript, which is what your app would send to its search service. Asking for it right after upload
// makes ImageKit generate it then, so a video is searchable before anyone has watched it.

const escapeHtml = (t) => t.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

async function indexTranscript(uploaded) {
  log(`Backend asked ImageKit for the transcript of "${uploaded.name}" so it can be searched`, "info");
  const res = await fetch(`/api/transcript?fileId=${uploaded.fileId}`);
  const t = await res.json();
  if (!res.ok) return log(`Transcript not available: ${t.message}`, "deny");
  if (t.status === "ready") log(`Transcript ready in ${t.seconds} s (${t.lines.length} lines), added to search`, "allow", t.text.slice(0, 300));
  else if (t.status === "no-speech") log(`"${uploaded.name}" has no speech, so there is no transcript`);
  else log(`Transcript still being made (${t.reason}); search will pick it up next time`);
}

function seekTo(fileId, seconds) {
  const player = state.playersById[fileId];
  if (!player) return;
  player.el().scrollIntoView({ behavior: "smooth", block: "center" });
  const go = () => {
    player.currentTime(seconds);
    player.play();
  };
  player.readyState() >= 1 ? go() : player.one("loadedmetadata", go);
}

function addTranscriptPanel(card, video, player) {
  const bar = document.createElement("div");
  bar.className = "transcript-bar";
  bar.innerHTML = `<button class="btn-secondary show-transcript">Show transcript</button><span class="transcript-status"></span>`;
  card.append(bar);
  const status = bar.querySelector(".transcript-status");
  let panel;

  bar.querySelector(".show-transcript").addEventListener("click", async (e) => {
    if (panel) {
      panel.remove();
      panel = null;
      e.target.textContent = "Show transcript";
      return;
    }
    const lang = readFeatures().language;
    status.textContent = "Loading…";
    const res = await fetch(`/api/transcript?fileId=${video.fileId}&lang=${lang}`);
    const t = await res.json();
    if (!res.ok || t.status !== "ready") {
      status.textContent = res.ok ? (t.status === "no-speech" ? "No speech in this video" : `Not ready yet: ${t.reason}`) : t.message;
      return;
    }
    status.textContent = `${t.lines.length} lines · ${lang ? LANGUAGES[lang] : "original language"} · click a line to jump there`;
    e.target.textContent = "Hide transcript";
    panel = document.createElement("div");
    const list = document.createElement("div");
    list.className = "transcript";
    t.lines.forEach((line) => {
      const row = document.createElement("button");
      row.className = "transcript-line";
      row.dataset.start = line.start;
      row.dataset.end = line.end;
      row.innerHTML = `<span class="ts">${formatTime(line.start)}</span>`;
      row.append(line.text);
      row.addEventListener("click", () => seekTo(video.fileId, line.start));
      list.append(row);
    });
    const plainToggle = Object.assign(document.createElement("button"), { className: "btn-secondary", textContent: "Plain text (what goes to search)" });
    plainToggle.style.marginTop = "8px";
    const plain = Object.assign(document.createElement("p"), { className: "transcript-plain", textContent: t.text, hidden: true });
    plainToggle.addEventListener("click", () => (plain.hidden = !plain.hidden));
    panel.append(list, plainToggle, plain);
    card.append(panel);
  });

  // Highlight the line being spoken.
  player.on("timeupdate", () => {
    if (!panel) return;
    const now = player.currentTime();
    panel.querySelectorAll(".transcript-line").forEach((row) => row.classList.toggle("active", now >= row.dataset.start && now < row.dataset.end));
  });
}

els.searchForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  const q = els.searchInput.value.trim();
  const box = els.searchResults;
  if (!q) return (box.hidden = true);
  const lang = readFeatures().language;
  box.hidden = false;
  box.innerHTML = `<p class="search-sub">Searching transcripts…</p>`;
  const res = await fetch(`/api/search?q=${encodeURIComponent(q)}&lang=${lang}`);
  const data = await res.json();
  if (!res.ok) return (box.innerHTML = `<p class="search-sub">${escapeHtml(data.message)}</p>`);

  log(`Searched "${q}" in ${lang ? LANGUAGES[lang] : "original-language"} transcripts: ${data.results.length} videos`, "info", `GET /api/search → searched ${data.searched.join(", ")}`);
  const terms = q.toLowerCase().split(/\s+/).map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const highlight = (text) => escapeHtml(text).replace(new RegExp(`(${terms.join("|")})`, "gi"), "<mark>$1</mark>");

  box.innerHTML = `
    <h2>Videos for "${escapeHtml(q)}" <button class="btn-secondary" id="close-search">Close</button></h2>
    <p class="search-sub">Searched ${lang ? LANGUAGES[lang] : "original-language"} transcripts in: ${data.searched.join(", ")} (only what ${escapeHtml(state.user.name)} can watch)</p>
    ${data.results.length ? "" : '<p class="search-sub">No video says that.</p>'}`;
  box.querySelector("#close-search").addEventListener("click", () => (box.hidden = true));

  data.results.forEach((r) => {
    const item = document.createElement("div");
    item.className = "result";
    const count = r.matches.length ? `${r.matches.length} caption${r.matches.length > 1 ? "s" : ""} matched` : "title matched";
    item.innerHTML = `<div class="result-head">${escapeHtml(r.name.replace(/_[A-Za-z0-9_-]{9}(?=\.)/, ""))}<span class="result-meta">${escapeHtml(r.destination)} · ${count}</span></div>`;
    r.matches.forEach((m) => {
      const row = document.createElement("button");
      row.className = "result-match";
      row.innerHTML = `<span class="ts">${formatTime(m.start)}</span><span>${highlight(m.text)}</span>`;
      row.addEventListener("click", async () => {
        if (state.current !== r.destinationId) {
          state.current = r.destinationId;
          await render();
        }
        seekTo(r.fileId, m.start);
      });
      item.append(row);
    });
    box.append(item);
  });
});

// ─── Edit thumbnail ─────────────────────────────────────────────────────────
// Automatic: ImageKit's first frame (<video>/ik-thumbnail.jpg), there as soon as the video is uploaded.
// Pick a frame: ik-thumbnail.jpg?tr=so-<seconds>.
// Upload: an image stored in the video's thumbnails/ folder, private if the video is private.
// The tile crop uses ar + fo on frames, and fo-auto (smart crop) on uploaded images.
// The backend builds every URL and saves the choice; your app would store it with the video record.

const THUMB_MODE_LABEL = { auto: "Automatic first frame", frame: "Picked frame", image: "Uploaded image" };

const thumb = {
  dialog: document.querySelector("#thumb-dialog"),
  form: document.querySelector("#thumb-form"),
  file: document.querySelector("#thumb-file"),
  seconds: document.querySelector("#thumb-seconds"),
  time: document.querySelector("#thumb-time"),
  frameRow: document.querySelector("#thumb-frame-row"),
  imageRow: document.querySelector("#thumb-image-row"),
  fileInput: document.querySelector("#thumb-file-input"),
  uploadStatus: document.querySelector("#thumb-upload-status"),
  shape: document.querySelector("#thumb-shape"),
  focus: document.querySelector("#thumb-focus"),
  focusLabel: document.querySelector("#thumb-focus-label"),
  smart: document.querySelector("#thumb-smart"),
  posterImg: document.querySelector("#thumb-poster-img"),
  tileImg: document.querySelector("#thumb-tile-img"),
  note: document.querySelector("#thumb-note"),
  urls: document.querySelector("#thumb-urls"),
  save: document.querySelector("#thumb-save"),
};
let editing = null; // { video, imagePath, signer, request }

const formatTime = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

function thumbChoice() {
  return {
    fileId: editing.video.fileId,
    mode: thumb.form.elements.mode.value,
    seconds: Number(thumb.seconds.value),
    imagePath: editing.imagePath,
    shape: thumb.shape.value,
    focus: thumb.focus.value,
  };
}

function openThumbnailEditor(video) {
  const t = video.thumbnail;
  editing = { video, imagePath: t.mode === "image" ? t.imagePath : null, signer: makeSigner(() => {}), request: 0 };
  thumb.file.textContent = video.name;
  thumb.form.elements.mode.value = t.mode;
  thumb.seconds.max = String(Math.max(1, Math.floor(video.duration || 60)));
  thumb.seconds.value = String(t.seconds || 0);
  thumb.time.textContent = formatTime(Number(thumb.seconds.value));
  thumb.shape.value = t.shape;
  thumb.focus.value = t.focus === "auto" ? "center" : t.focus;
  thumb.uploadStatus.textContent = editing.imagePath ? `Current image: ${editing.imagePath.split("/").pop()}` : "JPG, PNG or WebP. Stored next to the video, with the same privacy.";
  thumb.fileInput.value = "";
  previewThumbnail();
  thumb.dialog.showModal();
}

function setThumbNote(text, isError = false) {
  thumb.note.textContent = text;
  thumb.note.className = `thumb-note${isError ? " err" : ""}`;
}

async function previewThumbnail() {
  const choice = thumbChoice();
  thumb.frameRow.hidden = choice.mode !== "frame";
  thumb.imageRow.hidden = choice.mode !== "image";
  thumb.focusLabel.hidden = choice.mode === "image";
  thumb.smart.hidden = choice.mode !== "image";
  thumb.save.disabled = choice.mode === "image" && !choice.imagePath;
  const request = ++editing.request; // answers to older previews are ignored

  if (choice.mode === "image" && !choice.imagePath) {
    thumb.posterImg.removeAttribute("src");
    thumb.tileImg.removeAttribute("src");
    thumb.urls.textContent = "";
    return setThumbNote("Choose an image to see the preview.");
  }

  const res = await fetch("/api/thumbnail", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...choice, dryRun: true }),
  });
  const view = await res.json();
  if (request !== editing.request) return;
  if (!res.ok) return setThumbNote(view.message, true);

  thumb.urls.textContent = `Poster  ${view.posterUrl}\nTile    ${view.tileUrl}`;
  setThumbNote("A new frame or size takes a few seconds the first time; ImageKit then caches it (2 VPUs once per thumbnail).");
  for (const [img, url] of [[thumb.posterImg, view.posterUrl], [thumb.tileImg, view.tileUrl]]) {
    img.classList.add("loading");
    img.onload = img.onerror = () => img.classList.remove("loading");
    editing.signer(url).then((signed) => request === editing.request && (img.src = signed)).catch(() => {});
  }
}

thumb.form.elements.mode.forEach((r) => r.addEventListener("change", previewThumbnail));
thumb.seconds.addEventListener("input", () => (thumb.time.textContent = formatTime(Number(thumb.seconds.value))));
thumb.seconds.addEventListener("change", previewThumbnail); // on release, so dragging doesn't request every frame
thumb.shape.addEventListener("change", previewThumbnail);
thumb.focus.addEventListener("change", previewThumbnail);

thumb.fileInput.addEventListener("change", async () => {
  const file = thumb.fileInput.files[0];
  if (!file) return;
  try {
    const auth = await fetch("/api/upload-token", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ fileName: file.name, thumbnailFor: editing.video.fileId }),
    });
    const authBody = await auth.json();
    if (!auth.ok) {
      log(`Backend refused the thumbnail upload: ${authBody.message}`, "deny");
      throw new Error(authBody.message);
    }
    const { token, uploadPayload } = authBody;
    log(`Backend authorised a thumbnail upload to ${uploadPayload.folder} (${uploadPayload.isPrivateFile === "true" ? "private" : "public"} file, images only)`, "allow", `JWT issued, fields: ${JSON.stringify(uploadPayload)}`);
    const form = new FormData();
    form.append("file", file);
    form.append("token", token);
    Object.entries(uploadPayload).forEach(([k, v]) => form.append(k, v));
    const uploaded = await uploadWithProgress(form, (share) => (thumb.uploadStatus.textContent = `Uploading… ${Math.round(share * 100)}%`));
    editing.imagePath = uploaded.filePath;
    thumb.uploadStatus.textContent = `Uploaded ${uploaded.name}`;
    log(`Uploaded thumbnail "${uploaded.name}" to ImageKit`, "info", `fileId ${uploaded.fileId} · ${uploaded.filePath}`);
    previewThumbnail();
  } catch (err) {
    thumb.uploadStatus.textContent = err.message;
  }
});

thumb.form.addEventListener("submit", async (e) => {
  if (e.submitter?.value !== "save") return; // Close
  e.preventDefault();
  thumb.save.disabled = true;
  const choice = thumbChoice();
  const res = await fetch("/api/thumbnail", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(choice) });
  const body = await res.json();
  thumb.save.disabled = false;
  if (!res.ok) {
    log(`Backend refused the thumbnail change: ${body.message}`, "deny");
    return setThumbNote(body.message, true);
  }
  log(`${state.user.name} set the thumbnail of ${editing.video.name}: ${THUMB_MODE_LABEL[choice.mode]}${choice.mode === "frame" ? ` at ${formatTime(choice.seconds)}` : ""}, tile ${choice.shape.replace("-", ":")}`, "allow", `POST /api/thumbnail → 200\nposter ${body.posterUrl}\ntile ${body.tileUrl}`);
  thumb.dialog.close();
  renderFeed();
});

// ─── Start ──────────────────────────────────────────────────────────────────

els.hotkeyHint.hidden = !readFeatures().hotkeys;
await loadMe();
await render();
log(`Signed in as ${state.user.name}`);
