importScripts("shared.js");

const PICKER_URL = chrome.runtime.getURL("choose.html");
const EXIT_URL = chrome.runtime.getURL("exit.html");

const DEFAULTS = {
  approved: [],        // [{type:'channel'|'playlist', id, name, addedAt, activeAt}]
  setupDone: false,
  session: null,       // {videoId, title, tabId, position, duration, startedAt, fromForced}
  forced: false,       // wander limit hit: must pick a video
  pickerTabId: null,
  wanderMs: 0,
  lastTick: 0,
  history: [],         // completed sessions
  exits: [],           // emergency exits
  exitArmedAt: 0,
};

const load = () => chrome.storage.local.get(DEFAULTS);
const save = (patch) => chrome.storage.local.set(patch);

// Every read-modify-write of state goes through here so events can't interleave.
let chain = Promise.resolve();
function serial(fn) {
  const p = chain.then(fn);
  chain = p.catch((e) => console.warn("[StudyLock]", e));
  return p;
}

const tabUrl = (t) => t.pendingUrl || t.url || "";
const isLocked = (s) => !!s.session || s.forced;
const mainTabId = (s) => (s.session ? s.session.tabId : s.pickerTabId);

function sessionUrl(sess) {
  const t = Math.floor(sess.position || 0);
  return `https://www.youtube.com/watch?v=${sess.videoId}` + (t > 5 ? `&t=${t}s` : "");
}

function forcedPickerUrl(msg) {
  return PICKER_URL + "?forced=1" + (msg ? `&msg=${encodeURIComponent(msg)}` : "");
}

function isAllowed(tab, s) {
  return tab.id === mainTabId(s) || tabUrl(tab).startsWith(EXIT_URL);
}

function exitsInfo(s) {
  const weekAgo = Date.now() - 7 * 24 * 3600 * 1000;
  const recent = s.exits.filter((e) => e.at > weekAgo).sort((a, b) => a.at - b.at);
  const left = Math.max(0, CFG.EXIT_MAX_PER_WEEK - recent.length);
  return { exitsLeft: left, nextExitAt: left ? null : recent[0].at + 7 * 24 * 3600 * 1000 };
}

// ---------- lock enforcement ----------

async function ensureMainTab(s) {
  const id = mainTabId(s);
  if (id != null) {
    try {
      return await chrome.tabs.get(id);
    } catch {}
  }
  const url = s.session ? sessionUrl(s.session) : forcedPickerUrl();
  let tab;
  try {
    tab = await chrome.tabs.create({ url, active: true });
  } catch {
    tab = (await chrome.windows.create({ url, focused: true })).tabs[0];
  }
  if (s.session) {
    s.session.tabId = tab.id;
    await save({ session: s.session });
  } else {
    s.pickerTabId = tab.id;
    await save({ pickerTabId: tab.id });
  }
  return tab;
}

async function focusTab(tab) {
  await chrome.tabs.update(tab.id, { active: true }).catch(() => {});
  await chrome.windows.update(tab.windowId, { focused: true }).catch(() => {});
}

// onlyIfFocused: used by the periodic tick so it never drags Brave in front of another app.
async function enforce({ onlyIfFocused = false } = {}) {
  const s = await load();
  if (!isLocked(s)) return;
  const main = await ensureMainTab(s);
  if (onlyIfFocused) {
    const win = await chrome.windows.getLastFocused().catch(() => null);
    if (!win || !win.focused) return;
  }
  const [active] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  if (active && !isAllowed(active, s)) await focusTab(main);
}

chrome.tabs.onActivated.addListener(() => serial(() => enforce()));

chrome.windows.onFocusChanged.addListener((windowId) => {
  if (windowId !== chrome.windows.WINDOW_ID_NONE) serial(() => enforce());
});

chrome.tabs.onCreated.addListener((tab) => {
  serial(async () => {
    const s = await load();
    // Empty new tabs opened during a lock are just clutter; anything else is left alone in the background.
    if (isLocked(s) && /^(chrome|brave):\/\/newtab/.test(tabUrl(tab))) {
      await chrome.tabs.remove(tab.id).catch(() => {});
    }
  });
});

chrome.tabs.onRemoved.addListener((tabId, info) => {
  // When a window closes (possibly Brave quitting) let it go; the lock is restored on next focus or startup.
  if (info.isWindowClosing) return;
  serial(async () => {
    const s = await load();
    if (isLocked(s) && tabId === mainTabId(s)) await enforce();
  });
});

chrome.tabs.onUpdated.addListener((tabId, info) => {
  if (!info.url) return;
  serial(async () => {
    const s = await load();
    if (s.session && tabId === s.session.tabId) {
      if (parseVideoId(info.url) !== s.session.videoId) {
        await chrome.tabs.update(tabId, { url: sessionUrl(s.session) });
      }
    } else if (!s.session && s.forced && tabId === s.pickerTabId && !info.url.startsWith(PICKER_URL)) {
      await chrome.tabs.update(tabId, { url: forcedPickerUrl() });
    }
  });
});

// ---------- wander timer ----------

async function tick() {
  await enforce({ onlyIfFocused: true });
  const s = await load();
  const now = Date.now();
  const delta = s.lastTick ? Math.min(now - s.lastTick, 60 * 1000) : 0;
  const patch = { lastTick: now };
  if (!s.session && !s.forced && s.setupDone && delta > 0) {
    const win = await chrome.windows.getLastFocused().catch(() => null);
    const idle = await chrome.idle.queryState(60);
    if (win && win.focused && idle === "active") {
      patch.wanderMs = s.wanderMs + delta;
      if (patch.wanderMs >= CFG.WANDER_LIMIT_MS) {
        Object.assign(patch, { forced: true, wanderMs: 0, pickerTabId: null });
      }
    }
  }
  await save(patch);
  if (patch.forced) await enforce();
}

async function ensureAlarm() {
  if (!(await chrome.alarms.get("tick"))) chrome.alarms.create("tick", { periodInMinutes: 0.5 });
}

chrome.alarms.onAlarm.addListener((a) => {
  if (a.name === "tick") serial(tick).then(updateBadge);
});

chrome.runtime.onStartup.addListener(() => {
  ensureAlarm();
  serial(async () => {
    await save({ lastTick: Date.now() });
    await enforce();
  }).then(updateBadge);
});

chrome.runtime.onInstalled.addListener(async (d) => {
  ensureAlarm();
  if (d.reason === "install") chrome.runtime.openOptionsPage();
  updateBadge();
});

ensureAlarm();

// ---------- badge ----------

async function updateBadge() {
  const s = await load();
  let text = "", color = "#5b6472", title = "Study Lock";
  if (s.session) {
    const pct = s.session.duration ? Math.floor((s.session.position / s.session.duration) * 100) : 0;
    text = `${pct}%`;
    color = "#2563eb";
    title = `Study session: at ${pct}% (unlocks at ${CFG.COMPLETE_FRACTION * 100}%)`;
  } else if (s.forced) {
    text = "!";
    color = "#dc2626";
    title = "Pick a study video";
  } else if (!s.setupDone) {
    text = "set";
    title = "Finish setting up your approved list";
  } else {
    const left = CFG.WANDER_LIMIT_MS - s.wanderMs;
    text = fmtDuration(left);
    color = left < 3 * 60 * 1000 ? "#d97706" : "#16a34a";
    title = `${fmtDuration(left)} of free browsing left`;
  }
  await chrome.action.setBadgeText({ text });
  await chrome.action.setBadgeBackgroundColor({ color });
  await chrome.action.setTitle({ title });
}

// ---------- sessions ----------

async function verifyVideo(videoId, approved) {
  const now = Date.now();
  const active = approved.filter((a) => a.activeAt <= now);
  if (!active.length) throw new Error("Your approved list is empty (or everything on it is still in its 24-hour wait).");
  const info = await getVideoInfo(videoId);
  if (active.some((a) => a.type === "channel" && a.id === info.channelId)) return info;
  for (const p of active.filter((a) => a.type === "playlist")) {
    if (await isVideoInPlaylist(videoId, p.id).catch(() => false)) return info;
  }
  throw new Error(`"${info.title}" isn't from an approved channel or playlist.`);
}

async function startSession(videoId, tab) {
  const pre = await load();
  if (pre.session) throw new Error("A session is already running.");
  const info = await verifyVideo(videoId, pre.approved);
  return serial(async () => {
    const s = await load();
    if (s.session) throw new Error("A session is already running.");
    const session = {
      videoId,
      title: info.title,
      author: info.author,
      tabId: tab.id,
      position: 0,
      duration: 0,
      startedAt: Date.now(),
      fromForced: s.forced,
    };
    await save({ session, forced: false, pickerTabId: null });
    await chrome.tabs.update(tab.id, { url: sessionUrl(session), active: true });
    return { ok: true };
  });
}

// The video turned out to be unusable (live stream / too short): send the user back to pick another.
async function cancelSession(s, tabId, reason) {
  const forced = s.session.fromForced;
  await save({ session: null, forced, pickerTabId: forced ? tabId : null });
  const url = forced ? forcedPickerUrl(reason) : PICKER_URL + `?msg=${encodeURIComponent(reason)}`;
  await chrome.tabs.update(tabId, { url }).catch(() => {});
}

async function onProgress(msg, tabId) {
  const s = await load();
  const sess = s.session;
  if (!sess || sess.tabId !== tabId || sess.videoId !== msg.videoId) return { guard: false };
  if (msg.live) {
    await cancelSession(s, tabId, "Live streams can't be used for a session. Pick a regular video.");
    return { guard: false };
  }
  if (msg.duration > 0 && msg.duration < CFG.MIN_DURATION_S) {
    await cancelSession(s, tabId, `That video is under ${CFG.MIN_DURATION_S / 60} minutes. Pick a longer one.`);
    return { guard: false };
  }
  sess.position = msg.position || 0;
  if (msg.duration > 0) sess.duration = msg.duration;
  if (msg.ended || (sess.duration && sess.position >= CFG.COMPLETE_FRACTION * sess.duration)) {
    const history = [...s.history, {
      videoId: sess.videoId, title: sess.title, startedAt: sess.startedAt, at: Date.now(),
      duration: sess.duration,
    }].slice(-200);
    await save({ session: null, forced: false, wanderMs: 0, history });
    return { done: true };
  }
  await save({ session: sess });
  return { guard: true };
}

async function emergencyExit(reason) {
  const s = await load();
  if (!isLocked(s)) throw new Error("There's nothing to exit.");
  if (!exitsInfo(s).exitsLeft) throw new Error("No emergency exits left this week.");
  if (!s.exitArmedAt || Date.now() - s.exitArmedAt < CFG.EXIT_WAIT_MS - 5000) throw new Error("The waiting period isn't over.");
  const exits = [...s.exits, { at: Date.now(), reason, videoId: s.session && s.session.videoId, title: s.session && s.session.title }].slice(-200);
  const tabId = mainTabId(s);
  await save({ session: null, forced: false, pickerTabId: null, wanderMs: 0, exits, exitArmedAt: 0 });
  if (tabId != null) chrome.tabs.sendMessage(tabId, { type: "released" }).catch(() => {});
  return { ok: true };
}

// ---------- approved list ----------

async function addSource(input) {
  const src = await resolveSource(input);
  return serial(async () => {
    const s = await load();
    if (s.approved.some((a) => a.type === src.type && a.id === src.id)) throw new Error(`"${src.name}" is already on your list.`);
    const now = Date.now();
    const entry = { ...src, addedAt: now, activeAt: s.setupDone ? now + CFG.ADD_DELAY_MS : now };
    await save({ approved: [...s.approved, entry] });
    return { ok: true, entry };
  });
}

function removeSource(type, id) {
  return serial(async () => {
    const s = await load();
    await save({ approved: s.approved.filter((a) => !(a.type === type && a.id === id)) });
    return { ok: true };
  });
}

// ---------- messages ----------

async function handle(msg, sender) {
  const tab = sender.tab;
  switch (msg.type) {
    case "status": {
      const s = await load();
      return { ...s, ...exitsInfo(s), cfg: CFG };
    }
    case "hello": {
      const s = await load();
      const sess = s.session;
      if (sess && tab && sess.tabId === tab.id && sess.videoId === msg.videoId) return { guard: true, position: sess.position };
      return { guard: false };
    }
    case "progress":
      return serial(() => onProgress(msg, tab && tab.id)).finally(updateBadge);
    case "startSession":
      return startSession(msg.videoId, tab).finally(updateBadge);
    case "focusMain":
      return serial(async () => {
        const s = await load();
        if (isLocked(s)) await focusTab(await ensureMainTab(s));
        return { ok: true };
      });
    case "exitArm":
      return serial(async () => {
        await save({ exitArmedAt: Date.now() });
        return { ok: true };
      });
    case "emergencyExit":
      return serial(() => emergencyExit(msg.reason)).finally(updateBadge);
    case "addSource":
      return addSource(msg.input);
    case "removeSource":
      return removeSource(msg.sourceType, msg.id);
    case "finishSetup":
      return serial(async () => {
        await save({ setupDone: true, lastTick: Date.now() });
        return { ok: true };
      }).finally(updateBadge);
    default:
      throw new Error(`Unknown message ${msg.type}`);
  }
}

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  handle(msg, sender).then(reply, (e) => reply({ error: e.message || String(e) }));
  return true;
});
