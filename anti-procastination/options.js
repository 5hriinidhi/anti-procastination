const $ = (id) => document.getElementById(id);
const send = (msg) => chrome.runtime.sendMessage(msg);

function h(tag, props = {}, ...children) {
  const n = Object.assign(document.createElement(tag), props);
  n.append(...children);
  return n;
}

function sourceLink(a) {
  const url = a.type === "playlist" ? `https://www.youtube.com/playlist?list=${a.id}` : `https://www.youtube.com/channel/${a.id}`;
  return h("a", { href: url, target: "_blank", textContent: a.name });
}

async function render() {
  const s = await send({ type: "status" });
  const now = Date.now();
  $("setup").classList.toggle("hidden", s.setupDone);

  $("approved").replaceChildren();
  if (!s.approved.length) $("approved").append(h("p", { className: "muted small", textContent: "Nothing yet." }));
  for (const a of s.approved) {
    const pending = a.activeAt > now;
    const status = h("span", {
      className: `tag ${pending ? "warn" : "ok"}`,
      textContent: pending ? `active in ${fmtDuration(a.activeAt - now)}` : "active",
    });
    const remove = h("button", { className: "danger", textContent: pending ? "Cancel" : "Remove" });
    remove.onclick = async () => {
      await send({ type: "removeSource", sourceType: a.type, id: a.id });
      render();
    };
    $("approved").append(h("div", { className: "card item" },
      h("div", {}, sourceLink(a), h("span", { className: "muted small", textContent: ` · ${a.type}` })),
      h("div", { className: "row" }, status, remove)));
  }

  $("history").replaceChildren();
  const hist = [...s.history].reverse().slice(0, 30);
  if (!hist.length) $("history").append(h("p", { className: "muted small", textContent: "No completed sessions yet." }));
  for (const x of hist) {
    $("history").append(h("div", { className: "card item small" },
      h("a", { href: `https://www.youtube.com/watch?v=${x.videoId}`, target: "_blank", textContent: x.title }),
      h("span", { className: "muted", textContent: new Date(x.at).toLocaleString() })));
  }

  $("exits").replaceChildren();
  const exits = [...s.exits].reverse().slice(0, 30);
  if (!exits.length) $("exits").append(h("p", { className: "muted small", textContent: "None. Keep it that way." }));
  for (const x of exits) {
    $("exits").append(h("div", { className: "card small" },
      h("p", { className: "muted", textContent: `${new Date(x.at).toLocaleString()}${x.title ? ` · during "${x.title}"` : ""}` }),
      h("p", { textContent: x.reason, style: "margin:0" })));
  }
}

$("add").onsubmit = async (e) => {
  e.preventDefault();
  const input = $("input").value.trim();
  if (!input) return;
  $("addMsg").className = "small muted";
  $("addMsg").textContent = "Looking it up…";
  const r = await send({ type: "addSource", input });
  if (r.error) {
    $("addMsg").className = "small error";
    $("addMsg").textContent = r.error;
    return;
  }
  $("input").value = "";
  const pending = r.entry.activeAt > Date.now();
  $("addMsg").className = "small";
  $("addMsg").textContent = pending
    ? `Added "${r.entry.name}". It becomes usable in 24 hours. If you change your mind, cancel it below.`
    : `Added "${r.entry.name}".`;
  render();
};

$("finish").onclick = () => $("finishConfirm").classList.remove("hidden");
$("finishYes").onclick = async () => {
  await send({ type: "finishSetup" });
  render();
};

chrome.storage.onChanged.addListener(render);
render();
