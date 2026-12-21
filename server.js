const fs = require('fs');
const path = require('path');
const http = require('http');
const express = require('express');
const session = require('express-session');
const { Server } = require('socket.io');
const bcrypt = require('bcryptjs');
const { Chess } = require('chess.js');
const db = require('./db');

const app = express();
const server = http.createServer(app);
const sessionMw = session({
  secret: process.env.SESSION_SECRET || 'change-this-secret',
  resave: false,
  saveUninitialized: false,
  cookie: { maxAge: 7 * 24 * 3600 * 1000 },
});
app.use(express.json());
app.use(sessionMw);

// Служебные файлы наружу не отдаём (раздача из корня проекта открыла бы исходники сервера и базы)
const BLOCKED = /^\/(server\.js|db\.js|check\.js|migrate\.js|test\.js|package(-lock)?\.json|supabase\.sql|setup\.md|\.env.*|chess\.db.*|node_modules\/.*)$/i;
app.use((req, res, next) => (BLOCKED.test(req.path) ? res.status(404).end() : next()));

const publicDir = path.join(__dirname, 'public');
const staticOpts = { setHeaders: (res) => res.set('Cache-Control', 'no-cache') };
if (fs.existsSync(publicDir)) app.use(express.static(publicDir, staticOpts));
app.use(express.static(__dirname, staticOpts));

app.get('/', (req, res) => {
  const indexInPublic = path.join(publicDir, 'index.html');
  const indexInRoot = path.join(__dirname, 'index.html');
  if (fs.existsSync(indexInPublic)) return res.sendFile(indexInPublic);
  if (fs.existsSync(indexInRoot)) return res.sendFile(indexInRoot);
  res.status(404).send('index.html not found');
});

app.get('/favicon.ico', (req, res) => res.status(204).end());

const wrap = (fn) => (req, res) =>
  Promise.resolve(fn(req, res)).catch((e) => { console.error(e); res.status(500).json({ error: 'Ошибка сервера: ' + e.message }); });
const needAuth = (req, res, next) => (req.session.userId ? next() : res.status(401).json({ error: 'Не авторизован' }));

// ---------- REST API ----------
app.post('/api/register', wrap(async (req, res) => {
  const { username, password } = req.body || {};
  if (!/^[A-Za-z0-9_]{3,20}$/.test(username || '')) return res.status(400).json({ error: 'Ник: 3–20 символов, латиница, цифры, _' });
  if (!password || password.length < 6) return res.status(400).json({ error: 'Пароль минимум 6 символов' });
  const user = await db.createUser(username, bcrypt.hashSync(password, 10));
  if (!user) return res.status(409).json({ error: 'Ник уже занят' });
  req.session.userId = user.id;
  res.json(user);
}));

app.post('/api/login', wrap(async (req, res) => {
  const { username, password } = req.body || {};
  const u = await db.getUserByName(username || '');
  if (!u || !bcrypt.compareSync(password || '', u.password_hash)) return res.status(401).json({ error: 'Неверный ник или пароль' });
  req.session.userId = u.id;
  res.json({ id: u.id, username: u.username, rating: u.rating });
}));

app.post('/api/logout', (req, res) => req.session.destroy(() => res.json({ ok: true })));

app.get('/api/me', needAuth, wrap(async (req, res) => {
  const u = await db.getUser(req.session.userId);
  u ? res.json(u) : res.status(401).json({ error: 'Не авторизован' });
}));

app.get('/api/games', needAuth, wrap(async (req, res) => res.json(await db.listGames(req.session.userId))));

app.get('/api/games/:id', needAuth, wrap(async (req, res) => {
  const gameId = Number(req.params.id);
  if (!Number.isInteger(gameId) || gameId <= 0) return res.status(400).json({ error: 'Некорректный ID партии' });
  const g = await db.getGame(gameId);
  g ? res.json(g) : res.status(404).json({ error: 'Партия не найдена' });
}));

app.post('/api/games/bot', needAuth, wrap(async (req, res) => {
  const { pgn, result, reason, color, botName, botElo } = req.body || {};
  if (!pgn || !['1-0', '0-1', '1/2-1/2'].includes(result)) {
    return res.status(400).json({ error: 'Некорректные данные партии' });
  }
  const meId = req.session.userId;
  const [botId, me] = await Promise.all([db.getBotUserId(), db.getUser(meId)]);
  const isWhite = color === 'w';
  const whiteId = isWhite ? meId : botId;
  const blackId = isWhite ? botId : meId;
  const safeReason = String(reason || 'draw').slice(0, 32);
  const myName = (me && me.username) || 'Игрок', myRating = (me && me.rating) || 1200;

  const label = `${botName || 'Бот'} (${botElo || 1500})`;
  const chess = new Chess();
  try { chess.loadPgn(pgn); } catch {}
  chess.header(
    'White', isWhite ? myName : label,
    'Black', isWhite ? label : myName,
    'WhiteElo', String(isWhite ? myRating : (botElo || 1500)),
    'BlackElo', String(isWhite ? (botElo || 1500) : myRating),
    'Result', result,
    'Date', new Date().toISOString().slice(0, 10).replace(/-/g, '.')
  );

  const row = await db.saveGame({
    white_id: whiteId, black_id: blackId, pgn: chess.pgn(), result, reason: safeReason,
    minutes: 0, white_delta: 0, black_delta: 0,
  });
  res.json({ id: row.id });
}));

app.get('/api/leaderboard', needAuth, wrap(async (req, res) => res.json(await db.leaderboard())));

// ---------- Online games (Socket.IO) ----------
const io = new Server(server);
io.engine.use(sessionMw);

// пользователь определяется до подключения, чтобы обработчики регистрировались синхронно
io.use(async (socket, next) => {
  try {
    const uid = socket.request.session && socket.request.session.userId;
    socket.data.user = uid ? await db.getUser(uid) : null;
  } catch (e) { console.error(e); socket.data.user = null; }
  next();
});

const queue = [];
const games = new Map();
const userGame = new Map();   // userId -> gameId (-1 = игра создаётся)
let nextGameId = 1;

const removeFromQueue = (uid) => {
  for (let i = queue.length - 1; i >= 0; i--) if (queue[i].user.id === uid) queue.splice(i, 1);
};

function currentClocks(g, now = Date.now()) {
  const time = { w: g.time.w, b: g.time.b };
  const histLen = g.chess.history().length;
  if (!g.over && histLen >= 2) {
    const activeSide = g.chess.turn();
    time[activeSide] = Math.max(0, time[activeSide] - Math.max(0, now - g.lastTs));
  }
  return time;
}

function commitClock(g, now = Date.now()) {
  const histLen = g.chess.history().length;
  if (g.over || histLen < 2) {
    g.lastTs = now;
    return null;
  }
  const activeSide = g.chess.turn();
  const elapsed = Math.max(0, now - g.lastTs);
  g.time[activeSide] = Math.max(0, g.time[activeSide] - elapsed);
  g.lastTs = now;
  return activeSide;
}

function snapshot(g, color, now = Date.now()) {
  const hist = g.chess.history({ verbose: true });
  const last = hist[hist.length - 1];
  return {
    id: g.id, color, fen: g.chess.fen(), moves: hist.map((m) => m.san),
    lastMove: last ? { from: last.from, to: last.to } : null,
    turn: g.chess.turn(), time: currentClocks(g, now), serverNow: now, minutes: g.minutes,
    white: { username: g.white.user.username, rating: g.white.user.rating },
    black: { username: g.black.user.username, rating: g.black.user.rating },
  };
}

function broadcast(g, ev, build) {
  for (const [key, color] of [['white', 'w'], ['black', 'b']]) {
    const s = g[key].socket;
    if (s && s.connected) s.emit(ev, build(color));
  }
}

function elo(rw, rb, scoreW) {
  const exp = 1 / (1 + 10 ** ((rb - rw) / 400));
  return Math.round(32 * (scoreW - exp));
}

function finish(g, result, reason) {
  if (g.over) return;
  g.over = true;
  clearTimeout(g.timer);
  const sw = result === '1-0' ? 1 : result === '0-1' ? 0 : 0.5;
  const dw = elo(g.white.user.rating, g.black.user.rating, sw);
  const db_ = -dw;
  g.chess.header('White', g.white.user.username, 'Black', g.black.user.username,
    'WhiteElo', String(g.white.user.rating), 'BlackElo', String(g.black.user.rating),
    'Result', result, 'Date', new Date().toISOString().slice(0, 10).replace(/-/g, '.'));
  const pgn = g.chess.pgn();
  const payload = {
    result, reason, pgn,
    white: { old: g.white.user.rating, new: g.white.user.rating + dw },
    black: { old: g.black.user.rating, new: g.black.user.rating + db_ },
  };
  broadcast(g, 'game:over', () => payload);
  userGame.delete(g.white.user.id);
  userGame.delete(g.black.user.id);
  games.delete(g.id);
  // запись в облачную базу — в фоне, чтобы игра не ждала сеть
  Promise.all([
    db.saveGame({ white_id: g.white.user.id, black_id: g.black.user.id, pgn, result, reason, minutes: g.minutes, white_delta: dw, black_delta: db_ }),
    db.changeRating(g.white.user.id, dw),
    db.changeRating(g.black.user.id, db_),
  ]).catch((e) => console.error('Не удалось сохранить партию в базу:', e.message));
}

function scheduleTimeout(g) {
  clearTimeout(g.timer);
  if (g.over || g.chess.history().length < 2) return;
  const side = g.chess.turn();
  const rem = Math.max(0, g.time[side]);
  g.timer = setTimeout(() => {
    if (g.over) return;
    commitClock(g);
    if (g.time[side] <= 0) finish(g, side === 'w' ? '0-1' : '1-0', 'timeout');
    else scheduleTimeout(g);
  }, rem);
}

async function startGame(a, b, minutes) {
  userGame.set(a.user.id, -1); userGame.set(b.user.id, -1);
  let ua, ub;
  try { [ua, ub] = await Promise.all([db.getUser(a.user.id), db.getUser(b.user.id)]); }   // свежие рейтинги
  catch (e) { console.error(e); userGame.delete(a.user.id); userGame.delete(b.user.id); return; }
  const pa = { socket: a.socket, user: ua }, pb = { socket: b.socket, user: ub };
  const [w, bl] = Math.random() < 0.5 ? [pa, pb] : [pb, pa];
  const now = Date.now();
  const g = {
    id: nextGameId++, chess: new Chess(), minutes, over: false, drawOffer: null, timer: null, lastTs: now,
    white: w, black: bl,
    time: { w: minutes * 60000, b: minutes * 60000 },
  };
  games.set(g.id, g);
  userGame.set(g.white.user.id, g.id);
  userGame.set(g.black.user.id, g.id);
  broadcast(g, 'game:start', (color) => snapshot(g, color, now));
}

io.on('connection', (socket) => {
  const user = socket.data.user;
  if (!user) { socket.emit('unauth'); socket.disconnect(true); return; }
  const uid = user.id;

  const gid = userGame.get(uid);
  if (gid && games.get(gid)) {
    const g = games.get(gid);
    const key = g.white.user.id === uid ? 'white' : 'black';
    g[key].socket = socket;
    socket.emit('game:start', snapshot(g, key === 'white' ? 'w' : 'b'));
  }

  socket.on('seek', (minutes) => {
    minutes = [1, 3, 5, 10].includes(minutes) ? minutes : 5;
    if (userGame.has(uid)) return;
    removeFromQueue(uid);
    const i = queue.findIndex((q) => q.minutes === minutes && q.user.id !== uid);
    if (i >= 0) {
      const [opp] = queue.splice(i, 1);
      startGame(opp, { socket, user }, minutes);
    } else {
      queue.push({ socket, user, minutes });
      socket.emit('seeking', minutes);
    }
  });

  socket.on('cancel', () => removeFromQueue(uid));
  socket.on('disconnect', () => removeFromQueue(uid));

  socket.on('game:timeout', (gameId) => {
    const g = games.get(gameId);
    if (!g || g.over) return;
    const side = g.white.user.id === uid ? 'w' : g.black.user.id === uid ? 'b' : null;
    if (!side || g.chess.history().length < 2) return;
    const now = Date.now();
    commitClock(g, now);
    for (const color of ['w', 'b']) {
      if (g.time[color] <= 0) {
        finish(g, color === 'w' ? '0-1' : '1-0', 'timeout');
        return;
      }
    }
    broadcast(g, 'game:state', (c) => snapshot(g, c, now));
    scheduleTimeout(g);
  });

  socket.on('move', ({ gameId, from, to, promotion } = {}) => {
    const g = games.get(gameId);
    if (!g || g.over) return;
    const side = g.white.user.id === uid ? 'w' : g.black.user.id === uid ? 'b' : null;
    if (!side || g.chess.turn() !== side) return;
    const n = g.chess.history().length;
    const now = Date.now();
    if (n >= 2) {
      commitClock(g, now);
      if (g.time[side] <= 0) return finish(g, side === 'w' ? '0-1' : '1-0', 'timeout');
    }
    try { g.chess.move({ from, to, promotion }); }
    catch { return socket.emit('game:state', snapshot(g, side, now)); }
    g.lastTs = now;
    g.drawOffer = null;
    broadcast(g, 'game:state', (c) => snapshot(g, c, now));
    if (g.chess.isGameOver()) {
      const c = g.chess;
      const result = c.isCheckmate() ? (c.turn() === 'w' ? '0-1' : '1-0') : '1/2-1/2';
      const reason = c.isCheckmate() ? 'checkmate' : c.isStalemate() ? 'stalemate'
        : c.isThreefoldRepetition() ? 'threefold' : c.isInsufficientMaterial() ? 'insufficient' : 'draw';
      finish(g, result, reason);
    } else scheduleTimeout(g);
  });

  const sideOf = (g) => (g.white.user.id === uid ? 'w' : g.black.user.id === uid ? 'b' : null);
  const oppSocket = (g, side) => (side === 'w' ? g.black.socket : g.white.socket);

  const offerOrAccept = (gameId, mustMatch) => {
    const g = games.get(gameId); if (!g || g.over) return;
    const side = sideOf(g); if (!side) return;
    const opp = side === 'w' ? 'b' : 'w';
    if (g.drawOffer === opp) return finish(g, '1/2-1/2', 'agreement');
    if (mustMatch) return;
    g.drawOffer = side;
    const s = oppSocket(g, side); if (s && s.connected) s.emit('draw:offered');
  };
  socket.on('draw:offer', (gameId) => offerOrAccept(gameId, false));
  socket.on('draw:accept', (gameId) => offerOrAccept(gameId, true));
  socket.on('draw:decline', (gameId) => {
    const g = games.get(gameId); if (!g || g.over) return;
    const side = sideOf(g); if (!side) return;
    if (g.drawOffer && g.drawOffer !== side) {
      g.drawOffer = null;
      const s = oppSocket(g, side); if (s && s.connected) s.emit('draw:declined');
    }
  });

  socket.on('chat', ({ gameId, text } = {}) => {
    const g = games.get(gameId); if (!g || g.over || !sideOf(g)) return;
    text = String(text || '').trim().slice(0, 200);
    if (!text) return;
    broadcast(g, 'chat', () => ({ name: user.username, text }));
  });

  socket.on('resign', (gameId) => {
    const g = games.get(gameId);
    if (!g || g.over) return;
    if (g.white.user.id === uid) finish(g, '0-1', 'resign');
    else if (g.black.user.id === uid) finish(g, '1-0', 'resign');
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log(`LarpChess: http://localhost:${PORT}`));
