// Splendor Duel Match Log. Works on its own (GitHub Pages) and on the Game Night server, which also saves every match to SQLite.
"use strict";

// ------------------------------------------------------------------ auto-save to the Game Night server
// When this page is served by game-night-server, every save also goes to its SQLite database.
// On GitHub Pages there's no /api, the health check fails, and this quietly does nothing.
const Sync = (() => {
  let enabled = false, sending = false;
  const queue = new Map(), failed = new Map();   // keyed by game id, so two games never overwrite each other
  const savedHooks = [];                          // called with the game id after the server accepts it
  const ready = fetch("/api/health", { cache: "no-store" })
    .then((r) => r.ok && (r.headers.get("content-type") || "").includes("json"))
    .then((ok) => { enabled = Boolean(ok); if (enabled) show("Connected to the game server"); })
    .catch(() => {});

  function show(text, bad = false) {
    const el = document.getElementById("syncStatus");
    if (el) { el.textContent = text; el.style.color = bad ? "var(--red, #c00)" : ""; }
  }

  // Each save sends the whole game, so a later save also fixes any earlier one that failed.
  async function save(id, gameType, state) {
    await ready;
    if (!enabled || !id) return;
    queue.set(id, JSON.stringify({ game_type: gameType, state }));  // newer state for the same game replaces older
    flush();
  }

  async function flush() {
    if (sending) return;            // the running loop picks up anything queued meanwhile
    sending = true;
    while (queue.size) {
      const [id, body] = queue.entries().next().value;
      queue.delete(id);
      try {
        const r = await fetch(`/api/games/${encodeURIComponent(id)}`, {
          method: "PUT", headers: { "Content-Type": "application/json" }, body,
        });
        if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || `HTTP ${r.status}`);
        failed.delete(id);
        savedHooks.forEach((fn) => fn(id));
        show("✓ Saved to the game server");
      } catch (err) {
        failed.set(id, body);
        show(`Not saved to the server yet (${err.message}). It will retry on the next save.`, true);
      }
    }
    sending = false;
  }

  const retry = () => { failed.forEach((body, id) => queue.has(id) || queue.set(id, body)); flush(); };
  window.addEventListener("online", retry);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) retry(); });

  return { save, ready: () => ready.then(() => enabled), onSaved: (fn) => savedHooks.push(fn) };
})();

// crypto.randomUUID() only works on https or localhost. Over http://klisby it's undefined,
// so build an id from the time plus random letters instead.
const newGameId = (prefix) => `${prefix}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;

// ------------------------------------------------------------------ the match log
// Each match is its own "game" on the server: { id, label, players: [a, b], first: 0|1, winner: 0|1,
//   how: "points"|"crowns"|"color", color: "white"|...|null, prestige: [a, b]|null, crowns: [a, b]|null, playedAt }
const PLAYERS_KEY = "splendorduel-league:players";
const MATCHES_KEY = "splendorduel-league:matches";
const SEEN_KEY = "splendorduel-league:on-server";   // ids the server has confirmed, so a match deleted elsewhere isn't re-uploaded
const HOW = {
  points: { label: "20 prestige", icon: "★", c: "var(--blue)" },
  crowns: { label: "10 crowns", icon: "♛", c: "var(--yellow-ink)" },
  color: { label: "10 in one color", icon: "◆", c: "var(--green)" },
};
const COLORS = ["white", "blue", "green", "red", "black"];
const SIDE = ["var(--red)", "var(--blue)"];

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const readJSON = (key, fallback) => { try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; } };
const writeJSON = (key, value) => { try { localStorage.setItem(key, JSON.stringify(value)); } catch { toast("Couldn't save in this browser."); } };

let players = readJSON(PLAYERS_KEY, null);       // ["Justin", "Liz"]
let matches = readJSON(MATCHES_KEY, []);         // newest first
let seen = new Set(readJSON(SEEN_KEY, []));
let draft = { winner: null, how: null, color: null, first: null };
let onServer = false;

const samePair = (m) => players && m.players.length === 2 && m.players.every((p) => players.includes(p));
const storeMatches = () => writeJSON(MATCHES_KEY, matches);

// ------------------------------------------------------------------ rendering
function render() {
  const ready = Array.isArray(players) && players.length === 2;
  $("setup").classList.toggle("hidden", ready);
  $("main").classList.toggle("hidden", !ready);
  if (!ready) return showSetup(false);
  renderForm();
  renderRecord();
  renderHistory();
}

function showSetup(canCancel) {
  $("setup").classList.remove("hidden");
  $("main").classList.add("hidden");
  $("p0").value = players?.[0] || "";
  $("p1").value = players?.[1] || "";
  $("cancelPlayers").classList.toggle("hidden", !canCancel);
  $("setupErr").textContent = "";
}

function pickButtons(el, key) {
  el.innerHTML = players.map((p, i) =>
    `<button type="button" class="toggle" data-${key}="${i}" style="--c:${SIDE[i]}" aria-pressed="${draft[key] === i}">${esc(p)}</button>`).join("");
}

function renderForm() {
  pickButtons($("winPick"), "winner");
  pickButtons($("firstPick"), "first");
  document.querySelectorAll("[data-how]").forEach((b) => b.setAttribute("aria-pressed", String(draft.how === b.dataset.how)));
  $("colorField").classList.toggle("hidden", draft.how !== "color");
  $("colorPick").innerHTML = COLORS.map((c) =>
    `<button type="button" class="gem" data-color="${c}" style="--g:var(--gem-${c})" aria-pressed="${draft.color === c}" aria-label="${cap(c)}">${cap(c)}</button>`).join("");
  if (!$("extraGrid").children.length || $("extraGrid").dataset.for !== players.join("|")) {
    $("extraGrid").dataset.for = players.join("|");
    $("extraGrid").innerHTML = players.map((p, i) => `
      <div class="field"><label for="pp${i}">${esc(p)} prestige</label><input type="number" id="pp${i}" min="0" max="99" inputmode="numeric"></div>
      <div class="field"><label for="cr${i}">${esc(p)} crowns</label><input type="number" id="cr${i}" min="0" max="30" inputmode="numeric"></div>`).join("");
  }
}

function stats() {
  const mine = matches.filter(samePair);
  const s = players.map((name) => ({ name, wins: 0, points: 0, crowns: 0, color: 0, firstWins: 0, firstGames: 0, colors: {} }));
  for (const m of mine) {
    const w = s[players.indexOf(m.players[m.winner])];
    w.wins++; w[m.how]++;
    if (m.how === "color" && m.color) w.colors[m.color] = (w.colors[m.color] || 0) + 1;
    const f = s[players.indexOf(m.players[m.first])];
    f.firstGames++;
    if (m.first === m.winner) f.firstWins++;
  }
  // current streak: walk back from the newest match while the same person keeps winning
  let streak = null;
  for (const m of mine) {
    const w = m.players[m.winner];
    if (!streak) streak = { name: w, n: 1 };
    else if (streak.name === w) streak.n++;
    else break;
  }
  return { mine, s, streak };
}

function renderRecord() {
  const { mine, s, streak } = stats();
  const [a, b] = s;
  const leader = a.wins === b.wins ? null : a.wins > b.wins ? 0 : 1;
  $("bigScore").textContent = `${a.wins}–${b.wins}`;
  $("bigcard").style.setProperty("--champ", leader === null ? "var(--ink)" : SIDE[leader]);
  $("ribbon").textContent = leader === null ? "All square" : `${s[leader].name} leads`;
  $("headline").textContent = !mine.length ? "First duel awaits" : leader === null ? "All square" : `${s[leader].name} leads`;
  $("subline").innerHTML = !mine.length
    ? `Log your first match between <strong>${esc(a.name)}</strong> and <strong>${esc(b.name)}</strong> below.`
    : `<strong>${mine.length}</strong> match${mine.length === 1 ? "" : "es"} played.` +
      (streak && streak.n > 1 ? ` ${esc(streak.name)} has won the last <strong>${streak.n}</strong>.` : streak ? ` ${esc(streak.name)} won the last one.` : "");

  $("recordCards").innerHTML = s.map((p, i) => {
    const favColor = Object.entries(p.colors).sort((x, y) => y[1] - x[1])[0];
    return `<article class="pcard" style="--c:${SIDE[i]}">
      <div class="row" style="justify-content:space-between"><div class="name">${esc(p.name)}</div><div class="place num">${p.wins}</div></div>
      <span class="tag">${p.wins === 1 ? "1 win" : `${p.wins} wins`}${mine.length ? ` · ${Math.round((100 * p.wins) / mine.length)}%` : ""}</span>
      <dl class="stats">
        <dt>By 20 prestige</dt><dd class="num">${p.points}</dd>
        <dt>By 10 crowns</dt><dd class="num">${p.crowns}</dd>
        <dt>By one color</dt><dd class="num">${p.color}${favColor ? ` (mostly ${favColor[0]})` : ""}</dd>
        <dt>Won going first</dt><dd class="num">${p.firstWins} of ${p.firstGames}</dd>
      </dl>
    </article>`;
  }).join("");

  const firstGames = a.firstGames + b.firstGames, firstWins = a.firstWins + b.firstWins;
  const byHow = ["points", "crowns", "color"].map((h) => [h, a[h] + b[h]]).sort((x, y) => y[1] - x[1])[0];
  $("facts").innerHTML = !mine.length ? "" : `
    <div class="award" style="--c:var(--blue)"><div class="big num">${firstGames ? Math.round((100 * firstWins) / firstGames) : 0}%</div><h3>First-player wins</h3><p>${firstWins} of ${firstGames} matches went to whoever started.</p></div>
    <div class="award" style="--c:${HOW[byHow[0]].c}"><div class="big">${HOW[byHow[0]].icon}</div><h3>Most common win</h3><p>${HOW[byHow[0]].label}, ${byHow[1]} time${byHow[1] === 1 ? "" : "s"}.</p></div>
    <div class="award" style="--c:${streak ? SIDE[players.indexOf(streak.name)] : "var(--ink)"}"><div class="big num">${streak ? streak.n : 0}</div><h3>Current streak</h3><p>${streak ? esc(streak.name) : "Nobody yet"}.</p></div>`;
}

function describe(m) {
  const bits = [m.how === "color" && m.color ? `10 in ${m.color}` : HOW[m.how].label];
  bits.push(`${m.players[m.first]} went first`);
  if (m.prestige) bits.push(`prestige ${m.prestige[0]}–${m.prestige[1]}`);
  if (m.crowns) bits.push(`crowns ${m.crowns[0]}–${m.crowns[1]}`);
  return bits.join(" · ");
}

function renderHistory() {
  $("matchEmpty").classList.toggle("hidden", matches.length > 0);
  $("matchList").innerHTML = matches.map((m) => {
    const w = m.players[m.winner], side = players.indexOf(w);
    const when = new Date(m.playedAt).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
    return `<li style="--c:${side >= 0 ? SIDE[side] : "var(--muted)"}">
      <span class="how" style="--hc:${m.how === "color" && m.color ? `var(--gem-${m.color})` : HOW[m.how].c}" aria-hidden="true">${HOW[m.how].icon}</span>
      <div class="what"><b>${esc(w)} beat ${esc(m.players[1 - m.winner])}</b><span>${esc(describe(m))} · ${when}</span></div>
      <button class="iconbtn" type="button" data-del="${esc(m.id)}" aria-label="Remove this match">✕</button>
    </li>`;
  }).join("");
}

// ------------------------------------------------------------------ saving a match
function optionalPair(prefix, max) {
  const vals = [0, 1].map((i) => $(`${prefix}${i}`).value.trim());
  if (vals.every((v) => v === "")) return null;
  const nums = vals.map(Number);
  if (vals.some((v) => v === "") || nums.some((n) => !Number.isInteger(n) || n < 0 || n > max)) return undefined;
  return nums;
}

$("logForm").addEventListener("submit", (e) => {
  e.preventDefault();
  const err = $("logErr");
  if (draft.winner === null) return (err.textContent = "Tap who won.");
  if (!draft.how) return (err.textContent = "Tap how they won.");
  if (draft.how === "color" && !draft.color) return (err.textContent = "Tap the color they won with.");
  if (draft.first === null) return (err.textContent = "Tap who went first.");
  const prestige = optionalPair("pp", 99), crowns = optionalPair("cr", 30);
  if (prestige === undefined || crowns === undefined) return (err.textContent = "Fill in both players' prestige or crowns, or leave both blank.");
  err.textContent = "";
  const m = {
    id: newGameId("sd"), label: "Splendor Duel", players: [...players], first: draft.first, winner: draft.winner,
    how: draft.how, color: draft.how === "color" ? draft.color : null, prestige, crowns, playedAt: new Date().toISOString(),
  };
  matches.unshift(m);
  storeMatches();
  Sync.save(m.id, "splendorduel", m);
  draft = { winner: null, how: null, color: null, first: null };
  $("logForm").reset();
  $("extras").open = false;
  render();
  toast(`Saved: ${m.players[m.winner]} wins`);
});

$("logForm").addEventListener("click", (e) => {
  const b = e.target.closest("button");
  if (!b || b.type === "submit") return;
  if (b.dataset.winner !== undefined) draft.winner = Number(b.dataset.winner);
  else if (b.dataset.first !== undefined) draft.first = Number(b.dataset.first);
  else if (b.dataset.how) { draft.how = b.dataset.how; if (draft.how !== "color") draft.color = null; }
  else if (b.dataset.color) draft.color = b.dataset.color;
  else return;
  $("logErr").textContent = "";
  renderForm();
});

$("matchList").addEventListener("click", (e) => {
  const b = e.target.closest("[data-del]");
  if (!b) return;
  const m = matches.find((x) => x.id === b.dataset.del);
  if (!m) return;
  ask(`Remove ${m.players[m.winner]}'s win from the log? This can't be undone.`, async () => {
    if (onServer) {
      const r = await fetch(`/api/games/${encodeURIComponent(m.id)}`, { method: "DELETE" }).catch(() => null);
      if (r && !r.ok && r.status !== 404) return toast("Couldn't remove it from the server. Try again.");
      if (!r) return toast("Couldn't reach the server. Try again.");
    }
    matches = matches.filter((x) => x.id !== m.id);
    seen.delete(m.id);
    storeMatches();
    writeJSON(SEEN_KEY, [...seen]);
    render();
    toast("Match removed");
  });
});

// ------------------------------------------------------------------ players
$("savePlayers").addEventListener("click", () => {
  const names = [$("p0").value.trim(), $("p1").value.trim()];
  if (names.some((n) => !n)) return ($("setupErr").textContent = "Enter both names.");
  if (names[0].toLowerCase() === names[1].toLowerCase()) return ($("setupErr").textContent = "Use two different names.");
  players = names;
  writeJSON(PLAYERS_KEY, players);
  draft = { winner: null, how: null, color: null, first: null };
  render();
});
$("cancelPlayers").addEventListener("click", render);
$("changePlayers").addEventListener("click", () => showSetup(true));

// ------------------------------------------------------------------ CSV
$("csvBtn").addEventListener("click", () => {
  const q = (v) => (/[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : v);
  const lines = [["Date", "Winner", "Loser", "Win by", "Color", "Went first", "Winner prestige", "Loser prestige", "Winner crowns", "Loser crowns"]];
  for (const m of [...matches].reverse()) {
    const w = m.winner, l = 1 - w;
    lines.push([m.playedAt.slice(0, 10), m.players[w], m.players[l], HOW[m.how].label, m.color || "", m.players[m.first],
      m.prestige?.[w] ?? "", m.prestige?.[l] ?? "", m.crowns?.[w] ?? "", m.crowns?.[l] ?? ""]);
  }
  const blob = new Blob([lines.map((r) => r.map(q).join(",")).join("\n") + "\n"], { type: "text/csv" });
  const a = Object.assign(document.createElement("a"), { href: URL.createObjectURL(blob), download: "splendor-duel-matches.csv" });
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
});

// ------------------------------------------------------------------ helpers
function ask(text, onYes) {
  $("confirmText").textContent = text;
  $("confirmDlg").classList.remove("hidden");
  $("confirmYes").focus();
  $("confirmYes").onclick = () => { $("confirmDlg").classList.add("hidden"); onYes(); };
  $("confirmNo").onclick = () => $("confirmDlg").classList.add("hidden");
}
let toastTimer;
function toast(msg) {
  const t = $("toast");
  t.textContent = msg;
  t.classList.remove("hidden");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.add("hidden"), 2400);
}

// ------------------------------------------------------------------ server: merge matches from every device
// The server is the shared copy. Matches only on this device get uploaded; ones the server
// used to have but no longer does were removed on another device, so they're dropped here too.
async function syncWithServer() {
  const r = await fetch("/api/games?type=splendorduel&full=1", { cache: "no-store" }).catch(() => null);
  if (!r || !r.ok) return;
  const remote = (await r.json()).map((g) => ({ ...g.state, id: g.id })).filter((m) => m && Array.isArray(m.players));
  const remoteIds = new Set(remote.map((m) => m.id));
  const localOnly = matches.filter((m) => !remoteIds.has(m.id) && !seen.has(m.id));
  localOnly.forEach((m) => Sync.save(m.id, "splendorduel", m));
  matches = [...remote, ...localOnly].sort((x, y) => String(y.playedAt).localeCompare(String(x.playedAt)));
  seen = remoteIds;   // only what the server has confirmed; a failed upload retries next time
  storeMatches();
  writeJSON(SEEN_KEY, [...seen]);
  // Use the server's players if this device hasn't picked any yet
  if (!players && matches.length) { players = [...matches[0].players]; writeJSON(PLAYERS_KEY, players); }
  render();
}

// Once the server confirms a match, remember that, so if it's later removed on another device it's dropped here too
Sync.onSaved((id) => { seen.add(id); writeJSON(SEEN_KEY, [...seen]); });

Sync.ready().then((ok) => {
  onServer = ok;
  if (!ok) return;
  document.querySelectorAll("[data-server]").forEach((el) => (el.hidden = false));
  syncWithServer();
});
render();
