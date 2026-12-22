// Bingo Night - a small bingo server for games over Zoom.
// No packages to install: needs only Node.js (version 18 or newer).
// Start it with:  node server.js
// If "cloudflared" is installed, it also opens a free public link automatically.
"use strict";
const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { spawn } = require("child_process");

const PORT = Number(process.env.PORT) || 3000;
const MAX_PLAYERS = Number(process.env.MAX_PLAYERS) || 100;
const DATA_FILE = process.env.DATA_FILE || path.join(__dirname, "game-data.json");
const APP_FILE = path.join(__dirname, "app.html");
const DISPLAY_FILE = path.join(__dirname, "display.html");

const APP_HTML = fs.readFileSync(APP_FILE);
const DISPLAY_HTML = fs.readFileSync(DISPLAY_FILE);

// ---------- winning patterns ----------
// Squares are numbered 0-24, row by row (0-4 is the top row, 12 is the free space).
// Each pattern is a list of shapes; completing ANY one shape wins.
const col = (c) => [0, 1, 2, 3, 4].map((r) => r * 5 + c);
const row = (r) => [0, 1, 2, 3, 4].map((c) => r * 5 + c);
const uniq = (...parts) => [...new Set(parts.flat())];
const ROWS = [0, 1, 2, 3, 4].map(row);
const COLS = [0, 1, 2, 3, 4].map(col);
const DIAG = [[0, 6, 12, 18, 24], [4, 8, 12, 16, 20]];
const SHAPES = {
  line: [...ROWS, ...COLS, ...DIAG],
  rowcol: [...ROWS, ...COLS],
  full: [[...Array(25).keys()]],
  H: [uniq(col(0), col(4), row(2))],
  T: [uniq(row(0), col(2))],
  C: [uniq(col(0), row(0), row(4))],
  L: [uniq(col(0), row(4))],
  X: [uniq(...DIAG)],
  corners: [[0, 4, 20, 24]],
  frame: [uniq(row(0), row(4), col(0), col(4))],
};

// ---------- game state & persistence ----------
function freshGame(hostKey) {
  return {
    hostKey: hostKey || crypto.randomBytes(16).toString("hex"),
    joinCode: process.env.JOIN_CODE || String(crypto.randomInt(1000, 10000)),
    round: 1,
    called: [],
    calledAt: [],
    canUndo: false,
    patternLocked: false,
    pattern: "rowcol",
    claims: [],
    players: {},
    winners: [],
    auditLog: [],
    seq: 0,
  };
}

function loadSavedGame() {
  try {
    const raw = JSON.parse(fs.readFileSync(DATA_FILE, "utf8"));
    if (!raw || typeof raw !== "object") return null;
    const g = freshGame(typeof raw.hostKey === "string" && raw.hostKey ? raw.hostKey : undefined);
    if (typeof raw.joinCode === "string" && /^\d{4,8}$/.test(raw.joinCode)) g.joinCode = raw.joinCode;
    if (Number.isInteger(raw.round) && raw.round >= 1) g.round = raw.round;
    if (Array.isArray(raw.called)) {
      g.called = raw.called.filter((n) => Number.isInteger(n) && n >= 1 && n <= 75);
    }
    if (Array.isArray(raw.calledAt) && raw.calledAt.length === g.called.length) {
      g.calledAt = raw.calledAt.map((t) => (Number.isFinite(t) ? t : Date.now()));
    } else {
      g.calledAt = g.called.map(() => Date.now());
    }
    g.patternLocked = Boolean(raw.patternLocked);
    if (typeof raw.pattern === "string" && Object.hasOwn(SHAPES, raw.pattern)) g.pattern = raw.pattern;
    if (Array.isArray(raw.claims)) g.claims = raw.claims;
    if (raw.players && typeof raw.players === "object" && !Array.isArray(raw.players)) {
      for (const [id, p] of Object.entries(raw.players)) {
        if (p && typeof p.token === "string" && Array.isArray(p.card) && p.card.length === 25) {
          if (!Number.isInteger(p.activeFromRound)) p.activeFromRound = 1;
          g.players[id] = p;
        }
      }
    }
    if (Array.isArray(raw.winners)) g.winners = raw.winners;
    if (Array.isArray(raw.auditLog)) g.auditLog = raw.auditLog;
    if (Number.isInteger(raw.seq) && raw.seq >= 0) g.seq = raw.seq;
    return g;
  } catch {
    return null;
  }
}

let G = loadSavedGame() || freshGame();
if (process.env.HOST_KEY) G.hostKey = process.env.HOST_KEY;

const byToken = new Map();
function rebuildTokenIndex() {
  byToken.clear();
  for (const p of Object.values(G.players)) byToken.set(p.token, p);
}
rebuildTokenIndex();

let V = Date.now();
let OV = 1;
let publicUrl = null;

function writeDataSync() {
  const tmpFile = DATA_FILE + ".tmp";
  const payload = JSON.stringify({
    hostKey: G.hostKey,
    joinCode: G.joinCode,
    round: G.round,
    called: G.called,
    calledAt: G.calledAt,
    patternLocked: G.patternLocked,
    pattern: G.pattern,
    claims: G.claims,
    players: G.players,
    winners: G.winners,
    auditLog: G.auditLog,
    seq: G.seq,
  });
  fs.writeFileSync(tmpFile, payload);
  fs.renameSync(tmpFile, DATA_FILE);
}

let saveTimer = null;
function save(immediate = false) {
  clearTimeout(saveTimer);
  if (immediate) {
    try { writeDataSync(); } catch (e) { console.error("Could not save the game:", e.message); }
    return;
  }
  saveTimer = setTimeout(() => {
    try { writeDataSync(); } catch (e) { console.error("Could not save the game:", e.message); }
  }, 150);
}

// ---------- cards ----------
function newCard() {
  const card = new Array(25);
  for (let c = 0; c < 5; c++) {
    const pool = [];
    for (let n = c * 15 + 1; n <= c * 15 + 15; n++) pool.push(n);
    for (let i = pool.length - 1; i > 0; i--) {
      const j = crypto.randomInt(i + 1);
      [pool[i], pool[j]] = [pool[j], pool[i]];
    }
    for (let r = 0; r < 5; r++) card[r * 5 + c] = pool[r];
  }
  card[12] = 0; // free space
  return card;
}
const cardKey = (c) => c.join(",");
function dealUnique(taken) {
  let c;
  do { c = newCard(); } while (taken.has(cardKey(c)));
  taken.add(cardKey(c));
  return c;
}
function cardsInUse(exceptId) {
  return new Set(Object.values(G.players).filter((p) => p.id !== exceptId).map((p) => cardKey(p.card)));
}

// A square counts only if the player marked it AND its number was really called.
// Strict marking: any marked square that was never called invalidates the claim.
function judge(card, marks, calledSet, pattern) {
  const marked = new Set(marks);
  const wrong = [...marked]
    .filter((i) => i !== 12 && !calledSet.has(card[i]))
    .map((i) => card[i])
    .sort((a, b) => a - b);
  const ok = (i) => i === 12 || (marked.has(i) && calledSet.has(card[i]));
  const shape = (SHAPES[pattern] || SHAPES.line).find((s) => s.every(ok)) || null;
  const calledIdx = card.map((n, i) => (n !== 0 && calledSet.has(n) ? i : -1)).filter((i) => i >= 0);
  return { valid: !!shape && wrong.length === 0, line: shape || [], wrong, calledIdx };
}

// ---------- who is online ----------
const ONLINE_TTL_MS = 35000;
const seen = new Map(); // visitor id -> last time seen
let onlineSig = "";
function onlinePlayerIds() {
  const ids = new Set();
  for (const k of seen.keys()) {
    if (k.startsWith("p:")) {
      const p = byToken.get(k.slice(2));
      if (p) ids.add(p.id);
    }
  }
  return ids;
}
const onlineCheckInterval = setInterval(() => {
  const now = Date.now();
  for (const [k, t] of seen) if (now - t > ONLINE_TTL_MS) seen.delete(k);
  const sig = seen.size + "|" + [...onlinePlayerIds()].sort().join(",");
  if (sig !== onlineSig) {
    onlineSig = sig;
    OV++;
    notifyWaiters(true);
  }
}, 2500);
onlineCheckInterval.unref();

// ---------- long-poll waiters & security helpers ----------
const waiters = new Set();
const MAX_WAITERS = 500;
const MAX_SEEN = 1000;
const SEC_HEADERS = {
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Content-Security-Policy": "default-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; frame-ancestors 'none'",
};
function sendJson(res, code, obj) {
  if (res.writableEnded) return;
  res.writeHead(code, { "Content-Type": "application/json", "Cache-Control": "no-store", ...SEC_HEADERS });
  res.end(obj === undefined ? "" : JSON.stringify(obj));
}

function getClientIp(req) {
  const cf = req.headers["cf-connecting-ip"];
  if (typeof cf === "string" && cf.trim()) return cf.trim();
  return req.socket?.remoteAddress || "unknown";
}

function isValidHostKey(candidate) {
  if (typeof candidate !== "string" || !candidate) return false;
  const a = Buffer.from(candidate);
  const b = Buffer.from(G.hostKey);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

const hostKeyFails = new Map();
function checkHostLockout(ip) {
  const rec = hostKeyFails.get(ip);
  if (!rec) return false;
  if (Date.now() < rec.until) return true;
  if (Date.now() - rec.first > 60000) hostKeyFails.delete(ip);
  return false;
}
function noteHostFail(ip) {
  const now = Date.now();
  const rec = hostKeyFails.get(ip);
  if (!rec || now - rec.first > 60000) {
    hostKeyFails.set(ip, { count: 1, first: now, until: 0 });
  } else {
    rec.count += 1;
    if (rec.count >= 10) rec.until = now + 60000;
  }
}

const joinFails = new Map();
const joinSuccess = new Map();
function checkJoinRate(ip, isFail = false) {
  const now = Date.now();
  if (isFail) {
    const rec = joinFails.get(ip);
    if (!rec || now - rec.first > 60000) joinFails.set(ip, { count: 1, first: now, until: 0 });
    else {
      rec.count += 1;
      if (rec.count >= 10) rec.until = now + 60000;
    }
    return;
  }
  const failRec = joinFails.get(ip);
  if (failRec && now < failRec.until) return "Too many wrong join codes. Try again in a minute.";
  const okRec = joinSuccess.get(ip);
  if (okRec && now - okRec.first <= 60000 && okRec.count >= 60) return "Too many joins from this network. Try again in a minute.";
  return null;
}
function noteJoinSuccess(ip) {
  const now = Date.now();
  const rec = joinSuccess.get(ip);
  if (!rec || now - rec.first > 60000) joinSuccess.set(ip, { count: 1, first: now });
  else rec.count += 1;
}

function versionFor(isHost) {
  return isHost ? `${V}:${OV}` : V;
}

function buildStatePayload(isHost, token) {
  if (isHost) return { v: versionFor(true), host: true, state: publicState(), publicUrl };
  const player = token ? byToken.get(token) : null;
  let myClaim = null;
  if (player) {
    const idx = G.claims.map((c) => c.playerId).lastIndexOf(player.id);
    if (idx >= 0) {
      const c = G.claims[idx];
      myClaim = { id: c.id, rank: c.validRank || null, valid: c.valid, rejected: c.rejected };
    }
  }
  return {
    v: versionFor(false),
    host: false,
    round: G.round,
    pattern: G.pattern,
    calls: G.called.length,
    myClaim,
    me: player
      ? {
          id: player.id,
          name: player.name,
          card: player.card,
          active: (player.activeFromRound || 1) <= G.round,
          activeFromRound: player.activeFromRound || 1,
        }
      : null,
  };
}

function notifyWaiters(hostOnly = false) {
  if (!waiters.size) return;
  for (const w of [...waiters]) {
    if (hostOnly && !w.isHost) continue;
    waiters.delete(w);
    clearTimeout(w.timer);
    if (w.visitor) seen.set(w.visitor, Date.now());
    sendJson(w.res, 200, buildStatePayload(w.isHost, w.token));
  }
}

function changed(immediateSave = false, hostOnly = false) {
  if (hostOnly) OV++;
  else V++;
  save(immediateSave);
  notifyWaiters(hostOnly);
}

// ---------- state sent to host ----------
let cache = { v: "", state: null };
function publicState() {
  const hostVer = versionFor(true);
  if (cache.v === hostVer) return cache.state;
  const firstValid = G.claims.find((c) => c.valid && !c.rejected) || G.claims.find((c) => c.valid) || G.claims[0];
  const online = onlinePlayerIds();
  cache = {
    v: hostVer,
    state: {
      round: G.round,
      joinCode: G.joinCode,
      called: G.called,
      canUndo: G.canUndo && G.called.length > 0 && Date.now() - (G.calledAt[G.calledAt.length - 1] || 0) <= 10000,
      patternLocked: G.patternLocked,
      pattern: G.pattern,
      online: seen.size,
      players: Object.values(G.players).map((p) => ({
        id: p.id,
        name: p.name,
        online: online.has(p.id),
        waiting: (p.activeFromRound || 1) > G.round,
      })),
      claims: G.claims.map((c) => ({ ...c, gapMs: firstValid ? Math.max(0, c.at - firstValid.at) : 0 })),
      winners: G.winners,
      auditLog: G.auditLog.slice(-30),
      pendingValid: G.claims.some((c) => c.valid && !c.rejected),
    },
  };
  return cache.state;
}

// ---------- actions ----------
const cleanName = (s) =>
  String(s || "")
    .replace(/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 30);

function join(body, req) {
  const ip = getClientIp(req);
  const rateErr = checkJoinRate(ip, false);
  if (rateErr) return [429, { error: rateErr }];

  const name = cleanName(body.name);
  if (!name) return [400, { error: "Please type your name." }];

  const existing = body.token && byToken.get(body.token);
  const lower = name.toLowerCase();
  const clash = Object.values(G.players).find((other) => other.id !== existing?.id && other.name.toLowerCase() === lower);
  if (clash) return [409, { error: "That name is already taken. Please add your last initial." }];

  let p = existing;
  if (p) {
    if (p.name !== name && (G.patternLocked || G.called.length > 0)) {
      return [409, { error: "Names are locked once the round has started." }];
    }
    p.name = name;
  } else {
    const code = String(body.code || "").trim();
    if (code !== G.joinCode) {
      checkJoinRate(ip, true);
      return [403, { error: "Wrong join code. Ask the host for the 4-digit code." }];
    }
    if (Object.keys(G.players).length >= MAX_PLAYERS) return [403, { error: "The game is full." }];
    const id = crypto.randomBytes(6).toString("hex");
    const activeFromRound = G.called.length > 0 ? G.round + 1 : G.round;
    p = {
      id,
      name,
      token: crypto.randomBytes(16).toString("hex"),
      card: dealUnique(cardsInUse()),
      joinedAt: Date.now(),
      activeFromRound,
      blockedUntilCall: 0,
    };
    G.players[id] = p;
    byToken.set(p.token, p);
    noteJoinSuccess(ip);
  }
  changed(false, true);
  return [200, { token: p.token, id: p.id }];
}

function completedAtCallIndex(card, line) {
  if (!line || !line.length) return null;
  const needed = new Set(line.filter((i) => i !== 12).map((i) => card[i]));
  if (!needed.size) return G.called.length;
  for (let i = 0; i < G.called.length; i++) {
    needed.delete(G.called[i]);
    if (!needed.size) return i + 1;
  }
  return G.called.length;
}

const lastClaim = new Map();
function bingo(body) {
  const p = body.token && byToken.get(body.token);
  if (!p) return [401, { error: "Please join the game again." }];
  if ((p.activeFromRound || 1) > G.round) {
    return [403, { error: "You joined after this round started. Your card will be active in the next round." }];
  }
  if (body.round !== G.round) return [409, { error: "A new round started. Check your new card." }];
  if (!G.called.length) return [400, { error: "No numbers have been called yet." }];
  if (p.blockedUntilCall && G.called.length < p.blockedUntilCall) {
    return [403, { error: "Your previous claim was rejected. Wait for the next number before claiming again." }];
  }
  const now = Date.now();
  const pending = G.claims.find((c) => c.playerId === p.id && c.valid && !c.rejected);
  if (pending) return [200, { rank: pending.validRank, valid: true }];
  if (now - (lastClaim.get(p.id) || 0) < 3000) return [429, { error: "Please wait a moment before sending another claim." }];
  if (G.claims.length >= 300) return [400, { error: "Claim limit reached for this round." }];

  const marks = Array.isArray(body.marks) ? [...new Set(body.marks.filter((i) => Number.isInteger(i) && i >= 0 && i < 25))] : [];
  const r = judge(p.card, marks, new Set(G.called), G.pattern);
  lastClaim.set(p.id, now);
  const validRank = r.valid ? G.claims.filter((c) => c.valid).length + 1 : null;
  const completedCall = r.valid ? completedAtCallIndex(p.card, r.line) : null;
  const callsLate = completedCall ? Math.max(0, G.called.length - completedCall) : 0;
  const completedAt = completedCall && G.calledAt[completedCall - 1] ? G.calledAt[completedCall - 1] : null;
  const reactionMs = completedAt ? Math.max(0, now - completedAt) : null;

  const claim = {
    id: crypto.randomBytes(5).toString("hex"),
    seq: ++G.seq,
    playerId: p.id,
    name: p.name,
    at: now,
    callsAtReceipt: G.called.length,
    lastCalled: G.called[G.called.length - 1],
    completedCall,
    callsLate,
    reactionMs,
    fastFlag: reactionMs !== null && reactionMs < 1000,
    valid: r.valid,
    validRank,
    line: r.line,
    wrong: r.wrong,
    calledIdx: r.calledIdx,
    marks,
    card: p.card.slice(),
    pattern: G.pattern,
    rejected: false,
  };
  G.claims.push(claim);
  changed(r.valid);
  return [200, { rank: claim.validRank, valid: claim.valid, wrong: r.wrong }];
}

function newRound() {
  G.round += 1;
  G.patternLocked = false;
  G.called = [];
  G.calledAt = [];
  G.canUndo = false;
  G.claims = [];
  lastClaim.clear();
  const taken = cardsInUse();
  for (const p of Object.values(G.players)) {
    p.card = dealUnique(taken);
    p.blockedUntilCall = 0;
    if ((p.activeFromRound || 1) > G.round) p.activeFromRound = G.round;
  }
}

function host(action, body, req) {
  const ip = getClientIp(req);
  if (checkHostLockout(ip)) return [429, { error: "Too many wrong host keys. Try again in a minute." }];
  const key = req.headers["x-host-key"] || body.key;
  if (!isValidHostKey(key)) {
    noteHostFail(ip);
    return [403, { error: "Wrong host key." }];
  }
  hostKeyFails.delete(ip);
  if (action !== "reset-session" && action !== "new-join-code" && body.round !== G.round) {
    return [409, { error: "The round has already changed." }];
  }
  if ((action === "call" || action === "undo") && G.claims.some((c) => c.valid && !c.rejected)) {
    return [409, { error: "A valid BINGO is waiting. Confirm or reject it first." }];
  }
  switch (action) {
    case "call": {
      const calledSet = new Set(G.called);
      const rest = [];
      for (let i = 1; i <= 75; i++) if (!calledSet.has(i)) rest.push(i);
      if (!rest.length) return [400, { error: "All 75 numbers have been called." }];
      G.called.push(rest[crypto.randomInt(rest.length)]);
      G.calledAt.push(Date.now());
      G.canUndo = true;
      G.patternLocked = true;
      break;
    }
    case "undo": {
      if (!G.called.length) return [400, { error: "No numbers to undo." }];
      if (!G.canUndo) return [409, { error: "Only one undo is allowed per call." }];
      const lastAt = G.calledAt[G.calledAt.length - 1] || 0;
      if (Date.now() - lastAt > 10000) return [409, { error: "Undo is only allowed within 10 seconds of calling a number." }];
      const undone = G.called.pop();
      G.calledAt.pop();
      G.canUndo = false;
      G.auditLog.push({ round: G.round, action: "undo", detail: "Undid " + "BINGO"[Math.floor((undone - 1) / 15)] + undone, at: Date.now() });
      break;
    }
    case "pattern":
      if (G.patternLocked) return [409, { error: "Choose the next pattern when a new round starts." }];
      if (!Object.hasOwn(SHAPES, body.pattern)) return [400, { error: "Unknown pattern." }];
      G.pattern = body.pattern;
      break;
    case "confirm": {
      const c = G.claims.find((x) => x.id === body.claimId);
      if (!c) return [404, { error: "That claim is gone. The round may have changed." }];
      if (c !== G.claims.find((x) => x.valid && !x.rejected)) return [409, { error: "Review the first valid claim first." }];
      const runnersUp = G.claims
        .filter((x) => x.id !== c.id && x.valid && !x.rejected)
        .map((x) => ({ name: x.name, gapMs: Math.max(0, x.at - c.at) }));
      G.winners.push({
        round: G.round,
        name: c.name,
        pattern: c.pattern,
        calls: c.callsAtReceipt,
        winningBall: c.lastCalled,
        at: c.at,
        runnersUp,
      });
      newRound();
      break;
    }
    case "reject": {
      const c = G.claims.find((x) => x.id === body.claimId);
      if (!c) return [404, { error: "That claim is gone." }];
      c.rejected = true;
      const pl = G.players[c.playerId];
      if (pl) pl.blockedUntilCall = G.called.length + 1;
      G.auditLog.push({ round: G.round, action: "reject", detail: `Rejected ${c.name} (#${c.validRank || "-"})`, at: Date.now() });
      break;
    }
    case "restart":
      if (G.called.length || G.claims.some((c) => c.valid && !c.rejected)) {
        G.auditLog.push({ round: G.round, action: "new-round", detail: `Started new round after ${G.called.length} calls`, at: Date.now() });
      }
      newRound();
      break;
    case "new-join-code":
      G.joinCode = String(crypto.randomInt(1000, 10000));
      break;
    case "remove": {
      const p = G.players[body.playerId];
      if (!p) return [404, { error: "Player not found." }];
      byToken.delete(p.token);
      delete G.players[p.id];
      seen.delete("p:" + p.token);
      lastClaim.delete(p.id);
      G.claims.filter((c) => c.playerId === p.id).forEach((c) => { c.rejected = true; });
      break;
    }
    case "clear-players":
      G.players = {};
      byToken.clear();
      lastClaim.clear();
      G.claims = [];
      for (const k of [...seen.keys()]) if (k.startsWith("p:")) seen.delete(k);
      break;
    case "reset-session":
      G = freshGame(G.hostKey);
      rebuildTokenIndex();
      lastClaim.clear();
      for (const k of [...seen.keys()]) if (k.startsWith("p:")) seen.delete(k);
      break;
    default:
      return [404, { error: "Unknown action." }];
  }
  changed(true);
  return [200, { ok: true }];
}

// ---------- HTTP ----------
function readBody(req) {
  return new Promise((resolve) => {
    let data = "";
    let done = false;
    const finish = (v) => { if (!done) { done = true; resolve(v); } };
    req.on("data", (ch) => {
      data += ch;
      if (data.length > 20000) {
        finish({});
        req.destroy();
      }
    });
    req.on("end", () => {
      try { finish(JSON.parse(data || "{}")); } catch { finish({}); }
    });
    req.on("error", () => finish({}));
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://x");
  try {
    if (req.method === "GET" && url.pathname === "/api/display") {
      const ip = getClientIp(req);
      if (checkHostLockout(ip)) return sendJson(res, 429, { error: "Too many wrong host keys. Try again in a minute." });
      const key = req.headers["x-host-key"] || url.searchParams.get("key");
      if (!isValidHostKey(key)) {
        noteHostFail(ip);
        return sendJson(res, 403, { error: "Host key required." });
      }
      hostKeyFails.delete(ip);
      return sendJson(res, 200, { number: G.called.at(-1) ?? null, previous: G.called.slice(0, -1).reverse() });
    }
    if (req.method === "GET" && url.pathname === "/display") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", ...SEC_HEADERS });
      return res.end(DISPLAY_HTML);
    }
    if (req.method === "GET" && (url.pathname === "/" || url.pathname === "/host")) {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", ...SEC_HEADERS });
      return res.end(APP_HTML);
    }
    if (req.method === "GET" && url.pathname === "/api/state") {
      const q = url.searchParams;
      const ip = getClientIp(req);
      const token = q.get("token");
      const rawKey = req.headers["x-host-key"] || q.get("key");
      let isHost = false;
      if (rawKey) {
        if (!checkHostLockout(ip) && isValidHostKey(rawKey)) {
          isHost = true;
          hostKeyFails.delete(ip);
        } else {
          noteHostFail(ip);
        }
      }
      const player = token ? byToken.get(token) : null;
      const visitor = player ? "p:" + token : isHost ? "h:" + (q.get("cid") || "") : "v:" + (q.get("cid") || "").slice(0, 40);
      const isNew = !seen.has(visitor);
      if (isNew && seen.size >= MAX_SEEN) {
        const firstKey = seen.keys().next().value;
        if (firstKey) seen.delete(firstKey);
      }
      seen.set(visitor, Date.now());
      if (isNew && player) {
        const sig = seen.size + "|" + [...onlinePlayerIds()].sort().join(",");
        if (sig !== onlineSig) {
          onlineSig = sig;
          OV++;
          notifyWaiters(true);
        }
      }

      if (q.get("v") !== String(versionFor(isHost))) {
        return sendJson(res, 200, buildStatePayload(isHost, token));
      }
      if (q.get("wait") === "1") {
        if (waiters.size >= MAX_WAITERS) return sendJson(res, 503, { error: "Server busy." });
        const w = { res, isHost, token, visitor, timer: null };
        w.timer = setTimeout(() => {
          waiters.delete(w);
          seen.set(visitor, Date.now());
          sendJson(res, 204);
        }, 15000);
        waiters.add(w);
        req.on("close", () => {
          if (waiters.delete(w)) clearTimeout(w.timer);
        });
        return;
      }
      return sendJson(res, 204);
    }
    if (req.method === "POST" && url.pathname === "/api/join") return sendJson(res, ...join(await readBody(req), req));
    if (req.method === "POST" && url.pathname === "/api/bingo") return sendJson(res, ...bingo(await readBody(req)));
    if (req.method === "POST" && url.pathname.startsWith("/api/host/")) return sendJson(res, ...host(url.pathname.slice(10), await readBody(req), req));
    if (url.pathname === "/api/health") return sendJson(res, 200, { ok: true });
    sendJson(res, 404, { error: "Not found" });
  } catch (e) {
    console.error(e);
    sendJson(res, 500, { error: "Something went wrong on the server." });
  }
});

// ---------- startup ----------
function printLinks() {
  const bar = "=".repeat(64);
  const lines = [bar, "  BINGO NIGHT IS RUNNING  (keep this window open & computer awake)", ""];
  if (publicUrl) {
    lines.push("  PLAYER LINK - paste this in the Zoom chat:", "    " + publicUrl);
    lines.push("  JOIN CODE - share this with players:", "    " + G.joinCode, "");
    lines.push("  YOUR HOST PAGE - keep this private:", "    " + publicUrl + "/host?key=" + G.hostKey, "    (or on this computer: http://localhost:" + PORT + "/host?key=" + G.hostKey + ")");
  } else {
    lines.push("  JOIN CODE - share this with players:", "    " + G.joinCode, "");
    lines.push("  YOUR HOST PAGE - keep this private:", "    http://localhost:" + PORT + "/host?key=" + G.hostKey, "");
    lines.push(tunnelMsg);
  }
  lines.push(bar);
  console.log("\n" + lines.join("\n") + "\n");
  try {
    fs.writeFileSync(
      path.join(__dirname, "host-link.txt"),
      (publicUrl ? `Player link: ${publicUrl}\nHost page:   ${publicUrl}/host?key=${G.hostKey}\n` : "") +
        `Host page on this computer: http://localhost:${PORT}/host?key=${G.hostKey}\n`
    );
  } catch {}
}

let tunnelMsg = "  Starting the public link for players...";
const URL_RE = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/g;
function setPublicUrl(u) {
  if (u && u !== publicUrl) {
    publicUrl = u;
    OV++;
    notifyWaiters(true);
    printLinks();
    console.log("  (A new link can take up to a minute to start working.)\n");
  }
}

let tunnelCf = null;
function shutdown() {
  save(true);
  try { if (tunnelCf) tunnelCf.kill(); } catch {}
}

function startTunnel() {
  if (process.env.NO_TUNNEL) {
    tunnelMsg = "  Public link turned off (NO_TUNNEL). Players on this Wi-Fi only.";
    return;
  }
  let cf;
  try {
    cf = spawn(process.env.CLOUDFLARED || "cloudflared", ["tunnel", "--url", "http://127.0.0.1:" + PORT], {
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    tunnelCf = cf;
  } catch {
    tunnelMsg = "  cloudflared is not installed, so there is no public link yet. See README step 2.";
    printLinks();
    return;
  }
  cf.on("error", () => {
    tunnelMsg = "  cloudflared is not installed, so there is no public link yet. See README step 2.";
    printLinks();
  });
  let buf = "";
  const onData = (d) => {
    buf = (buf + String(d)).slice(-4000);
    const all = buf.match(URL_RE);
    if (all) setPublicUrl(all[all.length - 1]);
  };
  cf.stdout.on("data", onData);
  cf.stderr.on("data", onData);
  cf.on("exit", (code) => {
    if (tunnelCf === cf) tunnelCf = null;
    if (publicUrl) console.log("\n  The public link stopped. Close this window and start the game again to get a new one.\n");
    publicUrl = null;
    OV++;
    notifyWaiters(true);
    tunnelMsg = "  Public link stopped (exit " + code + "). Check the Cloudflare message above and relaunch.";
    printLinks();
  });
}

server.on("error", (e) => {
  if (e.code === "EADDRINUSE") {
    console.error(`\n  Port ${PORT} is already in use. Is the game already running in another window? Close it and try again.\n`);
  } else {
    console.error(e);
  }
  process.exit(1);
});

if (require.main === module) {
  process.on("exit", shutdown);
  process.on("SIGINT", () => { shutdown(); process.exit(0); });
  process.on("SIGTERM", () => { shutdown(); process.exit(0); });
  save(true);
  server.listen(PORT, () => {
    printLinks();
    startTunnel();
  });
}

module.exports = {
  server,
  judge,
  newCard,
  SHAPES,
  resetForTest: () => {
    G = freshGame();
    rebuildTokenIndex();
    lastClaim.clear();
    hostKeyFails.clear();
    joinFails.clear();
    joinSuccess.clear();
    seen.clear();
    waiters.clear();
    V++;
  },
};
