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
  secret: 'change-this-secret',
  resave: false,
  saveUninitialized: false,
  cookie: { maxAge: 7 * 24 * 3600 * 1000 },
});
app.use(express.json());
app.use(sessionMw);
app.use(express.static(path.join(__dirname, 'public'), { setHeaders: (res) => res.set('Cache-Control', 'no-cache') }));

const getUser = (id) => db.prepare('SELECT id, username, rating FROM users WHERE id = ?').get(id);
const needAuth = (req, res, next) => (req.session.userId ? next() : res.status(401).json({ error: 'Не авторизован' }));

// ---------- REST API ----------
app.post('/api/register', (req, res) => {
  const { username, password } = req.body || {};
  if (!/^[A-Za-z0-9_]{3,20}$/.test(username || '')) return res.status(400).json({ error: 'Ник: 3–20 символов, латиница, цифры, _' });
  if (!password || password.length < 6) return res.status(400).json({ error: 'Пароль минимум 6 символов' });
  if (db.prepare('SELECT 1 FROM users WHERE username = ?').get(username)) return res.status(409).json({ error: 'Ник уже занят' });
  const info = db.prepare('INSERT INTO users (username, password_hash) VALUES (?, ?)').run(username, bcrypt.hashSync(password, 10));
  req.session.userId = Number(info.lastInsertRowid);
  res.json(getUser(req.session.userId));
});

app.post('/api/login', (req, res) => {
  const { username, password } = req.body || {};
  const u = db.prepare('SELECT * FROM users WHERE username = ?').get(username || '');
  if (!u || !bcrypt.compareSync(password || '', u.password_hash)) return res.status(401).json({ error: 'Неверный ник или пароль' });
  req.session.userId = u.id;
  res.json(getUser(u.id));
});

app.post('/api/logout', (req, res) => req.session.destroy(() => res.json({ ok: true })));

app.get('/api/me', needAuth, (req, res) => {
  const u = getUser(req.session.userId);
  u ? res.json(u) : res.status(401).json({ error: 'Не авторизован' });
});

const GAME_SELECT = `
  SELECT g.id, g.result, g.reason, g.minutes, g.created, g.white_delta, g.black_delta, g.white_id, g.black_id,
         w.username AS white, b.username AS black
  FROM games g JOIN users w ON w.id = g.white_id JOIN users b ON b.id = g.black_id`;

app.get('/api/games', needAuth, (req, res) => {
  const id = req.session.userId;
  res.json(db.prepare(GAME_SELECT + ' WHERE g.white_id = ? OR g.black_id = ? ORDER BY g.id DESC LIMIT 50').all(id, id));
});

app.get('/api/games/:id', needAuth, (req, res) => {
  const g = db.prepare(GAME_SELECT.replace('g.id,', 'g.id, g.pgn,') + ' WHERE g.id = ?').get(req.params.id);
  g ? res.json(g) : res.status(404).json({ error: 'Партия не найдена' });
});

app.get('/api/leaderboard', needAuth, (req, res) => {
  res.json(db.prepare('SELECT username, rating FROM users ORDER BY rating DESC LIMIT 20').all());
});

// ---------- Online games (Socket.IO) ----------
const io = new Server(server);
io.engine.use(sessionMw);

const queue = [];          // { socket, user, minutes }
const games = new Map();   // gameId -> game
const userGame = new Map();// userId -> gameId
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
  const db_ = -dw;
  g.chess.header('White', g.white.user.username, 'Black', g.black.user.username,
    'Result', result, 'Date', new Date().toISOString().slice(0, 10).replace(/-/g, '.'));
  const pgn = g.chess.pgn();
  db.prepare('INSERT INTO games (white_id, black_id, pgn, result, reason, minutes, white_delta, black_delta) VALUES (?,?,?,?,?,?,?,?)')
    .run(g.white.user.id, g.black.user.id, pgn, result, reason, g.minutes, dw, db_);
  db.prepare('UPDATE users SET rating = rating + ? WHERE id = ?').run(dw, g.white.user.id);
  db.prepare('UPDATE users SET rating = rating + ? WHERE id = ?').run(db_, g.black.user.id);
  const payload = {
    result, reason, pgn,
    white: { old: g.white.user.rating, new: g.white.user.rating + dw },
    black: { old: g.black.user.rating, new: g.black.user.rating + db_ },
  };
  broadcast(g, 'game:over', () => payload);
  userGame.delete(g.white.user.id);
  userGame.delete(g.black.user.id);
  games.delete(g.id);
}

function scheduleTimeout(g) {
  clearTimeout(g.timer);
  if (g.chess.history().length < 2) return;
  const side = g.chess.turn();
  g.timer = setTimeout(() => finish(g, side === 'w' ? '0-1' : '1-0', 'timeout'), Math.max(0, g.time[side]));
}

function startGame(a, b, minutes) {
  const flip = Math.random() < 0.5;
  const [w, bl] = flip ? [a, b] : [b, a];
  const g = {
    id: nextGameId++, chess: new Chess(), minutes, over: false, drawOffer: null, timer: null, lastTs: Date.now(),
    white: { socket: w.socket, user: getUser(w.user.id) },
    black: { socket: bl.socket, user: getUser(bl.user.id) },
    time: { w: minutes * 60000, b: minutes * 60000 },
  };
  games.set(g.id, g);
  userGame.set(g.white.user.id, g.id);
  userGame.set(g.black.user.id, g.id);
  broadcast(g, 'game:start', (color) => snapshot(g, color));
}

io.on('connection', (socket) => {
  const uid = socket.request.session && socket.request.session.userId;
  const user = uid && getUser(uid);
  if (!user) { socket.emit('unauth'); socket.disconnect(true); return; }

  // реконнект в активную партию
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
