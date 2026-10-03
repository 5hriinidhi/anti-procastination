const $ = (id) => document.getElementById(id);
const show = (id, on) => $(id).classList.toggle("hidden", !on);

(async () => {
  const s = await chrome.runtime.sendMessage({ type: "status" });
  const locked = !!s.session || s.forced;
  let pct = 0;

  if (s.session) {
    const sess = s.session;
    const watched = sess.duration ? (sess.position / sess.duration) * 100 : 0;
    pct = Math.min(100, (watched / (CFG.COMPLETE_FRACTION * 100)) * 100);
    $("headline").textContent = "Session in progress";
    $("detail").textContent = `${sess.title} · at ${Math.floor(watched)}%, unlocks at ${CFG.COMPLETE_FRACTION * 100}%`;
  } else if (s.forced) {
    pct = 100;
    $("headline").textContent = "Time's up";
    $("detail").textContent = "You've used your 10 minutes of free browsing. Pick a study video to continue.";
  } else if (!s.setupDone) {
    $("headline").textContent = "Setup mode";
    $("detail").textContent = "Add your study channels and playlists, then finish setup to turn the timer on.";
  } else {
    pct = (s.wanderMs / CFG.WANDER_LIMIT_MS) * 100;
    $("headline").textContent = `${fmtDuration(CFG.WANDER_LIMIT_MS - s.wanderMs)} of free browsing left`;
    $("detail").textContent = "Finishing a study session resets this timer.";
  }
  $("bar").style.width = `${pct}%`;

  show("start", !locked);
  show("goto", locked);
  show("options", !locked);
  show("exit", locked);

  $("start").onclick = () => chrome.tabs.create({ url: "choose.html" });
  $("goto").onclick = () => chrome.runtime.sendMessage({ type: "focusMain" }).then(() => window.close());
  $("options").onclick = () => chrome.runtime.openOptionsPage();
  $("exit").onclick = () => chrome.tabs.create({ url: "exit.html" });
})();
