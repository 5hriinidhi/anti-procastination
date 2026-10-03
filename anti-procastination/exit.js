const $ = (id) => document.getElementById(id);
const send = (msg) => chrome.runtime.sendMessage(msg);

function blockPaste(el) {
  for (const ev of ["paste", "drop", "cut"]) el.addEventListener(ev, (e) => e.preventDefault());
}

function stepTo(n) {
  for (let i = 1; i <= 4; i++) $(`s${i}`).classList.toggle("hidden", i !== n);
}

function blocked(text) {
  $("blocked").textContent = text;
  $("blocked").classList.remove("hidden");
  $("steps").classList.add("hidden");
}

// Step 1: reason
function setupReason() {
  $("minChars").textContent = CFG.EXIT_REASON_MIN;
  blockPaste($("reason"));
  $("reason").oninput = () => {
    const n = $("reason").value.trim().length;
    $("reasonCount").textContent = `${n} / ${CFG.EXIT_REASON_MIN}`;
    $("next1").disabled = n < CFG.EXIT_REASON_MIN;
  };
  $("reason").oninput();
  $("next1").onclick = () => {
    stepTo(2);
    $("typing").focus();
  };
}

// Step 2: exact typing, any mistake resets
function setupTyping() {
  const passage = EXIT_PASSAGES[Math.floor(Math.random() * EXIT_PASSAGES.length)];
  const done = document.createElement("span");
  done.className = "done";
  const rest = document.createTextNode(passage);
  $("passage").replaceChildren(done, rest);
  blockPaste($("typing"));
  let resets = 0;
  $("typing").addEventListener("input", (e) => {
    const v = $("typing").value;
    const pastedOrReplaced = e.inputType && e.inputType.startsWith("insertFrom");
    if (pastedOrReplaced || !passage.startsWith(v)) {
      $("typing").value = "";
      resets++;
      $("typingMsg").className = "small error";
      $("typingMsg").textContent = `Wrong character. Start again. (restarts: ${resets})`;
      done.textContent = "";
      rest.textContent = passage;
      return;
    }
    done.textContent = v;
    rest.textContent = passage.slice(v.length);
    $("typingMsg").className = "small muted";
    $("typingMsg").textContent = `${v.length} / ${passage.length}`;
    if (v === passage) startWait();
  });
}

// Step 3: wait with the tab focused the whole time
let waitTimer;
function startWait() {
  stepTo(3);
  let started;
  const arm = async () => {
    started = Date.now();
    await send({ type: "exitArm" });
  };
  arm();
  const render = () => {
    const left = CFG.EXIT_WAIT_MS - (Date.now() - started);
    const m = Math.floor(Math.max(0, left) / 60000);
    const s = Math.floor((Math.max(0, left) % 60000) / 1000);
    $("clock").textContent = `${m}:${String(s).padStart(2, "0")}`;
    return left;
  };
  waitTimer = setInterval(() => {
    if (document.visibilityState !== "visible" || !document.hasFocus()) {
      arm();
      $("clockMsg").className = "small error";
      $("clockMsg").textContent = "You left the page, so the countdown restarted.";
    }
    if (render() <= 0) {
      clearInterval(waitTimer);
      stepTo(4);
      $("confirm").focus();
    }
  }, 1000);
  render();
}

// Step 4: confirm
function setupConfirm() {
  $("confirmText").textContent = EXIT_CONFIRM;
  blockPaste($("confirm"));
  $("confirm").oninput = () => {
    $("doExit").disabled = $("confirm").value !== EXIT_CONFIRM;
  };
  $("doExit").onclick = async () => {
    $("doExit").disabled = true;
    const r = await send({ type: "emergencyExit", reason: $("reason").value.trim() });
    if (r && r.error) {
      $("exitMsg").className = "small error";
      $("exitMsg").textContent = r.error;
      return;
    }
    $("exitMsg").className = "small";
    $("exitMsg").textContent = "Session ended. This tab will close.";
    setTimeout(async () => {
      const t = await chrome.tabs.getCurrent();
      chrome.tabs.remove(t.id);
    }, 2000);
  };
}

(async () => {
  const s = await send({ type: "status" });
  if (!s.session && !s.forced) return blocked("There's no session or forced pick running, so there's nothing to exit.");
  if (!s.exitsLeft) {
    return blocked(`You've used both emergency exits for this week. The next one becomes available ${new Date(s.nextExitAt).toLocaleString()}.`);
  }
  $("steps").classList.remove("hidden");
  $("quota").textContent = `Emergency exits left this week: ${s.exitsLeft} of ${CFG.EXIT_MAX_PER_WEEK}.`;
  setupReason();
  setupTyping();
  setupConfirm();
  stepTo(1);
})();
