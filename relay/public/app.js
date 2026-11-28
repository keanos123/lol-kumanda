"use strict";
// LoL Kumanda - telefon arayüzü

const CDN = "https://raw.communitydragon.org/latest/plugins/rcp-be-lol-game-data/global/default";
const POS_CDN = "https://raw.communitydragon.org/latest/plugins/rcp-fe-lol-static-assets/global/default/svg";
const champImg = (id) => `${CDN}/v1/champion-icons/${id}.png`;
const splashImg = (id) => `${CDN}/v1/champion-splashes/${id}/${id}000.jpg`;
const profImg = (id) => `${CDN}/v1/profile-icons/${id}.jpg`;
const spellImg = (p) => (p ? `${CDN}/${p.replace(/^\/lol-game-data\/assets\//i, "").toLowerCase()}` : "");
const FILL_SVG = "data:image/svg+xml," + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="#c8aa6e"><circle cx="6" cy="6" r="2.6"/><circle cx="18" cy="6" r="2.6"/><circle cx="12" cy="12" r="2.6"/><circle cx="6" cy="18" r="2.6"/><circle cx="18" cy="18" r="2.6"/></svg>');
const posImg = (p) => (p === "FILL" ? FILL_SVG : `${POS_CDN}/position-${String(p).toLowerCase()}.svg`);
const EMPTY = "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";

const POS = [["TOP", "Üst"], ["JUNGLE", "Orman"], ["MIDDLE", "Orta"], ["BOTTOM", "Alt"], ["UTILITY", "Destek"], ["FILL", "Farketmez"]];
const POS_NAME = Object.fromEntries(POS);
const ROLES = [["", "Hepsi"], ["fav", "★ Favoriler"], ["assassin", "Suikastçı"], ["fighter", "Dövüşçü"], ["mage", "Büyücü"], ["marksman", "Nişancı"], ["support", "Destek"], ["tank", "Tank"]];
const PHASE_TR = { PLANNING: "Hazırlık", BAN_PICK: "Ban ve seçim", FINALIZATION: "Son hazırlık", GAME_STARTING: "Oyun başlıyor" };
const FEATURED = [420, 440, 400, 480, 490, 450, 2400, 1700, 1750, 900, 1900];

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const store = {
  get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} },
};
const norm = (s) => String(s).toLocaleLowerCase("tr").replace(/ı/g, "i").normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]/g, "");
const fmt = (sec) => { sec = Math.max(0, Math.floor(sec || 0)); return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, "0")}`; };

const app = {
  key: null, ws: null, wsOpen: false, pcOnline: false, lastMsg: 0,
  S: null, ST: null, recvAt: 0,
  champ: new Map(), spells: new Map(), queues: new Map(),
  pending: new Map(), seq: 0,
  screen: "", lastHtml: "",
  sel: 0, search: "", role: "", gridKey: "",
  favs: new Set(store.get("favs", [])),
  lastQueue: store.get("lastQueue", null),
  sound: store.get("sound", true), wake: store.get("wake", false), wakeLock: null,
  prevPhase: null, prevTurn: null, lastChamp: 0, alarm: null,
};

// ------------------------------------------------------------ bağlantı

function readKey() {
  const m = location.hash.match(/k=([A-Za-z0-9_-]{16,64})/);
  if (m) { store.set("key", m[1]); return m[1]; }
  const k = store.get("key", null);
  // Ana ekrana eklerken link kodu taşısın diye adres çubuğuna geri yaz
  if (k) history.replaceState(null, "", `${location.pathname}#k=${k}`);
  return k;
}

function setKey(k) {
  store.set("key", k);
  app.key = k;
  history.replaceState(null, "", `${location.pathname}#k=${k}`);
  connect();
  render();
}

function connect() {
  if (!app.key) return render();
  if (app.ws && app.ws.readyState <= 1) return;
  const proto = location.protocol === "https:" ? "wss:" : "ws:";
  const ws = new WebSocket(`${proto}//${location.host}/ws?role=phone&key=${encodeURIComponent(app.key)}`);
  app.ws = ws;
  ws.onopen = () => { app.wsOpen = true; app.lastMsg = Date.now(); render(); };
  ws.onmessage = (e) => onMsg(e.data);
  ws.onclose = () => {
    if (app.ws !== ws) return;
    app.wsOpen = false; app.pcOnline = false;
    render();
    clearTimeout(app.rt);
    app.rt = setTimeout(connect, 1500);
  };
  ws.onerror = () => { try { ws.close(); } catch {} };
}

function reconnectNow() {
  const old = app.ws;
  app.ws = null; app.wsOpen = false;
  try { old && old.close(); } catch {}
  connect();
}

setInterval(() => { if (app.ws && app.ws.readyState === 1) app.ws.send("ping"); }, 20000);

document.addEventListener("visibilitychange", () => {
  if (document.hidden) return;
  // iPhone arka planda bağlantıyı dondurur; döndüğümüzde tazele
  if (!app.ws || app.ws.readyState > 1 || Date.now() - app.lastMsg > 25000) reconnectNow();
  else if (app.pcOnline) cmd("sync").catch(() => {});
  requestWake();
});

function onMsg(d) {
  app.lastMsg = Date.now();
  if (d === "pong") return;
  let m;
  try { m = JSON.parse(d); } catch { return; }
  if (m.t === "pc") {
    app.pcOnline = !!m.online;
    if (!m.online) app.S = null;
    render();
  } else if (m.t === "static") {
    app.ST = m;
    app.champ = new Map(m.champs.filter((c) => c[0] > 0 && c[0] < 10000).map((c) => [c[0], { id: c[0], name: c[1], alias: c[2], roles: c[3] || [], n: norm(c[1]) }]));
    app.spells = new Map(m.spells.map((s) => [s[0], { id: s[0], name: s[1], icon: s[2], modes: s[3] || [] }]));
    app.queues = new Map(m.queues.map((q) => [q[0], { id: q[0], name: q[1], mode: q[2], cat: q[3], ranked: q[4] }]));
    app.gridKey = "";
    if (app.champ.size < 100) loadChampsCdn();
    render();
  } else if (m.t === "state") {
    app.S = m.s;
    app.recvAt = Date.now();
    onState();
    render();
  } else if (m.t === "res") {
    const p = app.pending.get(m.id);
    if (p) {
      app.pending.delete(m.id);
      clearTimeout(p.to);
      m.ok ? p.res(m.data) : p.rej(new Error(m.error || "Hata"));
    }
  }
}

// Bilgisayardan şampiyon listesi boş gelirse (LoL yeni açıldıysa) listeyi CDN'den al
let champCdnBusy = false;
async function loadChampsCdn() {
  if (champCdnBusy || app.champ.size >= 100) return;
  champCdnBusy = true;
  try {
    const r = await fetch(`${CDN}/v1/champion-summary.json`, { cache: "force-cache" });
    const list = await r.json();
    const m = new Map();
    for (const c of list) {
      if (!(c.id > 0 && c.id < 10000)) continue;
      m.set(c.id, { id: c.id, name: c.name, alias: c.alias || "", roles: c.roles || [], n: norm(c.name) });
    }
    if (m.size > app.champ.size) { app.champ = m; app.gridKey = ""; render(); }
  } catch {} finally { champCdnBusy = false; }
}

function cmd(a, p = {}) {
  return new Promise((res, rej) => {
    if (!app.ws || app.ws.readyState !== 1) return rej(new Error("Bağlantı yok"));
    const id = ++app.seq;
    const to = setTimeout(() => { app.pending.delete(id); rej(new Error("Bilgisayardan cevap gelmedi")); }, 12000);
    app.pending.set(id, { res, rej, to });
    app.ws.send(JSON.stringify({ t: "cmd", id, a, p }));
  });
}

async function act(btn, a, p, okMsg) {
  btn && btn.classList.add("busy");
  try {
    const r = await cmd(a, p);
    if (okMsg) toast(okMsg, true);
    return r;
  } catch (e) {
    toast(e.message);
  } finally {
    btn && btn.classList.remove("busy");
  }
}

function toast(msg, ok) {
  const t = $("#toast");
  t.textContent = msg;
  t.className = ok ? "ok" : "";
  t.hidden = false;
  clearTimeout(app.tt);
  app.tt = setTimeout(() => (t.hidden = true), 3200);
}

// ------------------------------------------------------------ ses ve ekran

let ac = null;
function unlockAudio() {
  if (!ac) { try { ac = new (window.AudioContext || window.webkitAudioContext)(); } catch {} }
  if (ac && ac.state === "suspended") ac.resume();
}
document.addEventListener("touchend", unlockAudio, { passive: true });
document.addEventListener("click", unlockAudio);

function beep(pattern = [[880, 0.12], [0, 0.05], [1175, 0.2]]) {
  if (!app.sound || !ac) return;
  let t = ac.currentTime + 0.01;
  for (const [f, d] of pattern) {
    if (f) {
      const o = ac.createOscillator(), g = ac.createGain();
      o.type = "triangle"; o.frequency.value = f;
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(0.5, t + 0.01);
      g.gain.exponentialRampToValueAtTime(0.0001, t + d);
      o.connect(g).connect(ac.destination);
      o.start(t); o.stop(t + d + 0.03);
    }
    t += d;
  }
}
function startAlarm() {
  if (app.alarm) return;
  const ring = () => beep([[988, 0.14], [0, 0.04], [1319, 0.14], [0, 0.04], [1568, 0.25]]);
  ring();
  app.alarm = setInterval(ring, 1400);
}
function stopAlarm() { clearInterval(app.alarm); app.alarm = null; }

async function requestWake() {
  if (!app.wake || !("wakeLock" in navigator) || document.hidden) return;
  try { app.wakeLock = await navigator.wakeLock.request("screen"); } catch {}
}

// ------------------------------------------------------------ durum geçişleri

function onState() {
  const S = app.S;
  const phase = S.phase;
  const rc = S.search && S.search.rc;
  if (phase === "ReadyCheck" && rc && rc.response === "None" && !S.autoAccept) startAlarm();
  else stopAlarm();
  if (phase === "ReadyCheck" && app.prevPhase !== "ReadyCheck") document.title = "⚔ MAÇ BULUNDU";
  if (phase !== "ReadyCheck") document.title = "LoL Kumanda";

  if (phase !== "ChampSelect" && app.prevPhase === "ChampSelect") { app.sel = 0; app.search = ""; }
  if (phase === "ChampSelect" && app.prevPhase !== "ChampSelect") { loadChampsCdn(); app.sel = 0; app.search = ""; app.role = ""; app.gridKey = ""; app.prevTurn = null; app.prevTurnType = null; }
  const cs = S.cs;
  const turnId = cs && cs.turn ? cs.turn.id : null;
  if (cs && turnId !== app.prevTurn) {
    const mine = cs.myTeam.find((p) => p.me) || {};
    const banned = new Set([...cs.bansMy, ...cs.bansTheir]);
    if (turnId) {
      beep();
      const ban = cs.turn.type === "ban";
      if (cs.turn.champ) app.sel = cs.turn.champ;
      else {
        // kendi seçmek istediğin şampiyonu yanlışlıkla banlama; banlanmış olanı seçili bırakma
        if (ban && (app.sel === mine.intent || app.sel === mine.champ)) app.sel = 0;
        if (!ban && banned.has(app.sel)) app.sel = 0;
        if (!ban && !app.sel) app.sel = mine.intent || mine.champ || 0;
        if (app.sel) cmd("hover", { champ: app.sel }).catch(() => {});
      }
    } else if (app.prevTurnType === "ban") {
      app.sel = mine.intent || 0;
    }
    app.prevTurnType = turnId ? cs.turn.type : null;
  }
  app.prevTurn = turnId;
  if (cs && cs.myChamp) app.lastChamp = cs.myChamp;
  app.prevPhase = phase;
}

// ------------------------------------------------------------ çizim

function screenName() {
  if (!app.key) return "pair";
  if (!app.wsOpen) return "connecting";
  if (!app.pcOnline) return "offline";
  if (!app.S) return "loading";
  if (!app.S.lcu) return "closed";
  switch (app.S.phase) {
    case "None": return "home";
    case "Lobby": return app.S.lobby ? "lobby" : "loading";
    case "Matchmaking": return "queue";
    case "ReadyCheck": return "ready";
    case "ChampSelect": return app.S.cs ? "cs" : "loading";
    case "GameStart": case "InProgress": case "Reconnect": return "ingame";
    case "WaitingForStats": case "PreEndOfGame": case "EndOfGame": return "post";
    case "Loading": return "loading";
    default: return "other";
  }
}

function render() {
  renderTop();
  renderInvites();
  const scr = screenName();
  const main = $("#main");
  if (scr === "cs") {
    renderCS(scr !== app.screen);
    app.screen = scr;
    tick();
    return;
  }
  lockbar().hidden = true;
  main.classList.remove("has-dock");
  const html = SCREENS[scr]();
  if (scr !== app.screen || html !== app.lastHtml) {
    main.innerHTML = html;
    app.lastHtml = html;
  }
  app.screen = scr;
  tick();
}

function setHTML(el, html) {
  if (el && el._h !== html) { el.innerHTML = html; el._h = html; }
}

function renderTop() {
  const me = app.S && app.S.me;
  setHTML($("#me"), me && me.name
    ? `<img src="${profImg(me.icon)}" alt=""><div class="mt"><div class="n">${esc(me.name)}</div><div class="l">Seviye ${esc(me.level)}</div></div>`
    : `<div class="brand">LoL <b>Kumanda</b></div>`);
  const c = $("#conn");
  const st = app.wsOpen && app.pcOnline && app.S && app.S.lcu ? ["ok", "Bağlı"] : app.wsOpen && app.pcOnline ? ["mid", "LoL kapalı"] : app.wsOpen ? ["bad", "PC kapalı"] : ["bad", "Bağlantı yok"];
  c.className = "conn " + st[0];
  setHTML(c, `<i></i>${st[1]}`);
}

function renderInvites() {
  const inv = (app.S && app.S.lcu && app.S.invites) || [];
  setHTML($("#invites"), inv.map((i) => `
    <div class="invite"><div class="grow"><b>${esc(i.from)} seni çağırıyor</b><span>${esc(qName(i.queueId))}</span></div>
    <button class="btn sm go" data-act="inviteAccept" data-id="${esc(i.id)}">Katıl</button>
    <button class="btn sm sq" data-act="inviteDecline" data-id="${esc(i.id)}" aria-label="Reddet">${I("x", 18)}</button></div>`).join(""));
}

function qName(id) { const q = app.queues.get(id); return q ? q.name : id ? `Mod ${id}` : ""; }

const ICONS = {
  bolt: '<path d="M13 2 4 14h7l-1 8 9-12h-7l1-8z"/>',
  power: '<path d="M12 3v9"/><path d="M6.3 7.2a8 8 0 1 0 11.4 0"/>',
  pc: '<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/>',
  wifi: '<path d="M2 9a15 15 0 0 1 20 0"/><path d="M5.5 12.5a10 10 0 0 1 13 0"/><path d="M9 16a5 5 0 0 1 6 0"/><path d="M12 19.5h.01"/>',
  sword: '<path d="M14.5 17.5 3 6V3h3l11.5 11.5"/><path d="m13 19 6-6M16 16l4 4M19 21l2-2"/>',
  check: '<path d="m5 12 5 5 9-10"/>',
  x: '<path d="M6 6l12 12M18 6 6 18"/>',
  userPlus: '<circle cx="9" cy="8" r="4"/><path d="M2 21a7 7 0 0 1 14 0M19 8v6M16 11h6"/>',
  exit: '<path d="M15 4h3a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-3M10 17l5-5-5-5M15 12H3"/>',
  star: '<path d="m12 3 2.8 5.8 6.2.9-4.5 4.4 1 6.2L12 17.4 6.5 20.3l1-6.2L3 9.7l6.2-.9z"/>',
  dice: '<rect x="4" y="4" width="16" height="16" rx="3"/><path d="M9 9h.01M15 15h.01M15 9h.01M9 15h.01"/>',
  sparkle: '<path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z"/><path d="M19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8z"/>',
  trophy: '<path d="M8 4h8v5a4 4 0 0 1-8 0zM8 6H4v1a4 4 0 0 0 4 4M16 6h4v1a4 4 0 0 1-4 4M12 13v4M8 21h8M9 17h6"/>',
  phone: '<rect x="7" y="2" width="10" height="20" rx="2"/><path d="M11 18h2"/>',
  pad: '<rect x="2" y="7" width="20" height="11" rx="5"/><path d="M7 11v3M5.5 12.5h3M16 12h.01M18 14h.01"/>',
  replay: '<path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>',
  chev: '<path d="m9 6 6 6-6 6"/>',
  bell: '<path d="M6 8a6 6 0 0 1 12 0c0 7 3 8 3 8H3s3-1 3-8"/><path d="M10 20a2 2 0 0 0 4 0"/>',
  hourglass: '<path d="M6 3h12M6 21h12M7 3v3a5 5 0 0 0 10 0V3M7 21v-3a5 5 0 0 1 10 0v3"/>',
  flag: '<path d="M5 21V4M5 4h11l-2 4 2 4H5"/>',
  crown: '<path d="m3 8 4 4 5-7 5 7 4-4-2 11H5z"/>',
  ban: '<circle cx="12" cy="12" r="9"/><path d="m5.6 5.6 12.8 12.8"/>',
};
const I = (n, s = 20) => `<svg class="ic" viewBox="0 0 24 24" width="${s}" height="${s}" aria-hidden="true">${ICONS[n] || ""}</svg>`;

function toggleRow(act, on, title, sub, icon = "bolt") {
  return `<button class="toggle-row" data-act="${act}">
    <span class="ti">${I(icon, 18)}</span>
    <span class="grow"><b>${title}</b><span>${sub}</span></span><span class="switch ${on ? "on" : ""}"></span></button>`;
}
const autoRow = () => toggleRow("autoAccept", app.S && app.S.autoAccept, "Otomatik kabul", "Maç bulununca bilgisayar kendisi kabul eder", "check");

function stateBox(ico, title, text, extra = "", tone = "") {
  return `<div class="state ${tone}"><div class="emblem">${I(ico, 34)}</div><div class="big-title">${title}</div><p>${text}</p>${extra}</div>`;
}
const dock = (html) => `<div class="dock"><div class="dock-in">${html}</div></div>`;

const MODE_GROUPS = [["Sihirdar Vadisi", "sword"], ["Eğlence modları", "sparkle"], ["Yapay zekâya karşı", "pad"], ["Taktik Savaşlar", "trophy"]];

const SCREENS = {
  pair: () => `<div class="state pair"><div class="emblem">${I("phone", 34)}</div><div class="big-title">Bilgisayarınla eşleştir</div>
    <ol class="steps"><li>Bilgisayarda <b>LoL Kumanda</b> programını aç.</li>
    <li>Ekrandaki QR kodu iPhone kamerasıyla okut.</li>
    <li>Açılan sayfada <b>Paylaş → Ana Ekrana Ekle</b>.</li></ol>
    <input id="pair-in" placeholder="ya da linki buraya yapıştır" autocapitalize="off" autocorrect="off" spellcheck="false">
    <button class="btn primary" data-act="pairSubmit">Bağlan</button></div>`,

  connecting: () => stateBox("wifi", "Bağlanıyor", "Sunucuya bağlanılıyor. İnternetin açık mı?", `<div class="spinner"></div>`),

  offline: () => stateBox("pc", "Bilgisayar kapalı",
    "Bilgisayarında <b>LoL Kumanda</b> programı açık değil. Açtığında bu ekran kendiliğinden güncellenir.", "", "dim"),

  loading: () => stateBox("hourglass", "Yükleniyor", "Bilgisayardan bilgi bekleniyor.", `<div class="spinner"></div>`),

  closed: () => stateBox("power", "LoL kapalı",
    "Bilgisayar açık ama oyun kapalı. Buradan başlatabilirsin (Riot Client'ta “Oturumu açık tut” seçili olmalı).",
    `<button class="btn primary huge" data-act="launch">${I("power")} LoL'ü başlat</button>`),

  home: () => {
    const qs = [...app.queues.values()];
    const groups = MODE_GROUPS.map((g) => [...g, []]);
    for (const q of qs) {
      const g = q.mode === "TFT" ? 3 : q.cat === "VersusAi" ? 2 : ["CLASSIC", "SWIFTPLAY"].includes(q.mode) ? 0 : 1;
      groups[g][2].push(q);
    }
    const rank = (q) => { const i = FEATURED.indexOf(q.id); return i < 0 ? 999 : i; };
    let h = "";
    const last = app.queues.get(app.lastQueue);
    if (last) {
      h += `<section class="hero"><div class="eyebrow">Hızlı başlat</div><div class="hero-t">${esc(last.name)}</div>
        <div class="hero-s">Lobi kurulur, hemen sıraya girilir</div>
        <button class="btn go" data-act="quick" data-q="${last.id}">${I("bolt")} Sıraya gir</button></section>`;
    }
    h += autoRow();
    for (const [title, icon, list] of groups) {
      if (!list.length) continue;
      list.sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name, "tr"));
      h += `<h2>${title}</h2><div class="list-card">` + list.map((q) => `
        <button class="mode-row" data-act="lobby" data-q="${q.id}">
          <span class="mi ${q.ranked ? "ranked" : ""}">${I(q.ranked ? "crown" : icon, 18)}</span>
          <span class="grow"><b>${esc(q.name)}</b>${q.ranked ? `<small class="gold">Dereceli</small>` : q.cat === "VersusAi" ? "<small>Botlara karşı</small>" : ""}</span>
          ${q.id === app.lastQueue ? `<span class="tag">Son</span>` : ""}${I("chev", 18)}</button>`).join("") + `</div>`;
    }
    if (!qs.length) h += `<div class="spinner" style="margin-top:40px"></div>`;
    return h;
  },

  lobby: () => {
    const L = app.S.lobby;
    const size = Math.min(Math.max(L.maxSize || 5, L.members.length), 5);
    let h = `<div class="eyebrow">Lobi</div><div class="page-t">${esc(qName(L.queueId))}</div><div class="party">`;
    for (let i = 0; i < size; i++) {
      const m = L.members[i];
      if (!m) { h += `<button class="pm empty" data-act="friends"><span class="pa">${I("userPlus", 20)}</span><span class="pn">Davet et</span></button>`; continue; }
      const poss = L.showPositions ? [m.pos1, m.pos2].filter((p) => p && p !== "UNSELECTED") : [];
      h += `<div class="pm ${m.me ? "me" : ""}"><span class="pa"><img src="${profImg(m.icon)}" alt="">${m.leader ? `<i class="lead">${I("crown", 11)}</i>` : ""}</span>
        <span class="pn">${esc(m.name)}</span><span class="pp">${poss.map((p) => `<img src="${posImg(p)}" alt="">`).join("")}</span></div>`;
    }
    h += `</div>`;
    if (L.showPositions) {
      const row = (which, cur) => `<div class="roles">` + POS.map(([k, n]) => {
        const dis = which === 2 && (L.pos1 === "FILL" || k === L.pos1);
        return `<button class="role ${cur === k ? "sel" : ""}" data-act="pos" data-w="${which}" data-p="${k}" ${dis ? "disabled" : ""}>
          <img src="${posImg(k)}" alt="" onerror="this.style.visibility='hidden'"><span>${n}</span></button>`;
      }).join("") + `</div>`;
      h += `<h2>Ana pozisyon</h2>${row(1, L.pos1)}`;
      if (L.pos1 !== "FILL") h += `<h2>İkinci pozisyon</h2>${row(2, L.pos2)}`;
    }
    if (L.restrictions && L.restrictions.length) {
      h += `<div class="note warn">Sıraya girilemiyor: ${esc(L.restrictions.join(", "))}</div>`;
    }
    h += `<div style="margin-top:18px">${autoRow()}</div>`;
    let main;
    if (L.isLeader) main = `<button class="btn go" data-act="search" ${L.canStart ? "" : "disabled"}>${L.canStart ? "SIRAYA GİR" : L.showPositions ? "Pozisyon seç" : "Bekleniyor"}</button>`;
    else main = `<div class="btn ghost">Sırayı lider başlatır</div>`;
    h += dock(`<button class="btn sq" data-act="friends" aria-label="Davet et">${I("userPlus")}</button>${main}<button class="btn sq" data-act="leave" aria-label="Lobiden çık">${I("exit")}</button>`);
    return h;
  },

  queue: () => {
    const s = app.S.search || {};
    const L = app.S.lobby;
    let h = `<div class="queue">
      <div class="q-ring"><svg viewBox="0 0 200 200"><circle class="trk" cx="100" cy="100" r="92"/><circle class="arc" cx="100" cy="100" r="92"/></svg>
        <div class="q-in"><div class="lb">Sırada</div><div class="tm" data-tick="queue">0:00</div><div class="est">Tahmini ${fmt(s.est)}</div></div></div>
      <div class="q-mode">${esc(L ? qName(L.queueId) : "")}</div></div>`;
    if (s.penalty > 0) h += `<div class="note warn center">Sıra cezası: <b data-tick="penalty"></b></div>`;
    h += autoRow();
    h += dock(`<button class="btn danger" data-act="cancel">${I("x")} Sıradan çık</button>`);
    return h;
  },

  ready: () => {
    const rc = (app.S.search && app.S.search.rc) || {};
    if (rc.response === "Accepted") return stateBox("check", "Kabul ettin", "Diğer oyuncular bekleniyor…", `<div class="spinner"></div>`, "good");
    if (rc.response === "Declined") return stateBox("x", "Reddettin", "Sıraya geri dönülüyor…", "", "bad");
    return `<div class="ready"><div class="found">MAÇ BULUNDU</div>
      <button class="accept" data-act="accept"><svg viewBox="0 0 220 220"><circle class="trk" cx="110" cy="110" r="102"/><circle class="arc" data-tick="readyRing" cx="110" cy="110" r="102"/></svg>
        <span class="a-in"><span class="a-t">KABUL ET</span><span class="a-cd" data-tick="ready"></span></span></button>
      <button class="btn link" data-act="decline">Reddet</button></div>`;
  },

  ingame: () => {
    const c = app.lastChamp;
    return (c ? `<div class="bg-splash" style="background-image:url('${splashImg(c)}')"></div>` : "") +
      stateBox("sword", app.S.phase === "Reconnect" ? "Oyuna yeniden bağlan" : "Oyun başladı", "Bilgisayarının başına geç. İyi oyunlar!");
  },

  post: () => stateBox("flag", "Maç bitti", "Aynı modda bir tane daha?",
    `<button class="btn go" data-act="playAgain">${I("replay")} Tekrar oyna</button>`),

  other: () => stateBox("pad", esc(app.S.phase), "İstemci şu an bu ekranda. Bilgisayardan devam etmen gerekebilir."),
};

// ------------------------------------------------------------ şampiyon seçimi

function lockbar() {
  let el = $("#lockbar");
  if (!el) {
    el = document.createElement("div");
    el.id = "lockbar"; el.className = "dock lockbar"; el.hidden = true;
    el.innerHTML = `<div class="dock-in"><div class="lb-sel"><img id="lb-img" src="${EMPTY}" alt="">
        <div class="lb-txt"><div id="lb-name"></div><button class="lb-star" id="lb-star" data-act="fav">${I("star", 13)} <span>Favori</span></button></div></div>
      <button class="btn link sm" id="lb-skip" data-act="skipBan" hidden>Ban atma</button>
      <button class="btn" id="lb-btn" data-act="lock"></button></div>`;
    document.body.appendChild(el);
  }
  return el;
}

function renderCS(fresh) {
  const main = $("#main");
  if (fresh) {
    main.innerHTML = `
      <div class="cs-head"><div class="splash" id="cs-splash"></div>
        <div class="cs-top"><span class="cs-phase" id="cs-phase"></span><span class="cs-timer" id="cs-timer" data-tick="cs"></span></div>
        <div class="cs-bar"><i data-tick="csbar"></i></div>
        <div id="cs-turn"></div></div>
      <div id="cs-teams"></div>
      <div id="cs-picker">
        <div class="picker-bar"><label class="search">${I("search", 18)}<input id="cs-search" type="search" placeholder="Şampiyon ara" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false"></label>
        <div class="chips" id="cs-chips"></div></div>
        <div class="grid" id="cs-grid"></div>
      </div>
      <div id="cs-load"></div>`;
    app.lastHtml = "";
    app.gridKey = "";
    $("#cs-search").addEventListener("input", (e) => { app.search = e.target.value; renderGrid(); });
  }
  const cs = app.S.cs;
  const turn = cs.turn;
  setHTML($("#cs-phase"), esc(PHASE_TR[cs.timer] || cs.timer || ""));
  const sp = $("#cs-splash");
  const champForSplash = cs.myChamp || app.sel;
  const bg = champForSplash ? `url("${splashImg(champForSplash)}")` : "";
  if (sp.style.backgroundImage !== bg) sp.style.backgroundImage = bg;

  let turnHtml;
  if (turn && turn.type === "ban") turnHtml = `<div class="turn ban">${I("ban", 18)} Banlama sırası sende</div>`;
  else if (turn) turnHtml = `<div class="turn pick">${I("sword", 18)} Seçme sırası sende</div>`;
  else if (cs.locked && cs.myChamp) turnHtml = `<div class="turn done">${I("check", 18)} ${esc((app.champ.get(cs.myChamp) || {}).name || "")} kilitlendi</div>`;
  else turnHtml = `<div class="turn wait">${I("hourglass", 16)} Sıranı bekliyorsun</div>`;
  setHTML($("#cs-turn"), turnHtml);

  setHTML($("#cs-teams"), teamsHtml(cs));
  setHTML($("#cs-load"), loadoutHtml(cs));

  const canPick = !!turn || (!!cs.pickActionId && !cs.locked);
  $("#cs-picker").hidden = !canPick;
  const lb = lockbar();
  lb.hidden = !canPick;
  main.classList.toggle("has-dock", canPick);
  if (canPick) {
    setHTML($("#cs-chips"), ROLES.map(([k, n]) => `<button class="chip ${app.role === k ? "on" : ""}" data-act="role" data-r="${k}">${n}</button>`).join(""));
    renderGrid();
  }
  updateSel();
}

function teamsHtml(cs) {
  const slot = (p, enemy) => {
    const c = p.champ || p.intent;
    const cls = ["slot", p.me ? "me" : "", p.locked ? "locked" : c ? (p.intent ? "intent" : "hover") : "", p.me && cs.turn ? "acting" : ""].join(" ");
    const pos = String(p.pos || "").toUpperCase();
    const label = enemy ? "" : (p.me ? "Sen" : p.name || POS_NAME[pos] || "");
    return `<div class="${cls}"><div class="av">${c ? `<img class="ci" src="${champImg(c)}" alt="">` : ""}
      ${!enemy && pos && POS_NAME[pos] ? `<img class="pos" src="${posImg(pos)}" alt="">` : ""}</div>${enemy ? "" : `<div class="p">${esc(label)}</div>`}</div>`;
  };
  const bans = (list) => list.length ? list.map((id) => `<span class="x"><img src="${champImg(id)}" alt=""></span>`).join("") : "";
  return `<div class="team-h"><span>Takımın</span><span class="bans">${bans(cs.bansMy)}</span></div>
    <div class="team">${cs.myTeam.map((p) => slot(p, false)).join("")}</div>
    ${cs.theirTeam.length ? `<div class="team-h enemy"><span>Rakip</span><span class="bans">${bans(cs.bansTheir)}</span></div>
    <div class="team enemy">${cs.theirTeam.map((p) => slot(p, true)).join("")}</div>` : ""}`;
}

function loadoutHtml(cs) {
  const s1 = app.spells.get(cs.s1), s2 = app.spells.get(cs.s2);
  const pages = app.S.pages || [];
  let h = `<h2>Büyüler ve rünler</h2><div class="card loadout"><div class="spells">
    <button class="spell" data-act="spellSheet" data-slot="1">${s1 ? `<img src="${spellImg(s1.icon)}" alt="${esc(s1.name)}">` : ""}</button>
    <button class="spell" data-act="spellSheet" data-slot="2">${s2 ? `<img src="${spellImg(s2.icon)}" alt="${esc(s2.name)}">` : ""}</button></div>
    <div class="runes"><select class="select" id="rune-sel">${pages.map((p) => `<option value="${p.id}" ${p.current ? "selected" : ""}>${esc(p.name)}</option>`).join("")}</select>
    <button class="btn sm" data-act="recRunes" ${cs.myChamp || app.sel ? "" : "disabled"}>${I("sparkle", 16)} Önerilen rünler</button></div></div>`;
  if (cs.benchEnabled) {
    h += `<h2>Bekleyen şampiyonlar</h2><div class="bench">${cs.bench.length
      ? cs.bench.map((id) => `<button data-act="bench" data-id="${id}"><img src="${champImg(id)}" alt=""></button>`).join("")
      : '<span class="muted" style="font-size:13px">Boş</span>'}</div>`;
  }
  if (cs.allowReroll) {
    h += `<button class="btn" style="margin-top:10px" data-act="reroll" ${cs.rerolls > 0 ? "" : "disabled"}>${I("dice")} Zar at (${cs.rerolls})</button>`;
  }
  return h;
}

function renderGrid() {
  const cs = app.S && app.S.cs;
  if (!cs) return;
  const banMode = cs.turn && cs.turn.type === "ban";
  let ids = banMode ? cs.bannable : cs.pickable;
  if (!ids || !ids.length) ids = [...app.champ.keys()];
  const q = norm(app.search);
  const key = [banMode, q, app.role, ids.length, ids.slice(0, 5).join(","), [...app.favs].join(","), app.champ.size].join("|");
  if (key === app.gridKey) return;
  app.gridKey = key;
  let list = ids.map((id) => app.champ.get(id)).filter(Boolean);
  if (q) list = list.filter((c) => c.n.includes(q) || norm(c.alias).includes(q));
  if (app.role === "fav") list = list.filter((c) => app.favs.has(c.id));
  else if (app.role) list = list.filter((c) => c.roles.includes(app.role));
  list.sort((a, b) => (app.favs.has(b.id) - app.favs.has(a.id)) || a.name.localeCompare(b.name, "tr"));
  const grid = $("#cs-grid");
  grid.classList.toggle("ban-mode", !!banMode);
  grid.innerHTML = list.length ? list.map((c) => `
    <button class="ch ${app.favs.has(c.id) ? "fav" : ""}" data-act="selChamp" data-id="${c.id}">
      <span class="im"><img loading="lazy" src="${champImg(c.id)}" alt=""></span><span class="nm">${esc(c.name)}</span></button>`).join("")
    : `<p class="muted" style="grid-column:1/-1;text-align:center">${app.role === "fav" ? "Henüz favori yok. Bir şampiyon seçip ★'a dokun." : "Şampiyon bulunamadı"}</p>`;
  updateSel();
}

function updateSel() {
  document.querySelectorAll(".ch.sel").forEach((e) => e.classList.remove("sel"));
  if (app.sel) {
    const el = document.querySelector(`.ch[data-id="${app.sel}"]`);
    if (el) el.classList.add("sel");
  }
  const cs = app.S && app.S.cs;
  const img = $("#lb-img");
  if (!cs || !img) return;
  const turn = cs.turn;
  const ban = !!(turn && turn.type === "ban");
  const c = app.champ.get(app.sel);
  img.src = app.sel ? champImg(app.sel) : EMPTY;
  img.classList.toggle("empty", !app.sel);
  setHTML($("#lb-name"), c ? esc(c.name) : `<span class="muted">${ban ? "Ban seç" : "Şampiyon seç"}</span>`);
  const star = $("#lb-star");
  star.hidden = !app.sel;
  star.classList.toggle("on", app.favs.has(app.sel));
  $("#lb-skip").hidden = !(ban && !app.sel);
  const btn = $("#lb-btn");
  const busy = btn.classList.contains("busy") ? " busy" : "";
  if (ban) { btn.className = "btn ban" + busy; btn.textContent = "BANLA"; btn.disabled = !app.sel; }
  else if (turn) { btn.className = "btn primary" + busy; btn.textContent = "KİLİTLE"; btn.disabled = !app.sel; }
  else { btn.className = "btn" + busy; btn.textContent = "Sıranı bekle"; btn.disabled = true; }
  $("#lockbar").classList.toggle("is-ban", ban);
}

// ------------------------------------------------------------ alt sayfalar

function openSheet(html) {
  $("#sheet").innerHTML = html;
  $("#sheet-wrap").hidden = false;
}
function closeSheet() { $("#sheet-wrap").hidden = true; }

function settingsHtml() {
  return `<h3>Ayarlar</h3><div class="stack">
    ${toggleRow("toggleSound", app.sound, "Sesli uyarı", "Maç bulununca ve sıra sana gelince öter (sessiz modda duyulmaz)", "bell")}
    ${toggleRow("toggleWake", app.wake, "Ekran açık kalsın", "Sıra beklerken telefon kilitlenmesin", "phone")}
    ${app.S && app.S.lcu ? autoRow() : ""}
    <button class="btn" data-act="testSound">${I("bell")} Sesi dene</button>
    <button class="btn danger" data-act="unpair">Eşleşmeyi kaldır</button>
    <p class="muted center" style="font-size:12px">LoL Kumanda · Riot Games ile bağlantılı değildir.</p></div>`;
}

async function openFriends() {
  openSheet(`<h3>Arkadaş davet et</h3><p class="muted">Yükleniyor…</p>`);
  try {
    const list = await cmd("friends");
    if ($("#sheet-wrap").hidden) return;
    openSheet(`<h3>Arkadaş davet et</h3><div class="list">${list.length ? list.map((f) => `
      <div class="li"><img src="${profImg(f.icon)}" alt=""><div class="grow">${esc(f.name)}<small>${f.inGame ? "Oyunda" : f.status === "away" ? "Uzakta" : "Çevrimiçi"}</small></div>
      <button class="btn sm go" data-act="invite" data-id="${f.id}">Davet</button></div>`).join("")
      : '<p class="muted">Çevrimiçi arkadaş yok.</p>'}</div>`);
  } catch (e) {
    openSheet(`<h3>Arkadaş davet et</h3><p class="muted">${esc(e.message)}</p>`);
  }
}

function openSpellSheet(slot) {
  const cs = app.S.cs;
  const mode = cs.gameMode || "CLASSIC";
  const list = [...app.spells.values()].filter((s) => s.modes.includes(mode) && s.icon);
  const cur = slot === 1 ? cs.s1 : cs.s2;
  openSheet(`<h3>${slot}. büyü</h3><div class="spell-grid">${list.map((s) => `
    <button class="${s.id === cur ? "on" : ""}" data-act="setSpell" data-slot="${slot}" data-id="${s.id}">
    <img src="${spellImg(s.icon)}" alt="">${esc(s.name)}</button>`).join("")}</div>`);
}

// ------------------------------------------------------------ olaylar

const H = {
  settings: () => openSheet(settingsHtml()),
  closeSheet,
  pairSubmit: () => {
    const v = ($("#pair-in").value || "").trim();
    const m = v.match(/k=([A-Za-z0-9_-]{16,64})/) || v.match(/^([A-Za-z0-9_-]{16,64})$/);
    if (!m) return toast("Bu link geçersiz görünüyor");
    setKey(m[1]);
  },
  unpair: () => {
    if (!confirm("Bu telefonun eşleşmesi kaldırılsın mı?")) return;
    store.set("key", null);
    app.key = null; app.S = null;
    history.replaceState(null, "", location.pathname);
    const ws = app.ws; app.ws = null; try { ws && ws.close(); } catch {}
    closeSheet(); render();
  },
  toggleSound: () => { app.sound = !app.sound; store.set("sound", app.sound); openSheet(settingsHtml()); if (app.sound) beep(); },
  toggleWake: async () => {
    app.wake = !app.wake; store.set("wake", app.wake);
    if (app.wake) { await requestWake(); if (!("wakeLock" in navigator)) toast("Bu iPhone sürümü desteklemiyor"); }
    else if (app.wakeLock) { try { await app.wakeLock.release(); } catch {} app.wakeLock = null; }
    openSheet(settingsHtml());
  },
  testSound: () => { unlockAudio(); beep([[988, 0.14], [0, 0.04], [1319, 0.14], [0, 0.04], [1568, 0.25]]); },
  launch: (b) => act(b, "launch", {}, "LoL açılıyor, biraz bekle…"),
  autoAccept: () => {
    if (!app.S) return;
    const on = !app.S.autoAccept;
    app.S.autoAccept = on;
    render();
    if ($("#sheet-wrap").hidden === false) openSheet(settingsHtml());
    act(null, "autoAccept", { on }, on ? "Otomatik kabul açık" : "Otomatik kabul kapalı");
  },
  lobby: (b) => {
    const q = +b.dataset.q;
    app.lastQueue = q; store.set("lastQueue", q);
    act(b, "lobby", { queueId: q });
  },
  quick: async (b) => {
    const q = +b.dataset.q;
    b.classList.add("busy");
    try {
      await cmd("lobby", { queueId: q });
      await sleep(700);
      await cmd("search");
    } catch (e) {
      toast(e.message.includes("POSITION") || e.message.includes("position") ? "Önce pozisyonlarını seç" : e.message);
    } finally { b.classList.remove("busy"); }
  },
  pos: (b) => {
    const L = app.S.lobby;
    const p = b.dataset.p;
    let pos1 = L.pos1, pos2 = L.pos2;
    if (b.dataset.w === "1") {
      pos1 = p;
      if (p === "FILL" || pos2 === p) pos2 = "UNSELECTED";
    } else pos2 = p;
    L.pos1 = pos1; L.pos2 = pos2;
    render();
    act(null, "positions", { pos1, pos2 });
  },
  search: (b) => act(b, "search"),
  cancel: (b) => act(b, "cancel"),
  leave: (b) => act(b, "leave"),
  accept: (b) => { stopAlarm(); act(b, "accept"); },
  decline: (b) => { stopAlarm(); act(b, "decline"); },
  friends: () => openFriends(),
  invite: (b) => { b.disabled = true; b.textContent = "✓"; act(null, "invite", { id: +b.dataset.id }, "Davet gönderildi"); },
  inviteAccept: (b) => act(b, "inviteAccept", { id: b.dataset.id }),
  inviteDecline: (b) => act(b, "inviteDecline", { id: b.dataset.id }),
  playAgain: (b) => act(b, "playAgain"),
  role: (b) => { app.role = b.dataset.r; renderCS(false); },
  selChamp: (b) => {
    const id = +b.dataset.id;
    app.sel = id;
    updateSel();
    renderCS(false);
    const cs = app.S.cs;
    if (cs.turn || (cs.pickActionId && !cs.locked)) {
      cmd("hover", { champ: id }).catch((e) => { if (cs.turn) toast(e.message); });
    }
  },
  lock: (b) => {
    const cs = app.S.cs;
    const ban = cs.turn && cs.turn.type === "ban";
    if (!app.sel) return toast(ban ? "Önce banlanacak şampiyonu seç" : "Önce bir şampiyon seç");
    const name = (app.champ.get(app.sel) || {}).name || "";
    act(b, "lock", { champ: app.sel }, ban ? `${name} banlandı` : `${name} kilitlendi`);
  },
  skipBan: (b) => {
    if (!confirm("Ban atmadan geçilsin mi?")) return;
    act(b, "lock", { champ: 0, skip: true }, "Ban atılmadı");
  },
  fav: () => {
    if (!app.sel) return;
    toast(app.favs.has(app.sel) ? "Favorilerden çıkarıldı" : "Favorilere eklendi", true);
    app.favs.has(app.sel) ? app.favs.delete(app.sel) : app.favs.add(app.sel);
    store.set("favs", [...app.favs]);
    app.gridKey = "";
    renderCS(false);
  },
  spellSheet: (b) => openSpellSheet(+b.dataset.slot),
  setSpell: (b) => {
    const cs = app.S.cs;
    const id = +b.dataset.id, slot = +b.dataset.slot;
    let s1 = cs.s1, s2 = cs.s2;
    if (slot === 1) { if (id === s2) s2 = s1; s1 = id; } else { if (id === s1) s1 = s2; s2 = id; }
    cs.s1 = s1; cs.s2 = s2;
    closeSheet(); render();
    act(null, "spells", { s1, s2 });
  },
  recRunes: (b) => act(b, "recRunes", { champ: app.S.cs.myChamp || app.sel, pos: app.S.cs.myPos }, "Önerilen rünler uygulandı"),
  bench: (b) => act(b, "bench", { champ: +b.dataset.id }),
  reroll: (b) => act(b, "reroll"),
};

document.addEventListener("click", (e) => {
  const b = e.target.closest("[data-act]");
  if (!b || b.disabled) return;
  const fn = H[b.dataset.act];
  if (fn) fn(b, e);
});
document.addEventListener("change", (e) => {
  if (e.target.id === "rune-sel") act(null, "page", { id: +e.target.value }, "Rün sayfası değişti");
});

// ------------------------------------------------------------ sayaçlar

function tick() {
  const S = app.S;
  if (!S) return;
  const el = (Date.now() - app.recvAt) / 1000;
  document.querySelectorAll("[data-tick]").forEach((e) => {
    const k = e.dataset.tick;
    let v = "";
    if (k === "queue") v = fmt(((S.search && S.search.time) || 0) + el);
    else if (k === "ready") v = String(Math.max(0, Math.ceil(12 - (((S.search && S.search.rc && S.search.rc.timer) || 0) + el))));
    else if (k === "penalty") v = fmt(((S.search && S.search.penalty) || 0) - el);
    else if (k === "cs" || k === "csbar") {
      const l = Math.max(0, ((S.cs && S.cs.left) || 0) / 1000 - el);
      const tot = ((S.cs && S.cs.total) || 0) / 1000;
      if (k === "csbar") { e.style.transform = `scaleX(${tot > 0 ? Math.min(1, l / tot) : 0})`; e.classList.toggle("low", l < 10); return; }
      v = String(Math.ceil(l));
      e.classList.toggle("low", l < 10);
    } else if (k === "readyRing") {
      const left = Math.max(0, 12 - (((S.search && S.search.rc && S.search.rc.timer) || 0) + el));
      e.style.strokeDashoffset = String(641 * (1 - left / 12));
      return;
    }
    if (e.textContent !== v) e.textContent = v;
  });
}
setInterval(tick, 250);

// ------------------------------------------------------------ başlat

app.key = readKey();
render();
connect();
if (app.wake) requestWake();
