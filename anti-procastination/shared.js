// Shared by the service worker, the content script and the extension pages.
// No DOM APIs here: the service worker has no DOMParser.

const CFG = {
  WANDER_LIMIT_MS: 10 * 60 * 1000,      // total browsing without a session before the picker is forced
  COMPLETE_FRACTION: 0.9,               // a session ends once the video reaches this point
  MAX_SKIP_FRACTION: 0.25,              // biggest single forward jump allowed, as a share of the video
  MAX_RATE: 2,                          // playback speed cap
  MIN_DURATION_S: 4 * 60,               // shorter videos can't be used for a session
  ADD_DELAY_MS: 24 * 60 * 60 * 1000,    // new approved sources wait this long (after setup)
  EXIT_MAX_PER_WEEK: 2,
  EXIT_WAIT_MS: 15 * 60 * 1000,
  EXIT_REASON_MIN: 150,
};

const EXIT_PASSAGES = [
  "I opened this video because I decided it was worth my time. Quitting now means the version of me that planned this day loses to the version of me that is bored for five minutes. Boredom is not an emergency. If this is truly urgent I will accept that, but if I am only restless I will close this page and go back to the video right now.",
  "Every time I escape a session early I teach myself that the rules bend when I push on them. The point of this lock is that it does not bend. I am typing this slowly, letter by letter, and while I type I should ask whether the thing pulling me away will still matter tomorrow. If not, I will go back and finish what I started.",
  "Finishing is a skill, and I only get better at it by finishing. Nothing on the other side of this exit is going to make me feel as good as completing this video would. I can take a short break away from the screen without leaving the session. If I still want out after typing all of this and waiting, then it really is important.",
];
const EXIT_CONFIRM = "I am choosing to quit this session, and I accept that.";

function isYouTubeHost(h) {
  return h === "youtube.com" || h.endsWith(".youtube.com") || h === "youtu.be";
}

function validId(id) {
  return /^[\w-]{11}$/.test(id || "") ? id : null;
}

function parseVideoId(url) {
  try {
    const u = new URL(url);
    if (!isYouTubeHost(u.hostname)) return null;
    if (u.hostname === "youtu.be") return validId(u.pathname.slice(1));
    if (u.pathname === "/watch") return validId(u.searchParams.get("v"));
    const m = u.pathname.match(/^\/(?:shorts|live|embed)\/([\w-]{11})/);
    return m ? m[1] : null;
  } catch {
    return null;
  }
}

// Turns pasted text into {type:'playlist', id} | {type:'video', id} | {type:'channelUrl', url}.
function parseSourceInput(input) {
  const s = (input || "").trim();
  if (/^UC[\w-]{22}$/.test(s)) return { type: "channelUrl", url: `https://www.youtube.com/channel/${s}` };
  if (/^@[\w.-]+$/.test(s)) return { type: "channelUrl", url: `https://www.youtube.com/${s}` };
  let u;
  try {
    u = new URL(/^https?:\/\//.test(s) ? s : `https://${s}`);
  } catch {
    return null;
  }
  if (!isYouTubeHost(u.hostname)) return null;
  const list = u.searchParams.get("list");
  // WL/LL are private, RD* are auto-generated mixes.
  if (list && !/^(WL|LL|RD)/.test(list)) return { type: "playlist", id: list };
  const vid = parseVideoId(u.href);
  if (vid) return { type: "video", id: vid };
  if (/^\/(@[^/]+|channel\/UC[\w-]{22}|c\/[^/]+|user\/[^/]+)/.test(u.pathname)) {
    const base = u.pathname.match(/^\/(@[^/]+|channel\/UC[\w-]{22}|c\/[^/]+|user\/[^/]+)/)[0];
    return { type: "channelUrl", url: `https://www.youtube.com${base}` };
  }
  return null;
}

function decodeEntities(s) {
  const named = { amp: "&", quot: '"', lt: "<", gt: ">", apos: "'" };
  return (s || "").replace(/&(#x[0-9a-f]+|#\d+|amp|quot|lt|gt|apos);/gi, (_, e) => {
    if (e[0] === "#") return String.fromCodePoint(e[1].toLowerCase() === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10));
    return named[e.toLowerCase()];
  });
}

async function fetchText(url) {
  const r = await fetch(url, { credentials: "omit", headers: { "Accept-Language": "en-US,en;q=0.9" } });
  if (!r.ok) throw new Error(`YouTube returned ${r.status}`);
  return r.text();
}

function ogTitle(html) {
  const m = html.match(/<meta property="og:title" content="([^"]*)"/);
  return m ? decodeEntities(m[1]) : "";
}

function extractInitialData(html) {
  const m = html.match(/(?:var ytInitialData|window\["ytInitialData"\])\s*=\s*/);
  if (!m) return null;
  const start = m.index + m[0].length;
  const end = html.indexOf(";</script>", start);
  try {
    return JSON.parse(html.slice(start, end));
  } catch {
    return null;
  }
}

// Collects every value stored under `key` anywhere inside obj.
function findAll(obj, key) {
  const out = [];
  const stack = [obj];
  while (stack.length) {
    const cur = stack.pop();
    if (!cur || typeof cur !== "object") continue;
    if (Object.prototype.hasOwnProperty.call(cur, key)) out.push(cur[key]);
    for (const v of Object.values(cur)) if (v && typeof v === "object") stack.push(v);
  }
  return out;
}

function ytText(t) {
  if (!t) return "";
  if (t.simpleText) return t.simpleText;
  if (t.runs) return t.runs.map((r) => r.text).join("");
  return "";
}

// Video lists come as either the older *VideoRenderer objects or the newer lockupViewModel.
function extractVideos(data, rendererKey) {
  const seen = new Set();
  const out = [];
  const add = (videoId, title) => {
    if (videoId && !seen.has(videoId)) {
      seen.add(videoId);
      out.push({ videoId, title });
    }
  };
  for (const r of findAll(data, rendererKey)) if (r) add(r.videoId, ytText(r.title));
  for (const l of findAll(data, "lockupViewModel")) {
    if (!l || l.contentType !== "LOCKUP_CONTENT_TYPE_VIDEO") continue;
    const meta = l.metadata && l.metadata.lockupMetadataViewModel;
    add(l.contentId, (meta && meta.title && meta.title.content) || "");
  }
  return out;
}

async function getVideoInfo(videoId) {
  const html = await fetchText(`https://www.youtube.com/watch?v=${videoId}`);
  const i = html.indexOf('"videoDetails"');
  if (i < 0) throw new Error("That video is unavailable.");
  const tail = html.slice(i);
  const channelId =
    (tail.match(/"channelId":"(UC[\w-]{22})"/) || [])[1] ||
    (html.match(/<meta itemprop="channelId" content="(UC[\w-]{22})"/) || [])[1];
  if (!channelId) throw new Error("Couldn't work out which channel that video belongs to.");
  const author = (tail.match(/"author":"((?:[^"\\]|\\.)*)"/) || [])[1] || "";
  return { videoId, channelId, title: ogTitle(html) || videoId, author: JSON.parse(`"${author}"`) };
}

async function resolveSource(input) {
  const p = parseSourceInput(input);
  if (!p) throw new Error("Paste a YouTube channel, playlist or video link.");
  if (p.type === "playlist") {
    const html = await fetchText(`https://www.youtube.com/playlist?list=${p.id}`);
    const name = ogTitle(html);
    if (!name) throw new Error("Couldn't load that playlist. Is it private?");
    return { type: "playlist", id: p.id, name };
  }
  if (p.type === "video") {
    // A video link approves the channel it belongs to.
    const info = await getVideoInfo(p.id);
    return { type: "channel", id: info.channelId, name: info.author || info.channelId };
  }
  const html = await fetchText(p.url);
  const id =
    (html.match(/<link rel="canonical" href="https:\/\/www\.youtube\.com\/channel\/(UC[\w-]{22})"/) || [])[1] ||
    (html.match(/"externalId":"(UC[\w-]{22})"/) || [])[1] ||
    (html.match(/<meta itemprop="identifier" content="(UC[\w-]{22})"/) || [])[1];
  if (!id) throw new Error("Couldn't find that channel.");
  return { type: "channel", id, name: ogTitle(html) || id };
}

async function isVideoInPlaylist(videoId, listId) {
  const page = await fetchText(`https://www.youtube.com/playlist?list=${listId}`);
  if (page.includes(`"videoId":"${videoId}"`)) return true;
  // The playlist page only lists the first ~100 videos; the watch page's playlist panel covers longer ones.
  const watch = await fetchText(`https://www.youtube.com/watch?v=${videoId}&list=${listId}`);
  const data = extractInitialData(watch);
  return !!data && findAll(data, "playlistPanelVideoRenderer").some((r) => r && r.videoId === videoId);
}

async function getSourceVideos(src) {
  if (src.type === "playlist") {
    const data = extractInitialData(await fetchText(`https://www.youtube.com/playlist?list=${src.id}`));
    return data ? extractVideos(data, "playlistVideoRenderer") : [];
  }
  try {
    const xml = await fetchText(`https://www.youtube.com/feeds/videos.xml?channel_id=${src.id}`);
    const out = [];
    const re = /<entry>[\s\S]*?<yt:videoId>([\w-]{11})<\/yt:videoId>[\s\S]*?<title>([^<]*)<\/title>[\s\S]*?<\/entry>/g;
    let m;
    while ((m = re.exec(xml))) out.push({ videoId: m[1], title: decodeEntities(m[2]) });
    if (out.length) return out;
  } catch {}
  // RSS is occasionally down; fall back to scraping the channel's Videos tab.
  const data = extractInitialData(await fetchText(`https://www.youtube.com/channel/${src.id}/videos`));
  return data ? extractVideos(data, "videoRenderer") : [];
}

function fmtDuration(ms) {
  const m = Math.max(0, Math.ceil(ms / 60000));
  if (m < 60) return `${m}m`;
  return `${Math.floor(m / 60)}h ${m % 60}m`;
}
