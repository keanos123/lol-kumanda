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
    app.champ = new Map(m.champs.map((c) => [c[0], { id: c[0], name: c[1], alias: c[2], roles: c[3] || [], n: norm(c[1]) }]));
    app.spells = new Map(m.spells.map((s) => [s[0], { id: s[0], name: s[1], icon: s[2], modes: s[3] || [] }]));
    app.queues = new Map(m.queues.map((q) => [q[0], { id: q[0], name: q[1], mode: q[2], cat: q[3], ranked: q[4] }]));
    app.gridKey = "";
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

  const cs = S.cs;
  const turnId = cs && cs.turn ? cs.turn.id : null;
  if (turnId && turnId !== app.prevTurn) {
    beep();
    app.sel = cs.turn.champ || (cs.turn.type === "pick" ? app.sel : 0);
  }
  app.prevTurn = turnId;
  if (cs && cs.myChamp) app.lastChamp = cs.myChamp;
  if (phase !== "ChampSelect" && app.prevPhase === "ChampSelect") { app.sel = 0; app.search = ""; }
  if (phase === "ChampSelect" && app.prevPhase !== "ChampSelect") { app.sel = 0; app.search = ""; app.role = ""; app.gridKey = ""; }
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
  main.classList.remove("has-lockbar");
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
    ? `<img src="${profImg(me.icon)}" alt=""><div><div class="n">${esc(me.name)}</div><div class="l">Seviye ${esc(me.level)}</div></div>`
    : `<div class="n">LoL Kumanda</div>`);
  const c = $("#conn");
  c.className = "dot" + (app.wsOpen && app.pcOnline && app.S && app.S.lcu ? " ok" : app.wsOpen && app.pcOnline ? " mid" : "");
}

function renderInvites() {
  const inv = (app.S && app.S.lcu && app.S.invites) || [];
  setHTML($("#invites"), inv.map((i) => `
    <div class="invite"><div class="grow"><b>${esc(i.from)} seni çağırıyor</b><span>${esc(qName(i.queueId))}</span></div>
    <button class="btn small teal" data-act="inviteAccept" data-id="${esc(i.id)}">Katıl</button>
    <button class="btn small" data-act="inviteDecline" data-id="${esc(i.id)}">✕</button></div>`).join(""));
}

function qName(id) { const q = app.queues.get(id); return q ? q.name : id ? `Mod ${id}` : ""; }

function toggleRow(act, on, title, sub) {
  return `<button class="toggle-row" data-act="${act}" style="width:100%;text-align:left">
    <div class="grow"><b>${title}</b><span>${sub}</span></div><div class="switch ${on ? "on" : ""}"></div></button>`;
}
const autoRow = () => toggleRow("autoAccept", app.S && app.S.autoAccept, "Otomatik kabul", "Maç bulununca bilgisayar kendisi kabul eder");

function stateBox(ico, title, text, extra = "") {
  return `<div class="state"><div class="ico">${ico}</div><div class="big-title">${title}</div><p>${text}</p>${extra}</div>`;
}

const SCREENS = {
  pair: () => `<div class="state pair"><div class="ico">📱</div><div class="big-title">Bilgisayarınla eşleştir</div>
    <ol class="steps"><li>Bilgisayarda <b>LoL Kumanda</b> programını aç.</li>
    <li>Ekrana gelen QR kodu iPhone kamerasıyla okut.</li>
    <li>Açılan sayfada <b>Paylaş → Ana Ekrana Ekle</b> de.</li></ol>
    <input id="pair-in" placeholder="ya da linki buraya yapıştır" autocapitalize="off" autocorrect="off" spellcheck="false">
    <button class="btn primary" data-act="pairSubmit">Bağlan</button></div>`,

  connecting: () => stateBox("📡", "Bağlanıyor…", "Sunucuya bağlanılıyor. İnternetin açık mı?"),

  offline: () => stateBox("💤", "Bilgisayar çevrimdışı",
    "Bilgisayarında <b>LoL Kumanda</b> programı açık değil. Açınca burası kendiliğinden güncellenir."),

  loading: () => stateBox("⏳", "Yükleniyor…", "Bilgisayardan bilgi bekleniyor."),

  closed: () => stateBox("🎮", "LoL kapalı",
    "Bilgisayar açık ama oyun istemcisi kapalı. Buradan açabilirsin (Riot Client'ta “Oturumu açık tut” seçili olmalı).",
    `<button class="btn primary huge" data-act="launch">LoL'ü Başlat</button>`),

  home: () => {
    const qs = [...app.queues.values()];
    const groups = [["Sihirdar Vadisi", []], ["Eğlence", []], ["Yapay zekâya karşı", []], ["TFT", []]];
    for (const q of qs) {
      const g = q.mode === "TFT" ? 3 : q.cat === "VersusAi" ? 2 : ["CLASSIC", "SWIFTPLAY"].includes(q.mode) ? 0 : 1;
      groups[g][1].push(q);
    }
    const rank = (q) => { const i = FEATURED.indexOf(q.id); return i < 0 ? 999 : i; };
    let h = "";
    const last = app.queues.get(app.lastQueue);
    if (last) {
      h += `<button class="btn primary huge" data-act="quick" data-q="${last.id}">⚡ ${esc(last.name)} · Sıraya gir</button>
            <p class="muted center" style="font-size:12px;margin:6px 0 0">Lobi kurar ve hemen sıraya girer</p>`;
    }
    h += `<h2>Ayarlar</h2>${autoRow()}`;
    for (const [title, list] of groups) {
      if (!list.length) continue;
      list.sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name, "tr"));
      h += `<h2>${title}</h2><div class="modes">` + list.map((q) => `
        <button class="mode ${q.ranked ? "ranked" : ""} ${q.id === app.lastQueue ? "last" : ""}" data-act="lobby" data-q="${q.id}">
          <span class="t">${esc(q.name)}</span><span class="s">${q.ranked ? "Dereceli" : q.cat === "VersusAi" ? "Bot" : "Normal"}</span></button>`).join("") + `</div>`;
    }
    if (!qs.length) h += stateBox("⏳", "Modlar yükleniyor…", "");
    return h;
  },

  lobby: () => {
    const L = app.S.lobby;
    let h = `<h2>Lobi</h2><div class="big-title" style="font-size:22px">${esc(qName(L.queueId))}</div>`;
    h += `<div class="members" style="margin-top:12px">` + L.members.map((m) => `
      <div class="member ${m.me ? "me" : ""}"><img src="${profImg(m.icon)}" alt="">
      <div class="n">${esc(m.name)} ${m.leader ? '<span class="crown">♛</span>' : ""}</div>
      ${L.showPositions ? `<span class="pos-tag">${esc(POS_NAME[m.pos1] || "—")}${m.pos2 && m.pos2 !== "UNSELECTED" ? " / " + esc(POS_NAME[m.pos2] || "") : ""}</span>` : ""}</div>`).join("") + `</div>`;
    if (L.showPositions) {
      const row = (which, cur, other) => `<div class="roles">` + POS.map(([k, n]) => {
        const dis = which === 2 && (L.pos1 === "FILL" || k === L.pos1);
        return `<button class="role ${cur === k ? "sel" : ""}" data-act="pos" data-w="${which}" data-p="${k}" ${dis ? "disabled" : ""}>
          <img src="${posImg(k)}" alt="" onerror="this.style.visibility='hidden'">${n}</button>`;
      }).join("") + `</div>`;
      h += `<h2>1. tercih</h2>${row(1, L.pos1)}`;
      if (L.pos1 !== "FILL") h += `<h2>2. tercih</h2>${row(2, L.pos2)}`;
    }
    if (L.restrictions && L.restrictions.length) {
      h += `<p class="muted" style="font-size:13px">Sıraya girilemiyor: ${esc(L.restrictions.join(", "))}</p>`;
    }
    h += `<div class="stack" style="margin-top:20px">`;
    if (L.isLeader) {
      h += `<button class="btn primary huge" data-act="search" ${L.canStart ? "" : "disabled"}>SIRAYA GİR</button>`;
      if (!L.canStart && L.showPositions) h += `<p class="muted center" style="font-size:13px;margin:6px 0 0">Önce pozisyonlarını seç</p>`;
    } else {
      h += `<div class="card center muted">Sırayı lobi lideri başlatacak</div>`;
    }
    h += `<div class="row"><button class="btn" data-act="friends">＋ Davet et</button><button class="btn" data-act="leave">Mod değiştir</button></div>`;
    h += autoRow() + `</div>`;
    return h;
  },

  queue: () => {
    const s = app.S.search || {};
    const L = app.S.lobby;
    let h = `<div class="center muted" style="margin-top:8px">${esc(L ? qName(L.queueId) : "")}</div>
      <div class="queue-ring"><div class="center"><div class="tm" data-tick="queue">0:00</div><div class="lb">Sırada</div></div></div>
      <div class="center muted">Tahmini süre: ${fmt(s.est)}</div>`;
    if (s.penalty > 0) h += `<div class="card center" style="margin-top:14px;color:var(--red)">Sıra cezası: <b data-tick="penalty"></b></div>`;
    h += `<div class="stack" style="margin-top:24px">${autoRow()}<button class="btn danger" data-act="cancel">Sıradan çık</button></div>`;
    return h;
  },

  ready: () => {
    const rc = (app.S.search && app.S.search.rc) || {};
    if (rc.response === "Accepted") return stateBox("✅", "Kabul ettin", "Diğer oyuncular bekleniyor…");
    if (rc.response === "Declined") return stateBox("❌", "Reddettin", "Sıraya geri dönülüyor…");
    return `<div class="ready"><div class="found">MAÇ BULUNDU</div><div class="cd" data-tick="ready"></div>
      <button class="btn primary huge accept-btn" data-act="accept">KABUL ET</button>
      <button class="btn danger" style="margin-top:14px" data-act="decline">Reddet</button></div>`;
  },

  ingame: () => {
    const c = app.lastChamp;
    return (c ? `<div class="cs-head" style="min-height:200px"><div class="splash" style="background-image:url('${splashImg(c)}');opacity:.6"></div></div>` : "") +
      stateBox("⚔️", app.S.phase === "Reconnect" ? "Oyuna yeniden bağlan" : "Oyun başladı", "Bilgisayarının başına geç. İyi oyunlar!");
  },

  post: () => stateBox("🏁", "Maç bitti", "Aynı modda tekrar oynamak için:",
    `<button class="btn primary huge" data-act="playAgain">Tekrar oyna</button>`),

  other: () => stateBox("🎮", esc(app.S.phase), "İstemci şu an bu ekranda. Bilgisayardan devam etmen gerekebilir."),
};

// ------------------------------------------------------------ şampiyon seçimi

function lockbar() {
  let el = $("#lockbar");
  if (!el) {
    el = document.createElement("div");
    el.id = "lockbar"; el.className = "lockbar"; el.hidden = true;
    el.innerHTML = `<div class="inner"><img class="sel-img" id="lb-img" src="${EMPTY}" alt="">
      <button class="star" id="lb-star" data-act="fav" aria-label="Favori">★</button>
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
        <div class="cs-phase" id="cs-phase"></div><div class="cs-timer" id="cs-timer" data-tick="cs"></div><div id="cs-turn"></div></div>
      <div id="cs-teams"></div>
      <div id="cs-load"></div>
      <div id="cs-picker">
        <div class="picker-bar"><input class="search" id="cs-search" type="search" placeholder="Şampiyon ara…" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false">
        <div class="chips" id="cs-chips"></div></div>
        <div class="grid" id="cs-grid"></div>
      </div>`;
    app.lastHtml = "";
    app.gridKey = "";
    $("#cs-search").addEventListener("input", (e) => { app.search = e.target.value; renderGrid(); });
  }
  const cs = app.S.cs;
  const turn = cs.turn;
  setHTML($("#cs-phase"), esc(PHASE_TR[cs.timer] || cs.timer || ""));
  const sp = $("#cs-splash");
  const champForSplash = cs.myChamp || app.sel;
  const bg = champForSplash ? `url('${splashImg(champForSplash)}')` : "";
  if (sp.style.backgroundImage !== bg) sp.style.backgroundImage = bg;

  let turnHtml;
  if (turn && turn.type === "ban") turnHtml = `<span class="turn ban">BANLAMA SIRASI SENDE</span>`;
  else if (turn) turnHtml = `<span class="turn pick">SEÇME SIRASI SENDE</span>`;
  else if (cs.locked && cs.myChamp) turnHtml = `<span class="turn done">✓ ${esc((app.champ.get(cs.myChamp) || {}).name || "")} kilitlendi</span>`;
  else turnHtml = `<span class="turn wait">Sıranı bekliyorsun</span>`;
  setHTML($("#cs-turn"), turnHtml);

  setHTML($("#cs-teams"), teamsHtml(cs));
  setHTML($("#cs-load"), loadoutHtml(cs));

  const canPick = !!turn || (!!cs.pickActionId && !cs.locked);
  $("#cs-picker").hidden = !canPick;
  const lb = lockbar();
  lb.hidden = !canPick;
  main.classList.toggle("has-lockbar", canPick);
  if (canPick) {
    setHTML($("#cs-chips"), ROLES.map(([k, n]) => `<button class="chip ${app.role === k ? "on" : ""}" data-act="role" data-r="${k}">${n}</button>`).join(""));
    renderGrid();
    const btn = $("#lb-btn");
    if (turn && turn.type === "ban") { btn.className = "btn ban"; btn.textContent = app.sel ? "BANLA" : "Ban yok"; btn.disabled = false; }
    else if (turn) { btn.className = "btn primary"; btn.textContent = "KİLİTLE"; btn.disabled = !app.sel; }
    else { btn.className = "btn"; btn.textContent = "Sıran gelince kilitle"; btn.disabled = true; }
  }
  updateSel();
}

function teamsHtml(cs) {
  const slot = (p, enemy) => {
    const c = p.champ || p.intent;
    const cls = ["slot", p.me ? "me" : "", p.locked ? "locked" : c ? (p.intent ? "intent" : "hover") : "", p.me && cs.turn ? "acting" : ""].join(" ");
    const label = enemy ? "" : (POS_NAME[String(p.pos || "").toUpperCase()] || p.name || "");
    return `<div class="${cls}"><div class="av"><img src="${c ? champImg(c) : EMPTY}" alt=""></div>${enemy ? "" : `<div class="p">${esc(label)}</div>`}</div>`;
  };
  const bans = (list) => list.map((id) => `<span class="x"><img src="${champImg(id)}" alt=""></span>`).join("");
  return `<div class="vs-label"><span>Takımın</span><span class="bans">${bans(cs.bansMy)}</span></div>
    <div class="team">${cs.myTeam.map((p) => slot(p, false)).join("")}</div>
    ${cs.theirTeam.length ? `<div class="vs-label"><span>Rakip</span><span class="bans">${bans(cs.bansTheir)}</span></div>
    <div class="team enemy">${cs.theirTeam.map((p) => slot(p, true)).join("")}</div>` : ""}`;
}

function loadoutHtml(cs) {
  const s1 = app.spells.get(cs.s1), s2 = app.spells.get(cs.s2);
  const pages = app.S.pages || [];
  let h = `<h2>Büyüler ve rünler</h2><div class="loadout"><div class="spells">
    <button class="spell" data-act="spellSheet" data-slot="1"><img src="${s1 ? spellImg(s1.icon) : EMPTY}" alt="${esc(s1 && s1.name)}"></button>
    <button class="spell" data-act="spellSheet" data-slot="2"><img src="${s2 ? spellImg(s2.icon) : EMPTY}" alt="${esc(s2 && s2.name)}"></button></div>
    <div class="runes"><select class="select" id="rune-sel">${pages.map((p) => `<option value="${p.id}" ${p.current ? "selected" : ""}>${esc(p.name)}</option>`).join("")}</select>
    <button class="btn small" data-act="recRunes" ${cs.myChamp || app.sel ? "" : "disabled"}>✨ Önerilen rünleri uygula</button></div></div>`;
  if (cs.benchEnabled) {
    h += `<h2>Bekleyen şampiyonlar (dokun, al)</h2><div class="bench">${cs.bench.length
      ? cs.bench.map((id) => `<button data-act="bench" data-id="${id}"><img src="${champImg(id)}" alt=""></button>`).join("")
      : '<span class="muted" style="font-size:13px">Boş</span>'}</div>`;
  }
  if (cs.allowReroll) {
    h += `<button class="btn" style="margin-top:10px" data-act="reroll" ${cs.rerolls > 0 ? "" : "disabled"}>🎲 Zar at (${cs.rerolls})</button>`;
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
  $("#cs-grid").innerHTML = list.length ? list.map((c) => `
    <button class="ch ${app.favs.has(c.id) ? "fav" : ""}" data-act="selChamp" data-id="${c.id}">
      <div class="im"><img loading="lazy" src="${champImg(c.id)}" alt=""></div><div class="nm">${esc(c.name)}</div></button>`).join("")
    : `<p class="muted" style="grid-column:1/-1;text-align:center">Şampiyon bulunamadı</p>`;
  updateSel();
}

function updateSel() {
  document.querySelectorAll(".ch.sel").forEach((e) => e.classList.remove("sel"));
  if (app.sel) {
    const el = document.querySelector(`.ch[data-id="${app.sel}"]`);
    if (el) el.classList.add("sel");
  }
  const img = $("#lb-img");
  if (img) img.src = app.sel ? champImg(app.sel) : EMPTY;
  const star = $("#lb-star");
  if (star) star.classList.toggle("on", app.favs.has(app.sel));
  const btn = $("#lb-btn");
  const cs = app.S && app.S.cs;
  if (btn && cs && cs.turn) {
    if (cs.turn.type === "ban") btn.textContent = app.sel ? "BANLA" : "Ban yok";
    else btn.disabled = !app.sel;
  }
}

// ------------------------------------------------------------ alt sayfalar

function openSheet(html) {
  $("#sheet").innerHTML = html;
  $("#sheet-wrap").hidden = false;
}
function closeSheet() { $("#sheet-wrap").hidden = true; }

function settingsHtml() {
  return `<h3>Ayarlar</h3><div class="stack">
    ${toggleRow("toggleSound", app.sound, "Sesli uyarı", "Maç bulununca ve sıra sana gelince öter (sessiz modda duyulmaz)")}
    ${toggleRow("toggleWake", app.wake, "Ekran açık kalsın", "Sıra beklerken telefon kilitlenmesin")}
    ${app.S && app.S.lcu ? autoRow() : ""}
    <button class="btn" data-act="testSound">🔔 Sesi dene</button>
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
      <button class="btn small teal" data-act="invite" data-id="${f.id}">Davet</button></div>`).join("")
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
    if (!cs.turn) return;
    if (cs.turn.type === "pick" && !app.sel) return toast("Önce bir şampiyon seç");
    act(b, "lock", { champ: app.sel });
  },
  fav: () => {
    if (!app.sel) return;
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
    else if (k === "cs") {
      const l = Math.max(0, ((S.cs && S.cs.left) || 0) / 1000 - el);
      v = String(Math.ceil(l));
      e.classList.toggle("low", l < 10);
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
