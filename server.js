import crypto from "node:crypto";
import fs from "node:fs/promises";
import { existsSync } from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const rootDir = path.dirname(__filename);
const publicDir = path.join(rootDir, "public");
const dataDir = path.join(rootDir, "data");
const seedPath = path.join(dataDir, "seed.json");
const statePath = process.env.STATE_FILE
  ? path.resolve(rootDir, process.env.STATE_FILE)
  : path.join(dataDir, "state.json");
const tmpStatePath = `${statePath}.tmp`;
const port = Number(process.env.PORT || 5173);

const jsonLimitBytes = 5 * 1024 * 1024;
const sessions = new Map();
let state;
let syncTimer;
let syncInFlight = false;

function nowIso() {
  return new Date().toISOString();
}

function randomId(prefix = "id") {
  return `${prefix}_${crypto.randomBytes(12).toString("hex")}`;
}

function hashPin(pin, salt = crypto.randomBytes(16).toString("hex")) {
  const hash = crypto.pbkdf2Sync(String(pin), salt, 100000, 32, "sha256").toString("hex");
  return `${salt}:${hash}`;
}

function verifyPin(pin, stored) {
  if (!stored || typeof stored !== "string" || !stored.includes(":")) return false;
  const [salt, expected] = stored.split(":");
  const actual = hashPin(pin, salt).split(":")[1];
  const expectedBuffer = Buffer.from(expected, "hex");
  const actualBuffer = Buffer.from(actual, "hex");
  return expectedBuffer.length === actualBuffer.length && crypto.timingSafeEqual(expectedBuffer, actualBuffer);
}

function playerSlotNumber(playerId) {
  const match = String(playerId || "").match(/^p(\d+)$/);
  return match ? match[1] : "";
}

function isPlaceholderPlayerName(player) {
  const slot = playerSlotNumber(player?.id);
  const name = cleanPlayerName(player?.name);
  if (!name) return true;
  return Boolean(slot && (name === `Người ${slot}` || name === `Người chơi ${slot}` || name === `Vị trí ${slot}`));
}

function cleanPlayerName(name) {
  return String(name || "").trim().replace(/\s+/g, " ");
}

function playerNameKey(name) {
  return cleanPlayerName(name).toLocaleLowerCase("vi");
}

function playerHasName(player) {
  return Boolean(player && !isPlaceholderPlayerName(player));
}

function registeredPlayers() {
  return state.players.filter(playerHasName);
}

function normalizeState(raw, seed) {
  const next = raw || {};
  next.schemaVersion = 1;
  next.siteId ||= randomId("site");
  next.seq = Number.isInteger(next.seq) ? next.seq : 0;
  next.createdAt ||= nowIso();
  next.updatedAt ||= nowIso();
  next.players = Array.isArray(next.players) ? next.players : seed.players;
  next.matches = Array.isArray(next.matches) ? next.matches : seed.matches;
  next.ops = Array.isArray(next.ops) ? next.ops : [];
  next.appliedOpIds ||= {};
  next.admin ||= { pinHash: null };
  next.sync ||= {};
  next.sync.remoteUrl ||= process.env.SYNC_URL || "";
  next.sync.enabled = Boolean(next.sync.remoteUrl);
  next.sync.lastSyncAt ||= null;
  next.sync.lastError ||= null;

  for (const player of next.players) {
    if (isPlaceholderPlayerName(player)) {
      player.name = "";
      player.pinHash = null;
    } else {
      player.name = cleanPlayerName(player.name);
    }
    player.pinHash ||= null;
    player.updatedAt ||= next.createdAt;
  }

  for (const match of next.matches) {
    match.bets ||= {};
    match.betVersions ||= {};
    match.teamsUpdatedAt ||= next.createdAt;
    match.oddsUpdatedAt ||= match.handicapTeam && match.line !== null ? next.createdAt : null;
    match.resultUpdatedAt ||= match.homeScore !== null && match.awayScore !== null ? next.createdAt : null;
    for (const [playerId, bet] of Object.entries(match.bets)) {
      bet.updatedAt ||= next.createdAt;
      match.betVersions[playerId] ||= bet.updatedAt;
    }
  }

  for (const op of next.ops) {
    if (op?.id) next.appliedOpIds[op.id] = true;
  }

  return next;
}

async function loadState() {
  await fs.mkdir(dataDir, { recursive: true });
  const seed = JSON.parse(await fs.readFile(seedPath, "utf8"));
  if (existsSync(statePath)) {
    state = normalizeState(JSON.parse(await fs.readFile(statePath, "utf8")), seed);
  } else {
    state = normalizeState(
      {
        players: seed.players,
        matches: seed.matches,
        sync: {
          remoteUrl: process.env.SYNC_URL || "",
          enabled: Boolean(process.env.SYNC_URL),
        },
      },
      seed,
    );
    if (process.env.ADMIN_PIN) {
      state.admin.pinHash = hashPin(process.env.ADMIN_PIN);
    }
    await saveState();
  }
}

async function saveState() {
  state.updatedAt = nowIso();
  const body = `${JSON.stringify(state, null, 2)}\n`;
  let lastError;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      await fs.writeFile(tmpStatePath, body, "utf8");
      await fs.rename(tmpStatePath, statePath);
      return;
    } catch (error) {
      lastError = error;
      if (process.platform === "win32" && ["EACCES", "EPERM", "EEXIST"].includes(error.code)) {
        try {
          await fs.copyFile(tmpStatePath, statePath);
          await fs.rm(tmpStatePath, { force: true });
          return;
        } catch (fallbackError) {
          lastError = fallbackError;
        }
      }
      await new Promise((resolve) => setTimeout(resolve, 50 * (attempt + 1)));
    }
  }
  throw lastError;
}

function getSession(token, type) {
  if (!token) return null;
  const session = sessions.get(token);
  if (!session || (type && session.type !== type)) return null;
  return session;
}

function createSession(session) {
  const token = randomId("token");
  sessions.set(token, { ...session, createdAt: nowIso() });
  return token;
}

function findPlayer(playerId) {
  return state.players.find((player) => player.id === playerId);
}

function findPlayerByName(name, excludePlayerId = "") {
  const key = playerNameKey(name);
  if (!key) return null;
  return (
    state.players.find(
      (player) => player.id !== excludePlayerId && playerHasName(player) && playerNameKey(player.name) === key,
    ) || null
  );
}

function playerIdForName(name) {
  const key = playerNameKey(name);
  const hash = crypto.createHash("sha256").update(key).digest("hex").slice(0, 12);
  return `player_${hash}`;
}

function uniquePlayerIdForName(name) {
  const baseId = playerIdForName(name);
  const existing = findPlayer(baseId);
  if (!existing || !playerHasName(existing)) return baseId;
  let suffix = 2;
  while (findPlayer(`${baseId}_${suffix}`)) suffix += 1;
  return `${baseId}_${suffix}`;
}

function findMatch(matchId) {
  return state.matches.find((match) => match.id === matchId);
}

function asNumber(value) {
  if (value === "" || value === null || value === undefined) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function asScore(value) {
  const parsed = asNumber(value);
  if (parsed === null || parsed < 0 || !Number.isInteger(parsed)) return null;
  return parsed;
}

function isLockedAt(match, iso = nowIso()) {
  return Boolean(match.kickoffAt && new Date(iso).getTime() >= new Date(match.kickoffAt).getTime());
}

function hasOdds(match) {
  return Boolean(match.handicapTeam && match.line !== null && match.line !== undefined);
}

function hasResult(match) {
  return Number.isInteger(match.homeScore) && Number.isInteger(match.awayScore);
}

function roundQuarter(value) {
  return Math.round(value * 4) / 4;
}

function calculateNet(match) {
  if (!hasOdds(match) || !hasResult(match)) return null;
  const homeDiff = match.homeScore - match.awayScore;
  const handicapDiff = match.handicapTeam === match.homeTeam ? homeDiff : -homeDiff;
  return roundQuarter(handicapDiff - Number(match.line));
}

function resultLabel(match) {
  const net = calculateNet(match);
  if (net === null) return "";
  if (net >= 0.5) return `${match.handicapTeam} thắng cả`;
  if (net === 0.25) return `${match.handicapTeam} thắng 1/2`;
  if (net === 0) return "Hòa kèo";
  if (net === -0.25) return `${match.handicapTeam} thua 1/2`;
  return `${match.handicapTeam} thua cả`;
}

function outcomeFactor(match, pickTeam) {
  const net = calculateNet(match);
  if (net === null || !pickTeam) return null;
  if (pickTeam !== match.homeTeam && pickTeam !== match.awayTeam) return null;
  const pickNet = roundQuarter(pickTeam === match.handicapTeam ? net : -net);
  if (pickNet >= 0.5) return 1;
  if (pickNet === 0.25) return 0.5;
  if (pickNet === 0) return 0;
  if (pickNet === -0.25) return -0.5;
  return -1;
}

function formatOdds(match) {
  if (!hasOdds(match)) return "Chưa có kèo";
  return `${match.handicapTeam} -${match.line}`;
}

function compareIso(a, b) {
  if (!a && !b) return 0;
  if (!a) return -1;
  if (!b) return 1;
  return new Date(a).getTime() - new Date(b).getTime();
}

function recordAppliedOp(op) {
  state.appliedOpIds[op.id] = true;
  state.ops.push(op);
}

function getLeaderboard() {
  return registeredPlayers()
    .map((player) => {
      const row = {
        playerId: player.id,
        name: player.name,
        netCans: 0,
        matches: 0,
        winFull: 0,
        winHalf: 0,
        draw: 0,
        loseHalf: 0,
        loseFull: 0,
        cansSettled: 0,
        cansPlaced: 0,
      };

      for (const match of state.matches) {
        const bet = match.bets[player.id];
        if (!bet) continue;
        row.cansPlaced += Number(bet.cans || 0);
        const factor = outcomeFactor(match, bet.pickTeam);
        if (factor === null) continue;
        row.matches += 1;
        row.cansSettled += Number(bet.cans || 0);
        row.netCans += factor * Number(bet.cans || 0);
        if (factor === 1) row.winFull += 1;
        else if (factor === 0.5) row.winHalf += 1;
        else if (factor === 0) row.draw += 1;
        else if (factor === -0.5) row.loseHalf += 1;
        else if (factor === -1) row.loseFull += 1;
      }

      return row;
    })
    .sort((a, b) => b.netCans - a.netCans || b.matches - a.matches || a.name.localeCompare(b.name, "vi"));
}

function publicState() {
  const leaderboard = getLeaderboard().map((row, index, rows) => {
    const previous = rows[index - 1];
    const rank = previous && previous.netCans === row.netCans ? previous.rank : index + 1;
    row.rank = rank;
    return row;
  });

  return {
    serverTime: nowIso(),
    siteId: state.siteId,
    players: registeredPlayers().map(({ id, name, updatedAt }) => ({
      id,
      name: cleanPlayerName(name),
      claimed: true,
      updatedAt,
    })),
    matches: state.matches.map((match) => ({
      ...match,
      locked: isLockedAt(match),
      hasOdds: hasOdds(match),
      hasResult: hasResult(match),
      oddsLabel: formatOdds(match),
      net: calculateNet(match),
      resultLabel: resultLabel(match),
      betCount: Object.keys(match.bets || {}).length,
    })),
    leaderboard,
    sync: {
      enabled: Boolean(state.sync.enabled && state.sync.remoteUrl),
      remoteUrl: state.sync.remoteUrl || "",
      lastSyncAt: state.sync.lastSyncAt || null,
      lastError: state.sync.lastError || null,
      opCount: state.ops.length,
    },
    adminConfigured: Boolean(state.admin?.pinHash),
  };
}

function validateTeam(match, team) {
  return Boolean(team && (team === match.homeTeam || team === match.awayTeam));
}

function applyOp(op) {
  if (!op?.id || !op.type || !op.occurredAt) {
    return { ok: false, reason: "Thao tác không hợp lệ" };
  }
  if (state.appliedOpIds[op.id]) return { ok: true, duplicate: true };

  const opTime = op.occurredAt;
  const payload = op.payload || {};

  if (op.type === "setBet" || op.type === "clearBet") {
    const match = findMatch(payload.matchId);
    const player = findPlayer(payload.playerId);
    if (!match || !player || !playerHasName(player)) return { ok: false, reason: "Không tìm thấy trận hoặc người chơi" };
    if (isLockedAt(match, opTime)) return { ok: false, reason: "Trận đã khóa tại thời điểm đặt cược" };
    if (compareIso(opTime, match.betVersions[payload.playerId]) < 0) {
      recordAppliedOp(op);
      return { ok: true, stale: true };
    }

    if (op.type === "setBet") {
      const cans = Number(payload.cans);
      if (!validateTeam(match, payload.pickTeam)) return { ok: false, reason: "Đội dự đoán không hợp lệ" };
      if (!Number.isInteger(cans) || cans < 1 || cans > 4) return { ok: false, reason: "Số lon phải từ 1 đến 4" };
      match.bets[payload.playerId] = {
        pickTeam: payload.pickTeam,
        cans,
        updatedAt: opTime,
      };
    } else {
      delete match.bets[payload.playerId];
    }
    match.betVersions[payload.playerId] = opTime;
  } else if (op.type === "setOdds") {
    const match = findMatch(payload.matchId);
    if (!match) return { ok: false, reason: "Không tìm thấy trận" };
    if (isLockedAt(match, opTime)) return { ok: false, reason: "Trận đã khóa tại thời điểm nhập kèo" };
    if (compareIso(opTime, match.oddsUpdatedAt) < 0) {
      recordAppliedOp(op);
      return { ok: true, stale: true };
    }
    const line = Number(payload.line);
    if (!validateTeam(match, payload.handicapTeam)) return { ok: false, reason: "Đội chấp không hợp lệ" };
    if (!Number.isFinite(line) || line < 0 || Math.round(line * 4) !== line * 4) {
      return { ok: false, reason: "Kèo phải theo bước 0.25" };
    }
    match.handicapTeam = payload.handicapTeam;
    match.line = line;
    match.oddsUpdatedAt = opTime;
  } else if (op.type === "setTeams") {
    const match = findMatch(payload.matchId);
    if (!match) return { ok: false, reason: "Không tìm thấy trận" };
    if (isLockedAt(match, opTime)) return { ok: false, reason: "Trận đã khóa tại thời điểm sửa đội" };
    if (compareIso(opTime, match.teamsUpdatedAt) < 0) {
      recordAppliedOp(op);
      return { ok: true, stale: true };
    }
    const homeTeam = String(payload.homeTeam || "").trim();
    const awayTeam = String(payload.awayTeam || "").trim();
    if (!homeTeam || !awayTeam || homeTeam === awayTeam) {
      return { ok: false, reason: "Đội nhà/đội khách không hợp lệ" };
    }
    const changed = homeTeam !== match.homeTeam || awayTeam !== match.awayTeam;
    if (changed && Object.keys(match.bets || {}).length > 0) {
      return { ok: false, reason: "Trận đã có dự đoán, không nên sửa đội" };
    }
    match.homeTeam = homeTeam;
    match.awayTeam = awayTeam;
    match.venue = String(payload.venue || match.venue || "").trim();
    match.teamsUpdatedAt = opTime;
    if (!validateTeam(match, match.handicapTeam)) {
      match.handicapTeam = null;
      match.line = null;
      match.oddsUpdatedAt = null;
    }
  } else if (op.type === "setResult") {
    const match = findMatch(payload.matchId);
    if (!match) return { ok: false, reason: "Không tìm thấy trận" };
    if (compareIso(opTime, match.resultUpdatedAt) < 0) {
      recordAppliedOp(op);
      return { ok: true, stale: true };
    }
    const homeScore = asScore(payload.homeScore);
    const awayScore = asScore(payload.awayScore);
    if (homeScore === null || awayScore === null) return { ok: false, reason: "Tỉ số không hợp lệ" };
    match.homeScore = homeScore;
    match.awayScore = awayScore;
    match.resultUpdatedAt = opTime;
  } else if (op.type === "registerPlayer") {
    const playerId = String(payload.playerId || "").trim();
    const name = cleanPlayerName(payload.name);
    if (!playerId || playerId.length > 64) return { ok: false, reason: "Định danh người chơi không hợp lệ" };
    if (name.length < 1 || name.length > 32) return { ok: false, reason: "Tên người chơi không hợp lệ" };
    const duplicate = findPlayerByName(name, playerId);
    if (duplicate) return { ok: false, reason: "Tên này đã có người dùng" };

    const player = findPlayer(playerId);
    if (!player) {
      if (registeredPlayers().length >= 12) return { ok: false, reason: "Đã đủ 12 người chơi" };
      state.players.push({
        id: playerId,
        name,
        pinHash: null,
        updatedAt: opTime,
      });
    } else {
      const wasRegistered = playerHasName(player);
      if (wasRegistered && playerNameKey(player.name) !== playerNameKey(name)) {
        return { ok: false, reason: "Định danh người chơi đã được sử dụng" };
      }
      if (!wasRegistered && registeredPlayers().length >= 12) return { ok: false, reason: "Đã đủ 12 người chơi" };
      if (compareIso(opTime, player.updatedAt) < 0) {
        recordAppliedOp(op);
        return { ok: true, stale: true };
      }
      player.name = name;
      player.pinHash ||= null;
      player.updatedAt = opTime;
    }
  } else if (op.type === "renamePlayer") {
    const player = findPlayer(payload.playerId);
    if (!player) return { ok: false, reason: "Không tìm thấy người chơi" };
    if (compareIso(opTime, player.updatedAt) < 0) {
      recordAppliedOp(op);
      return { ok: true, stale: true };
    }
    const name = cleanPlayerName(payload.name);
    if (name.length < 1 || name.length > 32) return { ok: false, reason: "Tên người chơi không hợp lệ" };
    const duplicate = findPlayerByName(name, player.id);
    if (duplicate) return { ok: false, reason: "Tên này đã có người dùng" };
    if (!playerHasName(player) && registeredPlayers().length >= 12) {
      return { ok: false, reason: "Đã đủ 12 người chơi" };
    }
    player.name = name;
    player.updatedAt = opTime;
  } else {
    return { ok: false, reason: `Loại thao tác không được hỗ trợ: ${op.type}` };
  }

  recordAppliedOp(op);
  return { ok: true };
}

async function createLocalOp(type, payload, actor) {
  const op = {
    id: `${state.siteId}:${state.seq + 1}`,
    siteId: state.siteId,
    seq: state.seq + 1,
    type,
    payload,
    actor,
    occurredAt: nowIso(),
  };
  const result = applyOp(op);
  if (!result.ok) {
    const error = new Error(result.reason || "Thao tác thất bại");
    error.statusCode = 400;
    throw error;
  }
  state.seq += 1;
  await saveState();
  return op;
}

function sendJson(res, status, body, headers = {}) {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    ...headers,
  });
  res.end(text);
}

function sendText(res, status, text) {
  res.writeHead(status, { "content-type": "text/plain; charset=utf-8" });
  res.end(text);
}

async function readJson(req) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > jsonLimitBytes) {
      const error = new Error("Dữ liệu gửi lên quá lớn");
      error.statusCode = 413;
      throw error;
    }
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  const raw = Buffer.concat(chunks).toString("utf8");
  return raw ? JSON.parse(raw) : {};
}

function requirePlayer(body) {
  const session = getSession(body.token, "player");
  if (!session) {
    const error = new Error("Cần đăng nhập người chơi");
    error.statusCode = 401;
    throw error;
  }
  return session;
}

function requireAdmin(body) {
  const session = getSession(body.adminToken || body.token, "admin");
  if (!session) {
    const error = new Error("Cần đăng nhập quản trị");
    error.statusCode = 401;
    throw error;
  }
  return session;
}

function syncEndpoint(remoteUrl) {
  const trimmed = String(remoteUrl || "").trim().replace(/\/+$/, "");
  if (!trimmed) return "";
  return trimmed.endsWith("/api/sync") ? trimmed : `${trimmed}/api/sync`;
}

async function syncNow() {
  if (syncInFlight) return { skipped: true, reason: "Đồng bộ đang chạy" };
  if (!state.sync.enabled || !state.sync.remoteUrl) return { skipped: true, reason: "Chưa cấu hình đồng bộ" };

  syncInFlight = true;
  const endpoint = syncEndpoint(state.sync.remoteUrl);
  try {
    const response = await fetch(endpoint, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        siteId: state.siteId,
        knownOpIds: state.ops.map((op) => op.id),
        ops: state.ops,
      }),
    });
    if (!response.ok) throw new Error(`Đồng bộ lỗi HTTP ${response.status}`);
    const data = await response.json();
    let applied = 0;
    const rejected = [];
    for (const op of data.ops || []) {
      const result = applyOp(op);
      if (result.ok && !result.duplicate && !result.stale) applied += 1;
      if (!result.ok) rejected.push({ id: op?.id, reason: result.reason });
    }
    state.sync.lastSyncAt = nowIso();
    state.sync.lastError = rejected.length ? `${rejected.length} thao tác bị từ chối` : null;
    await saveState();
    return {
      pushed: data.accepted || 0,
      pulled: applied,
      rejected,
      endpoint,
    };
  } catch (error) {
    state.sync.lastError = error.message;
    await saveState();
    throw error;
  } finally {
    syncInFlight = false;
  }
}

function ensureSyncTimer() {
  if (syncTimer) {
    clearInterval(syncTimer);
    syncTimer = null;
  }
  if (!state.sync.remoteUrl) return;
  syncTimer = setInterval(() => {
    syncNow().catch(() => {
      // Error is persisted in state.sync.lastError and surfaced in the UI.
    });
  }, 15000);
}

async function handleApi(req, res, pathname) {
  if (req.method === "GET" && pathname === "/api/state") {
    sendJson(res, 200, publicState());
    return;
  }

  if (req.method === "GET" && pathname === "/api/export") {
    const body = JSON.stringify(state, null, 2);
    res.writeHead(200, {
      "content-type": "application/json; charset=utf-8",
      "content-disposition": 'attachment; filename="worldcup-state.json"',
    });
    res.end(body);
    return;
  }

  if (req.method === "POST" && pathname === "/api/sync") {
    const body = await readJson(req);
    const known = new Set(Array.isArray(body.knownOpIds) ? body.knownOpIds : []);
    let accepted = 0;
    let stored = 0;
    const rejected = [];
    for (const op of Array.isArray(body.ops) ? body.ops : []) {
      const result = applyOp(op);
      if (result.ok && !result.duplicate && !result.stale) accepted += 1;
      if (result.ok && !result.duplicate) stored += 1;
      if (!result.ok) rejected.push({ id: op?.id, reason: result.reason });
    }
    if (stored) await saveState();
    sendJson(res, 200, {
      siteId: state.siteId,
      accepted,
      rejected,
      ops: state.ops.filter((op) => !known.has(op.id)),
    });
    return;
  }

  const body = await readJson(req);

  if (req.method === "POST" && pathname === "/api/login") {
    const requestedName = cleanPlayerName(body.name);
    if (requestedName.length < 1 || requestedName.length > 32) {
      sendJson(res, 400, { error: "Nhập tên của bạn, tối đa 32 ký tự" });
      return;
    }

    const pin = String(body.pin || "");
    let player = findPlayerByName(requestedName);
    if (!player) {
      if (pin && pin.length < 4) {
        sendJson(res, 400, { error: "PIN mới cần ít nhất 4 ký tự" });
        return;
      }
      if (registeredPlayers().length >= 12) {
        sendJson(res, 409, { error: "Đã đủ 12 người chơi" });
        return;
      }
      const playerId = uniquePlayerIdForName(requestedName);
      await createLocalOp(
        "registerPlayer",
        { playerId, name: requestedName },
        { type: "player", playerId },
      );
      player = findPlayer(playerId);
    }

    if (!player) {
      sendJson(res, 500, { error: "Không tạo được người chơi" });
      return;
    }

    if (player.pinHash) {
      if (!verifyPin(pin, player.pinHash)) {
        sendJson(res, 401, { error: "PIN không đúng" });
        return;
      }
    } else if (pin) {
      if (pin.length < 4) {
        sendJson(res, 400, { error: "PIN mới cần ít nhất 4 ký tự" });
        return;
      }
      player.pinHash = hashPin(pin);
      player.updatedAt = nowIso();
      await saveState();
    }

    if (requestedName !== cleanPlayerName(player.name)) {
      await createLocalOp(
        "renamePlayer",
        { playerId: player.id, name: requestedName },
        { type: "player", playerId: player.id },
      );
      player = findPlayer(player.id);
    }
    const token = createSession({ type: "player", playerId: player.id });
    sendJson(res, 200, { token, player: { id: player.id, name: player.name }, state: publicState() });
    return;
  }

  if (req.method === "POST" && pathname === "/api/admin/login") {
    if (state.admin.pinHash) {
      if (!verifyPin(body.pin || "", state.admin.pinHash)) {
        sendJson(res, 401, { error: "PIN quản trị không đúng" });
        return;
      }
    } else if (process.env.ADMIN_PIN) {
      if (body.pin !== process.env.ADMIN_PIN) {
        sendJson(res, 401, { error: "PIN quản trị không đúng" });
        return;
      }
      state.admin.pinHash = hashPin(body.pin);
      await saveState();
    } else {
      const pin = String(body.pin || "");
      if (pin.length < 4) {
        sendJson(res, 400, { error: "Nhập PIN quản trị lần đầu, ít nhất 4 ký tự" });
        return;
      }
      state.admin.pinHash = hashPin(pin);
      await saveState();
    }
    const token = createSession({ type: "admin" });
    sendJson(res, 200, { adminToken: token, state: publicState() });
    return;
  }

  if (req.method === "POST" && pathname === "/api/bet") {
    const session = requirePlayer(body);
    const match = findMatch(body.matchId);
    if (!match) {
      sendJson(res, 404, { error: "Không tìm thấy trận" });
      return;
    }
    if (!hasOdds(match)) {
      sendJson(res, 400, { error: "Trận này chưa có kèo" });
      return;
    }
    await createLocalOp(
      "setBet",
      {
        matchId: match.id,
        playerId: session.playerId,
        pickTeam: body.pickTeam,
        cans: Number(body.cans),
      },
      { type: "player", playerId: session.playerId },
    );
    sendJson(res, 200, publicState());
    return;
  }

  if (req.method === "POST" && pathname === "/api/bet/clear") {
    const session = requirePlayer(body);
    await createLocalOp(
      "clearBet",
      {
        matchId: body.matchId,
        playerId: session.playerId,
      },
      { type: "player", playerId: session.playerId },
    );
    sendJson(res, 200, publicState());
    return;
  }

  if (req.method === "POST" && pathname === "/api/player/profile") {
    const session = requirePlayer(body);
    await createLocalOp(
      "renamePlayer",
      {
        playerId: session.playerId,
        name: body.name,
      },
      { type: "player", playerId: session.playerId },
    );
    const player = findPlayer(session.playerId);
    sendJson(res, 200, { player: { id: player.id, name: player.name }, state: publicState() });
    return;
  }

  if (req.method === "POST" && pathname === "/api/admin/odds") {
    requireAdmin(body);
    await createLocalOp(
      "setOdds",
      {
        matchId: body.matchId,
        handicapTeam: body.handicapTeam,
        line: Number(body.line),
      },
      { type: "admin" },
    );
    sendJson(res, 200, publicState());
    return;
  }

  if (req.method === "POST" && pathname === "/api/admin/match") {
    requireAdmin(body);
    await createLocalOp(
      "setTeams",
      {
        matchId: body.matchId,
        homeTeam: body.homeTeam,
        awayTeam: body.awayTeam,
        venue: body.venue,
      },
      { type: "admin" },
    );
    sendJson(res, 200, publicState());
    return;
  }

  if (req.method === "POST" && pathname === "/api/admin/result") {
    requireAdmin(body);
    await createLocalOp(
      "setResult",
      {
        matchId: body.matchId,
        homeScore: Number(body.homeScore),
        awayScore: Number(body.awayScore),
      },
      { type: "admin" },
    );
    sendJson(res, 200, publicState());
    return;
  }

  if (req.method === "POST" && pathname === "/api/admin/player") {
    requireAdmin(body);
    await createLocalOp(
      "renamePlayer",
      {
        playerId: body.playerId,
        name: body.name,
      },
      { type: "admin" },
    );
    sendJson(res, 200, publicState());
    return;
  }

  if (req.method === "POST" && pathname === "/api/sync/config") {
    requireAdmin(body);
    state.sync.remoteUrl = String(body.remoteUrl || "").trim().replace(/\/+$/, "");
    state.sync.enabled = Boolean(state.sync.remoteUrl);
    state.sync.lastError = null;
    await saveState();
    ensureSyncTimer();
    sendJson(res, 200, publicState());
    return;
  }

  if (req.method === "POST" && pathname === "/api/sync/run") {
    requireAdmin(body);
    const result = await syncNow();
    sendJson(res, 200, { result, state: publicState() });
    return;
  }

  sendJson(res, 404, { error: "API không tồn tại" });
}

function mimeType(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  return {
    ".html": "text/html; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".ico": "image/x-icon",
  }[ext] || "application/octet-stream";
}

async function serveStatic(req, res, pathname) {
  const requested = pathname === "/" ? "/index.html" : pathname;
  const safePath = path.resolve(publicDir, `.${decodeURIComponent(requested)}`);
  if (!safePath.startsWith(path.resolve(publicDir))) {
    sendText(res, 403, "Không có quyền truy cập");
    return;
  }
  try {
    const data = await fs.readFile(safePath);
    res.writeHead(200, {
      "content-type": mimeType(safePath),
      "cache-control": "no-store",
    });
    res.end(data);
  } catch {
    sendText(res, 404, "Not found");
  }
}

async function handleRequest(req, res) {
  try {
    const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);
    if (url.pathname.startsWith("/api/")) {
      await handleApi(req, res, url.pathname);
    } else {
      await serveStatic(req, res, url.pathname);
    }
  } catch (error) {
    const status = error.statusCode || 500;
    sendJson(res, status, { error: error.message || "Lỗi máy chủ" });
  }
}

await loadState();

const server = http.createServer(handleRequest);
server.listen(port, () => {
  console.log(`World Cup 2026 betting app: http://localhost:${port}`);
  if (state.sync.remoteUrl) console.log(`Sync remote: ${state.sync.remoteUrl}`);
});

ensureSyncTimer();

function shutdown() {
  if (syncTimer) clearInterval(syncTimer);
  server.close(() => process.exit(0));
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
