const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);
let busy = false;

function h(tag, props = {}, ...children) {
  const n = Object.assign(document.createElement(tag), props);
  n.append(...children);
  return n;
}

async function start(videoId) {
  if (busy) return;
  busy = true;
  document.body.style.cursor = "progress";
  $("status").className = "small muted";
  $("status").textContent = "Checking the video is from your approved list…";
  const r = await chrome.runtime.sendMessage({ type: "startSession", videoId });
  busy = false;
  document.body.style.cursor = "";
  if (r && r.error) {
    $("status").className = "small error";
    $("status").textContent = r.error;
  }
  // On success the background navigates this tab to the video.
}

function renderSource(src) {
  const grid = h("div", { className: "grid" }, h("p", { className: "muted small", textContent: "Loading videos…" }));
  $("sources").append(h("h2", { textContent: `${src.name} · ${src.type}` }), grid);
  getSourceVideos(src)
    .then((videos) => {
      grid.replaceChildren();
      if (!videos.length) grid.append(h("p", { className: "muted small", textContent: "No videos found. Paste a link above instead." }));
      for (const v of videos) {
        const img = h("img", { src: `https://i.ytimg.com/vi/${v.videoId}/mqdefault.jpg`, alt: "", loading: "lazy" });
        const btn = h("button", { className: "video", type: "button" }, img, h("span", { textContent: v.title }));
        btn.onclick = () => start(v.videoId);
        grid.append(btn);
      }
    })
    .catch((e) => grid.replaceChildren(h("p", { className: "error small", textContent: `Couldn't load: ${e.message}` })));
}

(async () => {
  const s = await chrome.runtime.sendMessage({ type: "status" });
  const forced = params.has("forced") || s.forced;

  if (forced) {
    $("title").textContent = "Time's up. Pick something to study.";
    $("subtitle").textContent = "You've had 10 minutes of free browsing. Every other tab stays locked until you finish a video from your approved list.";
  } else {
    $("subtitle").textContent = `Once you start, you're locked to this video until it reaches ${CFG.COMPLETE_FRACTION * 100}%. Pausing is fine, and you can skip in small jumps.`;
  }
  if (params.get("msg")) {
    $("notice").textContent = params.get("msg");
    $("notice").classList.remove("hidden");
  }
  if (s.session) {
    $("status").textContent = "A session is already running.";
    $("paste").querySelector("button").disabled = true;
  }
  $("exitWrap").classList.toggle("hidden", !(s.forced || s.session));
  $("exitLink").onclick = (e) => {
    e.preventDefault();
    chrome.tabs.create({ url: "exit.html" });
  };

  const now = Date.now();
  const active = s.approved.filter((a) => a.activeAt <= now);
  const pending = s.approved.filter((a) => a.activeAt > now);
  if (!active.length) {
    $("sources").append(h("p", { className: "card banner danger" ,
      textContent: "Nothing on your approved list is active yet. Add channels or playlists in the extension's options (they take 24 hours to activate)." }));
  }
  active.forEach(renderSource);
  if (pending.length) {
    $("pending").append(h("h2", { textContent: "Waiting to activate" }));
    for (const p of pending) {
      $("pending").append(h("p", { className: "muted small", textContent: `${p.name} (${p.type}) unlocks in ${fmtDuration(p.activeAt - now)}` }));
    }
  }

  $("paste").onsubmit = (e) => {
    e.preventDefault();
    const id = parseVideoId($("url").value.trim());
    if (!id) {
      $("status").className = "small error";
      $("status").textContent = "That isn't a YouTube video link.";
      return;
    }
    start(id);
  };
})();
