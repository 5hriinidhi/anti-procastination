// Runs on every YouTube page. Only does anything in the tab that holds the active session.
(() => {
  let videoId = null;
  let guard = false;
  let lastPos = 0; // last accepted playhead position
  let lastSent = 0;
  let lastHello = 0;

  const send = (msg) => chrome.runtime.sendMessage(msg).catch(() => null);

  function currentVideoId() {
    return location.pathname === "/watch" ? new URLSearchParams(location.search).get("v") : null;
  }

  function playerVideo(e) {
    const v = e.target;
    if (!guard || !(v instanceof HTMLVideoElement)) return null;
    const player = v.closest("#movie_player");
    if (!player || player.classList.contains("ad-showing")) return null;
    return v;
  }

  // Biggest forward jump allowed in one go.
  function maxJump(v) {
    return v.duration > 0 && isFinite(v.duration) ? CFG.MAX_SKIP_FRACTION * v.duration : Infinity;
  }

  function tooBig(v) {
    return v.currentTime - lastPos > maxJump(v);
  }

  function snapBack(v) {
    v.currentTime = lastPos;
    toast(`That jump is too big. Skips are limited to ${CFG.MAX_SKIP_FRACTION * 100}% of the video at a time.`);
  }

  function onSeeking(e) {
    const v = playerVideo(e);
    if (!v) return;
    if (tooBig(v)) snapBack(v);
    else lastPos = v.currentTime; // so several small skips chain from here
  }

  function onTimeUpdate(e) {
    const v = playerVideo(e);
    if (!v || v.seeking) return;
    if (tooBig(v)) return snapBack(v); // a jump that somehow skipped the seeking event
    lastPos = v.currentTime;
    pill(v);
    if (Date.now() - lastSent > 3000) report(v);
  }

  function onRateChange(e) {
    const v = playerVideo(e);
    if (v && v.playbackRate > CFG.MAX_RATE) {
      v.playbackRate = CFG.MAX_RATE;
      toast(`Speed is capped at ${CFG.MAX_RATE}x during a session.`);
    }
  }

  function onEnded(e) {
    const v = playerVideo(e);
    if (v) report(v, true);
  }

  async function report(v, ended = false) {
    lastSent = Date.now();
    const id = videoId;
    const live = v.duration === Infinity; // Infinity doesn't survive message serialization
    const r = await send({ type: "progress", videoId: id, position: lastPos, duration: live ? 0 : v.duration, live, ended });
    if (!r || id !== videoId) return;
    if (r.done) finish("Session complete ✓ You're free to browse.");
    else if (!r.guard) release();
  }

  async function hello() {
    lastHello = Date.now();
    const id = videoId;
    const r = await send({ type: "hello", videoId: id });
    if (!r || !r.guard || id !== videoId) return;
    guard = true;
    lastPos = r.position || 0;
    document.documentElement.classList.add("sl-locked");
    const v = document.querySelector("#movie_player video");
    if (v && tooBig(v)) v.currentTime = lastPos;
  }

  function release() {
    guard = false;
    document.documentElement.classList.remove("sl-locked");
    const p = document.getElementById("sl-pill");
    if (p) p.remove();
  }

  function finish(text) {
    release();
    toast(text, 8000);
  }

  function poll() {
    const id = currentVideoId();
    if (id !== videoId) {
      videoId = id;
      release();
      if (id) hello();
    } else if (id && !guard && Date.now() - lastHello > 5000) {
      hello(); // e.g. the session was just started in this tab
    }
  }

  // ---------- UI ----------

  function el(id) {
    let n = document.getElementById(id);
    if (!n && document.body) {
      n = document.createElement("div");
      n.id = id;
      document.body.appendChild(n);
    }
    return n;
  }

  function pill(v) {
    const n = el("sl-pill");
    if (!n || !v.duration) return;
    const pct = Math.floor((lastPos / v.duration) * 100);
    const goal = CFG.COMPLETE_FRACTION * 100;
    n.textContent = `Study session · at ${pct}% · unlocks at ${goal}%`;
    n.style.setProperty("--sl-progress", `${Math.min(100, (pct / goal) * 100)}%`);
  }

  let toastTimer;
  function toast(text, ms = 3000) {
    const n = el("sl-toast");
    if (!n) return;
    n.textContent = text;
    n.classList.add("sl-show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => n.classList.remove("sl-show"), ms);
  }

  // Media events don't bubble, but capture-phase listeners on document still see them.
  document.addEventListener("seeking", onSeeking, true);
  document.addEventListener("timeupdate", onTimeUpdate, true);
  document.addEventListener("ratechange", onRateChange, true);
  document.addEventListener("ended", onEnded, true);

  chrome.runtime.onMessage.addListener((msg) => {
    if (msg.type === "released") finish("Session ended with an emergency exit.");
  });

  setInterval(poll, 1000);
  poll();
})();
