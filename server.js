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
app.use(express.static(path.join(__dirname, 'public'), { setHeaders: (res) => res.set('Cache-Control', 'no-cache') }));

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
  const g = await db.getGame(Number(req.params.id));
  g ? res.json(g) : res.status(404).json({ error: 'Партия не найдена' });
}));

app.get('/api/leaderboard', needAuth, wrap(async (req, res) => res.json(await db.leaderboard())));

// Просмотр базы — только с этого же компьютера (http://localhost:3000/db.html)
const isLocal = (req) => ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress);
app.get('/api/db', wrap(async (req, res) => {
  if (!isLocal(req)) return res.status(403).json({ error: 'Доступно только с этого компьютера' });
  res.json(await db.dump());
}));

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

const queue = [];          // { socket, user, minutes }
const games = new Map();   // gameId -> game
const userGame = new Map();// userId -> gameId (-1 = игра создаётся)
let nextGameId = 1;

const removeFromQueue = (uid) => {
  for (let i = queue.length - 1; i >= 0; i--) if (queue[i].user.id === uid) queue.splice(i, 1);
};

function snapshot(g, color) {
  const hist = g.chess.history({ verbose: true });
  const last = hist[hist.length - 1];
  const time = { ...g.time };
  if (!g.over && hist.length >= 2) time[g.chess.turn()] -= Date.now() - g.lastTs;
  return {
    id: g.id, color, fen: g.chess.fen(), moves: hist.map((m) => m.san),
    lastMove: last ? { from: last.from, to: last.to } : null,
    turn: g.chess.turn(), time, minutes: g.minutes,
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
  const dbk = -dw;
  g.chess.header('White', g.white.user.username, 'Black', g.black.user.username,
    'WhiteElo', String(g.white.user.rating), 'BlackElo', String(g.black.user.rating),
    'Result', result, 'Date', new Date().toISOString().slice(0, 10).replace(/-/g, '.'));
  const pgn = g.chess.pgn();
  const payload = {
    result, reason, pgn,
    white: { old: g.white.user.rating, new: g.white.user.rating + dw },
    black: { old: g.black.user.rating, new: g.black.user.rating + dbk },
  };
  broadcast(g, 'game:over', () => payload);
  userGame.delete(g.white.user.id);
  userGame.delete(g.black.user.id);
  games.delete(g.id);
  // запись в облачную базу — в фоне, чтобы игра не ждала сеть
  Promise.all([
    db.saveGame({ white_id: g.white.user.id, black_id: g.black.user.id, pgn, result, reason, minutes: g.minutes, white_delta: dw, black_delta: dbk }),
    db.changeRating(g.white.user.id, dw),
    db.changeRating(g.black.user.id, dbk),
  ]).catch((e) => console.error('Не удалось сохранить партию в базу:', e.message));
}

function scheduleTimeout(g) {
  clearTimeout(g.timer);
  if (g.chess.history().length < 2) return;
  const side = g.chess.turn();
  g.timer = setTimeout(() => finish(g, side === 'w' ? '0-1' : '1-0', 'timeout'), Math.max(0, g.time[side]));
}

async function startGame(a, b, minutes) {
  userGame.set(a.user.id, -1); userGame.set(b.user.id, -1);
  let ua, ub;
  try { [ua, ub] = await Promise.all([db.getUser(a.user.id), db.getUser(b.user.id)]); }   // свежие рейтинги
  catch (e) { console.error(e); userGame.delete(a.user.id); userGame.delete(b.user.id); return; }
  const pa = { socket: a.socket, user: ua }, pb = { socket: b.socket, user: ub };
  const [w, bl] = Math.random() < 0.5 ? [pa, pb] : [pb, pa];
  const g = {
    id: nextGameId++, chess: new Chess(), minutes, over: false, drawOffer: null, timer: null, lastTs: Date.now(),
    white: w, black: bl, time: { w: minutes * 60000, b: minutes * 60000 },
  };
  games.set(g.id, g);
  userGame.set(g.white.user.id, g.id);
  userGame.set(g.black.user.id, g.id);
  broadcast(g, 'game:start', (color) => snapshot(g, color));
}

io.on('connection', (socket) => {
  const user = socket.data.user;
  if (!user) { socket.emit('unauth'); socket.disconnect(true); return; }
  const uid = user.id;

  // возвращение в активную партию после обновления страницы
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

  socket.on('move', ({ gameId, from, to, promotion } = {}) => {
    const g = games.get(gameId);
    if (!g || g.over) return;
    const side = g.white.user.id === uid ? 'w' : g.black.user.id === uid ? 'b' : null;
    if (!side || g.chess.turn() !== side) return;
    const n = g.chess.history().length;
    const now = Date.now();
    try { g.chess.move({ from, to, promotion }); }
    catch { return socket.emit('game:state', snapshot(g, side)); }
    if (n >= 2) {
      g.time[side] -= now - g.lastTs;
      if (g.time[side] <= 0) { g.chess.undo(); return finish(g, side === 'w' ? '0-1' : '1-0', 'timeout'); }
    }
    g.lastTs = now;
    g.drawOffer = null;
    broadcast(g, 'game:state', (c) => snapshot(g, c));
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

  // ничья: предложить / принять / отклонить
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

  // чат в партии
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
server.listen(PORT, () => console.log(`Chess: http://localhost:${PORT}`));
