import { Chess } from 'https://cdn.jsdelivr.net/npm/chess.js@1.0.0/+esm';

const $ = (s) => document.querySelector(s);
const api = async (url, method = 'GET', body) => {
  const r = await fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.error || 'Ошибка');
  return d;
};
const piece = (c, t) => `https://chessboardjs.com/img/chesspieces/wikipedia/${c}${t.toUpperCase()}.png`;
function showErr(msg) {
  let b = document.getElementById('errbar');
  if (!b) { b = document.createElement('div'); b.id = 'errbar'; document.body.appendChild(b); b.onclick = () => b.remove(); }
  b.textContent = 'Ошибка: ' + msg + ' (нажми, чтобы закрыть)';
}
window.addEventListener('error', (e) => showErr(e.message));
window.addEventListener('unhandledrejection', (e) => showErr((e.reason && e.reason.message) || e.reason));
const linesOf = (e) => String(e.data !== undefined ? e.data : e).split('\n').map((x) => x.trim()).filter(Boolean);
const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

/* ================= Звуки (синтез: стук дерева по доске) ================= */
let actx = null, master = null, muted = localStorage.getItem('mute') === '1';
function ctx() {
  if (!actx) {
    actx = new (window.AudioContext || window.webkitAudioContext)();
    master = actx.createGain(); master.gain.value = 0.9;
    const comp = actx.createDynamicsCompressor();
    master.connect(comp); comp.connect(actx.destination);
  }
  if (actx.state === 'suspended') actx.resume();
  return actx;
}
function knock(freq, dur, vol, delay = 0) {            // низкий «тук» корпуса доски
  const c = ctx(), t = c.currentTime + delay, o = c.createOscillator(), g = c.createGain();
  o.type = 'sine'; o.frequency.setValueAtTime(freq, t); o.frequency.exponentialRampToValueAtTime(freq * 0.55, t + dur);
  g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  o.connect(g); g.connect(master); o.start(t); o.stop(t + dur + 0.02);
}
function click(freq, dur, vol, delay = 0, q = 1) {     // щелчок дерева (фильтрованный шум)
  const c = ctx(), n = Math.floor(c.sampleRate * dur), buf = c.createBuffer(1, n, c.sampleRate), d = buf.getChannelData(0);
  for (let i = 0; i < n; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / n, 4);
  const s = c.createBufferSource(), f = c.createBiquadFilter(), g = c.createGain();
  s.buffer = buf; f.type = 'bandpass'; f.frequency.value = freq; f.Q.value = q; g.gain.value = vol;
  s.connect(f); f.connect(g); g.connect(master); s.start(c.currentTime + delay);
}
function tone(freq, dur, vol = 0.15, delay = 0, type = 'sine') {
  const c = ctx(), t = c.currentTime + delay, o = c.createOscillator(), g = c.createGain();
  o.type = type; o.frequency.value = freq;
  g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  o.connect(g); g.connect(master); o.start(t); o.stop(t + dur + 0.02);
}
const wood = (v = 1, delay = 0) => {                   // один «удар фигуры о доску»
  const r = 0.92 + Math.random() * 0.16;
  click(2200 * r, 0.05, 1.6 * v, delay, 0.9); click(900 * r, 0.07, 1.1 * v, delay, 0.7); knock(170 * r, 0.11, 0.9 * v, delay);
};
const safe = (f) => (...a) => { if (muted) return; try { f(...a); } catch {} };
const sound = {
  move: safe(() => wood(0.8)),
  capture: safe(() => { wood(1.25); wood(0.7, 0.045); }),
  castle: safe(() => { wood(0.8); wood(0.8, 0.14); }),
  promote: safe(() => { wood(0.9); tone(660, 0.1, 0.12, 0.05); tone(990, 0.16, 0.12, 0.13); }),
  check: safe(() => { wood(1); tone(880, 0.14, 0.12, 0.08); }),
  start: safe(() => { tone(440, 0.1); tone(660, 0.18, 0.15, 0.1); }),
  end: safe(() => { tone(440, 0.2); tone(330, 0.2, 0.15, 0.2); tone(220, 0.4, 0.15, 0.4); }),
  msg: safe(() => tone(820, 0.06)),
};
const moveSound = (san) => (/[+#]/.test(san) ? sound.check() : /^O-O/.test(san) ? sound.castle()
  : san.includes('x') ? sound.capture() : san.includes('=') ? sound.promote() : sound.move());
const muteBtn = $('#mute');
const paintMute = () => (muteBtn.textContent = muted ? '🔇 Звук выкл' : '🔊 Звук');
muteBtn.onclick = () => { muted = !muted; localStorage.setItem('mute', muted ? '1' : '0'); paintMute(); };
paintMute();

/* ================= Доска (клики, drag&drop, выбор фигуры при превращении) ================= */
class Board {
  constructor(el, onMove) {
    this.el = el; this.onMove = onMove;
    this.fen = START; this.orient = 'w'; this.last = null; this.hint = null;
    this.sel = null; this.targets = []; this.enabled = false; this.myColor = null; this.promo = null;
    el.classList.add('board');
    el.addEventListener('pointerdown', (e) => this.down(e));
    el.addEventListener('click', (e) => {
      const p = e.target.closest('.pp');
      if (p && this.promo) {
        const pr = this.promo; this.promo = null; this.render();
        this.onMove({ from: pr.from, to: pr.to, promotion: p.dataset.p });
      }
    });
    this.render();
  }
  set(o) {
    const { animate, ...rest } = o;
    const fenChanged = rest.fen !== undefined && rest.fen !== this.fen;
    Object.assign(this, rest); this.sel = null; this.targets = []; this.promo = null; this.render();
    if (fenChanged && this.last) {
      const k = this.last.from + this.last.to;
      if (this.skipNext === k) this.skipNext = null;             // свой ход, сделанный перетаскиванием — без анимации
      else if (animate) this.slide(this.last.from, this.last.to);
      else this.skipNext = null;
    }
  }
  slide(from, to) {
    const list = [[from, to]], p = new Chess(this.fen).get(to);
    if (p && p.type === 'k' && Math.abs(from.charCodeAt(0) - to.charCodeAt(0)) === 2) {     // рокировка: едет и ладья
      const r = from[1];
      list.push(to[0] === 'g' ? ['h' + r, 'f' + r] : ['a' + r, 'd' + r]);
    }
    for (const [f, t] of list) {
      const img = this.el.querySelector(`[data-sq="${t}"] img`), fromEl = this.el.querySelector(`[data-sq="${f}"]`);
      if (!img || !fromEl) continue;
      const a = fromEl.getBoundingClientRect(), b = img.parentElement.getBoundingClientRect();
      img.style.transition = 'none'; img.style.zIndex = 20;
      img.style.transform = `translate(${a.left - b.left}px, ${a.top - b.top}px)`;
      img.getBoundingClientRect();
      img.style.transition = 'transform .2s cubic-bezier(.3,.7,.4,1)'; img.style.transform = 'translate(0,0)';
    }
  }
  sqAt(x, y) {
    const s = document.elementFromPoint(x, y)?.closest('.sq');
    return s && this.el.contains(s) ? s.dataset.sq : null;
  }
  clear() { this.sel = null; this.targets = []; this.render(); }
  tryMove(to, dragged) {
    const t = this.targets.find((m) => m.to === to);
    if (!t) return this.clear();
    if (t.promotion) { this.promo = { from: t.from, to: t.to, color: this.myColor }; this.sel = null; this.targets = []; return this.render(); }
    if (dragged) this.skipNext = t.from + t.to;
    this.clear();
    this.onMove({ from: t.from, to: t.to });
  }
  down(e) {
    if (!this.enabled || e.button > 0) return;
    if (this.promo) { if (!e.target.closest('.pp')) { this.promo = null; this.render(); } return; }
    const sq = this.sqAt(e.clientX, e.clientY); if (!sq) return;
    const ch = new Chess(this.fen), p = ch.get(sq);
    const own = !!p && p.color === ch.turn() && p.color === this.myColor;
    const prevSel = this.sel;
    if (own) { this.sel = sq; this.targets = ch.moves({ square: sq, verbose: true }); this.render(); }
    const start = { x: e.clientX, y: e.clientY }, size = this.el.clientWidth / 8;
    let moved = false, ghost = null;
    const mv = (ev) => {
      if (!own) return;
      if (!moved && Math.hypot(ev.clientX - start.x, ev.clientY - start.y) > 6) {
        moved = true;
        const img = this.el.querySelector(`[data-sq="${sq}"] img`);
        if (img) {
          ghost = img.cloneNode(); ghost.className = 'ghost';
          ghost.style.width = ghost.style.height = size + 'px';
          document.body.appendChild(ghost); img.style.opacity = 0.3;
        }
      }
      if (ghost) { ghost.style.left = ev.clientX - size / 2 + 'px'; ghost.style.top = ev.clientY - size / 2 + 'px'; }
    };
    const up = (ev) => {
      window.removeEventListener('pointermove', mv);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      if (ghost) ghost.remove();
      const to = this.sqAt(ev.clientX, ev.clientY);
      if (moved) { to && to !== sq ? this.tryMove(to, true) : this.render(); }
      else if (own) { if (prevSel === sq) this.clear(); }          // повторный клик по выбранной — снять выбор
      else if (this.sel && to) this.tryMove(to);                   // клик по клетке назначения
    };
    window.addEventListener('pointermove', mv);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
    e.preventDefault();
  }
  render() {
    const ch = new Chess(this.fen), b = ch.board(), inCheck = ch.isCheck();
    let html = '';
    for (let i = 0; i < 8; i++) for (let j = 0; j < 8; j++) {
      const r = this.orient === 'w' ? i : 7 - i, f = this.orient === 'w' ? j : 7 - j;
      const sq = 'abcdefgh'[f] + (8 - r), p = b[r][f];
      const cls = ['sq', (r + f) % 2 === 0 ? 'l' : 'd'];
      if (this.last && (this.last.from === sq || this.last.to === sq)) cls.push('last');
      if (this.hint && (this.hint.from === sq || this.hint.to === sq)) cls.push('hint');
      if (this.sel === sq) cls.push('sel');
      if (inCheck && p && p.type === 'k' && p.color === ch.turn()) cls.push('chk');
      let inner = '';
      if (j === 0) inner += `<span class="co r">${8 - r}</span>`;
      if (i === 7) inner += `<span class="co f">${'abcdefgh'[f]}</span>`;
      if (p) inner += `<img src="${piece(p.color, p.type)}" alt="" draggable="false">`;
      if (this.targets.some((m) => m.to === sq)) inner += p ? '<span class="ring"></span>' : '<span class="dot"></span>';
      html += `<div class="${cls.join(' ')}" data-sq="${sq}">${inner}</div>`;
    }
    if (this.promo) {
      html += '<div class="promo">' + ['q', 'r', 'b', 'n'].map((t) =>
        `<div class="pp" data-p="${t}"><img src="${piece(this.promo.color, t)}" alt="" draggable="false"></div>`).join('') + '</div>';
    }
    this.el.innerHTML = html;
  }
}

/* ================= Навигация / авторизация ================= */
let me = null, socket = null, current = 'play';

function show(view) {
  current = view;
  document.querySelectorAll('main section').forEach((s) => s.classList.toggle('hidden', s.id !== 'v-' + view));
  document.querySelectorAll('.nav').forEach((b) => b.classList.toggle('active', b.dataset.view === view));
  if (view === 'history') loadHistory();
  if (view === 'board') loadLb();
}
document.querySelectorAll('.nav').forEach((b) => b.addEventListener('click', () => show(b.dataset.view)));

function showAuth() { $('#app').classList.add('hidden'); $('#auth').classList.remove('hidden'); }
function showApp(user) {
  me = user;
  $('#auth').classList.add('hidden'); $('#app').classList.remove('hidden');
  $('#who').textContent = `${me.username} · ${me.rating}`;
  connectSocket();
  show('play');
}
async function authDo(path) {
  try { showApp(await api('/api/' + path, 'POST', { username: $('#a-user').value.trim(), password: $('#a-pass').value })); }
  catch (e) { $('#a-err').textContent = e.message; }
}
$('#a-login').onclick = () => authDo('login');
$('#a-reg').onclick = () => authDo('register');
$('#a-pass').addEventListener('keydown', (e) => e.key === 'Enter' && authDo('login'));
$('#logout').onclick = async () => { await api('/api/logout', 'POST'); location.reload(); };

/* ================= Игра: общее ================= */
let mode = null; // 'online' | 'bot'
let game = null, botGame = null, lastPgn = null;
const pb = new Board($('#play-board'), (mv) => {
  if (mode === 'bot') humanBotMove(mv);
  else if (mode === 'online' && game && !game.over) socket.emit('move', { gameId: game.id, ...mv });
});
const REASONS = { checkmate: 'мат', timeout: 'время вышло', resign: 'сдача', stalemate: 'пат', threefold: 'троекратное повторение', insufficient: 'недостаточно материала', draw: 'ничья', agreement: 'по соглашению' };

function enterGameUI(isBot) {
  mode = isBot ? 'bot' : 'online';
  $('#lobby').classList.add('hidden'); $('#ingame').classList.remove('hidden');
  $('#resign').classList.remove('hidden'); $('#result').classList.add('hidden');
  $('#newgame').classList.add('hidden'); $('#goanalyze').classList.add('hidden');
  $('#draw').classList.toggle('hidden', isBot); $('#draw').disabled = false; $('#draw').textContent = '🤝 Ничья';
  $('#draw-box').classList.add('hidden');
  $('#chat').classList.toggle('hidden', isBot); $('#chat-log').innerHTML = '';
  ['#top-clock', '#bot-clock'].forEach((s) => { $(s).textContent = '--:--'; $(s).classList.remove('active'); });
  sound.start();
}
function showResult(txt, sub, pgn) {
  $('#result').innerHTML = `${txt}<br><span class="muted">${sub}</span>`;
  $('#result').classList.remove('hidden'); $('#resign').classList.add('hidden'); $('#draw').classList.add('hidden');
  $('#draw-box').classList.add('hidden'); $('#newgame').classList.remove('hidden');
  lastPgn = pgn || null; $('#goanalyze').classList.toggle('hidden', !pgn);
  sound.end();
}
function setMoves(sans) {
  let h = '';
  sans.forEach((m, i) => { if (i % 2 === 0) h += `<div class="n">${i / 2 + 1}.</div>`; h += `<div class="mv">${m}</div>`; });
  $('#moves').innerHTML = h; $('#moves').scrollTop = 1e6;
}
$('#goanalyze').onclick = () => { $('#pgn-in').value = lastPgn; show('analysis'); runAnalysis(); };

/* ---------- Онлайн ---------- */
function connectSocket() {
  if (socket) socket.disconnect();
  socket = io();
  socket.on('unauth', showAuth);
  socket.on('seeking', (m) => { $('#seek-status').textContent = `Ищем соперника (${m} мин)…`; $('#cancel').classList.remove('hidden'); });
  socket.on('game:start', (s) => {
    botGame = null; game = { ...s, over: false };
    enterGameUI(false);
    pb.myColor = s.color;
    applyState(s);
  });
  socket.on('game:state', (s) => applyState(s));
  socket.on('game:over', (r) => {
    if (!game) return;
    game.over = true; pb.enabled = false; pb.render();
    const myWin = (r.result === '1-0' && game.color === 'w') || (r.result === '0-1' && game.color === 'b');
    const txt = r.result === '1/2-1/2' ? 'Ничья' : myWin ? 'Вы победили!' : 'Вы проиграли';
    const mine = game.color === 'w' ? r.white : r.black, d = mine.new - mine.old;
    showResult(`${txt} — ${REASONS[r.reason] || r.reason}`, `Рейтинг: ${mine.old} → ${mine.new} (${d >= 0 ? '+' : ''}${d})`, r.pgn);
    me.rating = mine.new; $('#who').textContent = `${me.username} · ${me.rating}`;
  });
  socket.on('draw:offered', () => { $('#draw-box').classList.remove('hidden'); sound.msg(); addChat(null, 'Соперник предлагает ничью', true); });
  socket.on('draw:declined', () => { $('#draw').disabled = false; $('#draw').textContent = '🤝 Ничья'; addChat(null, 'Соперник отклонил ничью', true); });
  socket.on('chat', (m) => { addChat(m.name, m.text); if (m.name !== me.username) sound.msg(); });
}

function applyState(s) {
  const prevLen = game && game.moves ? game.moves.length : 0;
  game = { ...game, ...s, recvAt: Date.now() };
  pb.set({ fen: s.fen, orient: game.color, last: s.lastMove, enabled: !game.over && s.turn === game.color, animate: s.moves.length === prevLen + 1 });
  const opp = game.color === 'w' ? s.black : s.white, mine = game.color === 'w' ? s.white : s.black;
  $('#top-name').textContent = `${opp.username} (${opp.rating})`;
  $('#bot-name').textContent = `${mine.username} (${mine.rating})`;
  setMoves(s.moves);
  if (s.moves.length > prevLen) moveSound(s.moves[s.moves.length - 1]);
  $('#draw-box').classList.add('hidden'); $('#draw').disabled = false; $('#draw').textContent = '🤝 Ничья';
}

const fmt = (ms) => { const s = Math.ceil(Math.max(0, ms) / 1000); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); };
setInterval(() => {
  if (mode !== 'online' || !game) return;
  const t = { ...game.time }, runningClock = !game.over && game.moves.length >= 2;
  if (runningClock) t[game.turn] -= Date.now() - game.recvAt;
  const opp = game.color === 'w' ? 'b' : 'w';
  $('#top-clock').textContent = fmt(t[opp]); $('#bot-clock').textContent = fmt(t[game.color]);
  $('#top-clock').classList.toggle('active', runningClock && game.turn === opp);
  $('#bot-clock').classList.toggle('active', runningClock && game.turn === game.color);
}, 200);

document.querySelectorAll('.tc').forEach((b) => b.onclick = () => {
  document.querySelectorAll('.tc').forEach((x) => x.classList.toggle('on', x === b));
  socket.emit('seek', +b.dataset.m);
});
$('#cancel').onclick = () => {
  socket.emit('cancel'); $('#cancel').classList.add('hidden');
  document.querySelectorAll('.tc').forEach((x) => x.classList.remove('on'));
  $('#seek-status').textContent = 'Поиск отменён.';
};

$('#draw').onclick = () => {
  if (mode !== 'online' || !game || game.over) return;
  socket.emit('draw:offer', game.id);
  $('#draw').disabled = true; $('#draw').textContent = 'Предложено…';
  addChat(null, 'Вы предложили ничью', true);
};
$('#draw-acc').onclick = () => { socket.emit('draw:accept', game.id); $('#draw-box').classList.add('hidden'); };
$('#draw-dec').onclick = () => { socket.emit('draw:decline', game.id); $('#draw-box').classList.add('hidden'); };

function addChat(name, text, sys) {
  const log = $('#chat-log'), d = document.createElement('div');
  if (sys) { d.className = 'muted'; d.textContent = text; }
  else { const b = document.createElement('b'); b.textContent = name + ': '; d.append(b, document.createTextNode(text)); }
  log.append(d); log.scrollTop = 1e6;
}
function sendChat() {
  const t = $('#chat-in').value.trim();
  if (!t || !game || game.over) return;
  socket.emit('chat', { gameId: game.id, text: t }); $('#chat-in').value = '';
}
$('#chat-send').onclick = sendChat;
$('#chat-in').addEventListener('keydown', (e) => e.key === 'Enter' && sendChat());

$('#resign').onclick = () => {
  if (!confirm('Сдаться?')) return;
  if (mode === 'bot' && botGame && !botGame.over) endBot({ result: botGame.color === 'w' ? '0-1' : '1-0', reason: 'resign' });
  else if (mode === 'online' && game) socket.emit('resign', game.id);
};
$('#newgame').onclick = () => {
  mode = null; game = null; botGame = null;
  pb.set({ fen: START, orient: 'w', last: null, enabled: false, myColor: null });
  $('#ingame').classList.add('hidden'); $('#lobby').classList.remove('hidden'); $('#cancel').classList.add('hidden');
  document.querySelectorAll('.tc').forEach((x) => x.classList.remove('on'));
  $('#seek-status').textContent = 'Выбери контроль времени — найдём соперника.';
  ['#top-clock', '#bot-clock'].forEach((s) => { $(s).textContent = '--:--'; $(s).classList.remove('active'); });
  $('#top-name').textContent = 'Соперник'; $('#bot-name').textContent = 'Вы'; setMoves([]);
};

/* ---------- Игра с ботом (Stockfish в браузере) ---------- */
const BOTS = [
  { n: 'Миша', e: 250, a: '🐣' }, { n: 'Соня', e: 400, a: '🐥' }, { n: 'Тимур', e: 550, a: '🐰' },
  { n: 'Алина', e: 700, a: '🐱' }, { n: 'Дима', e: 850, a: '🐶' }, { n: 'Катя', e: 1000, a: '🦊' },
  { n: 'Артём', e: 1100, a: '🐼' }, { n: 'Лена', e: 1200, a: '🦉' }, { n: 'Макс', e: 1300, a: '🐯' },
  { n: 'Ольга', e: 1400, a: '🦁' }, { n: 'Сергей', e: 1500, a: '🐺' }, { n: 'Ирина', e: 1600, a: '🦅' },
  { n: 'Антон', e: 1700, a: '🐻' }, { n: 'Вера', e: 1800, a: '🦈' }, { n: 'Павел', e: 1900, a: '🐉' },
  { n: 'Нина', e: 2000, a: '🦄' }, { n: 'Глеб', e: 2100, a: '🦂' }, { n: 'Марк', e: 2200, a: '🎩' },
  { n: 'Аня', e: 2300, a: '🧠' }, { n: 'Роман', e: 2400, a: '🔥' }, { n: 'Элина', e: 2500, a: '⚡' },
  { n: 'Лев', e: 2600, a: '👑' }, { n: 'Виктор', e: 2750, a: '🤖' }, { n: 'Магистр', e: 2900, a: '🧙' },
  { n: 'Stockfish', e: 3200, a: '💀' },
];
let botIdx = 10;
// Рейтинг примерный: сила регулируется уровнем Skill, глубиной поиска и шансом случайного хода
function botParams(e) {
  const skill = e < 700 ? 0 : Math.min(20, Math.round(((e - 700) / 2300) * 20));
  const depth = e < 500 ? 1 : e < 900 ? 2 : e < 1300 ? 3 : e < 1600 ? 5 : e < 1900 ? 7 : e < 2200 ? 9 : e < 2500 ? 11 : 0;
  const ms = Math.min(1500, 400 + Math.max(0, e - 2500) * 1.5);
  const randP = Math.max(0, Math.min(0.5, ((1400 - e) / 1400) * 0.55));
  return { skill, depth, ms, randP };
}
const botGrid = $('#bot-grid');
const updateBotLabel = () => { const b = BOTS[botIdx]; $('#bot-sel').textContent = `Выбран: ${b.a} ${b.n} (≈${b.e})`; };
BOTS.forEach((b, i) => {
  const d = document.createElement('button');
  d.className = 'bot' + (i === botIdx ? ' on' : '');
  d.innerHTML = `<span class="av">${b.a}</span><b>${b.e}</b><small>${b.n}</small>`;
  d.onclick = () => { botIdx = i; botGrid.querySelectorAll('.bot').forEach((x, j) => x.classList.toggle('on', j === i)); updateBotLabel(); };
  botGrid.appendChild(d);
});
updateBotLabel();
setTimeout(() => botGrid.querySelector('.bot.on')?.scrollIntoView({ block: 'center' }), 0);

let botEngine = null, botSearching = false, ignoreNext = 0;
function botSearch(fen, P) {
  return new Promise((res) => {
    if (botSearching) { ignoreNext++; botEngine.postMessage('stop'); }
    botSearching = true;
    botEngine.onmessage = (e) => {
      for (const l of linesOf(e)) {
        const m = l.match(/^bestmove\s+(\S+)/); if (!m) continue;
        if (ignoreNext > 0) { ignoreNext--; continue; }
        botSearching = false; res(m[1]);
      }
    };
    botEngine.postMessage('position fen ' + fen);
    botEngine.postMessage(P.depth ? 'go depth ' + P.depth : 'go movetime ' + P.ms);
  });
}
$('#play-bot').onclick = async () => {
  const btn = $('#play-bot'); btn.disabled = true; btn.textContent = 'Загружаю Stockfish…';
  try {
    if (!botEngine) botEngine = await createEngine();
  } catch (e) { alert('Не удалось загрузить Stockfish (нужен интернет): ' + e.message); btn.disabled = false; btn.textContent = 'Играть'; return; }
  btn.disabled = false; btn.textContent = 'Играть';
  socket.emit('cancel');
  const bot = BOTS[botIdx], P = botParams(bot.e);
  botEngine.postMessage('setoption name Skill Level value ' + P.skill);
  let color = $('#bot-color').value; if (color === 'r') color = Math.random() < 0.5 ? 'w' : 'b';
  game = null;
  botGame = { chess: new Chess(), color, over: false, thinking: false, bot, P };
  enterGameUI(true);
  pb.myColor = color;
  $('#top-name').textContent = `${bot.a} ${bot.n} (${bot.e})`;
  $('#bot-name').textContent = `${me.username} (${me.rating})`;
  renderBot();
  if (botGame.chess.turn() !== color) botThink();
};

function renderBot() {
  const b = botGame, h = b.chess.history({ verbose: true }), last = h[h.length - 1];
  pb.set({ fen: b.chess.fen(), orient: b.color, last: last ? { from: last.from, to: last.to } : null,
    enabled: !b.over && !b.thinking && b.chess.turn() === b.color, animate: true });
  setMoves(h.map((m) => m.san));
}
function botResult(c) {
  const result = c.isCheckmate() ? (c.turn() === 'w' ? '0-1' : '1-0') : '1/2-1/2';
  const reason = c.isCheckmate() ? 'checkmate' : c.isStalemate() ? 'stalemate' : c.isThreefoldRepetition() ? 'threefold' : c.isInsufficientMaterial() ? 'insufficient' : 'draw';
  return { result, reason };
}
function humanBotMove(mv) {
  const b = botGame;
  if (!b || b.over || b.thinking || b.chess.turn() !== b.color) return;
  try { b.chess.move(mv); } catch { return renderBot(); }
  afterBotMove();
}
function afterBotMove() {
  const b = botGame, h = b.chess.history({ verbose: true });
  moveSound(h[h.length - 1].san);
  renderBot();
  if (b.chess.isGameOver()) return endBot(botResult(b.chess));
  if (b.chess.turn() !== b.color) botThink();
}
async function botThink() {
  const b = botGame; b.thinking = true; renderBot();
  const t0 = Date.now();
  let from, to, promotion;
  if (Math.random() < b.P.randP) {                    // слабые боты иногда ходят случайно
    const L = b.chess.moves({ verbose: true }), m = L[Math.floor(Math.random() * L.length)];
    ({ from, to, promotion } = m);
  } else {
    const bm = await botSearch(b.chess.fen(), b.P);
    from = bm.slice(0, 2); to = bm.slice(2, 4); promotion = bm[4];
  }
  await new Promise((r) => setTimeout(r, Math.max(0, 500 - (Date.now() - t0))));
  if (botGame !== b || b.over) return;
  b.thinking = false;
  try { b.chess.move({ from, to, promotion }); } catch { return renderBot(); }
  afterBotMove();
}
function endBot({ result, reason }) {
  const b = botGame; b.over = true; b.thinking = false;
  pb.enabled = false; pb.render();
  const bn = `${b.bot.n} (${b.bot.e})`, white = b.color === 'w' ? me.username : bn, black = b.color === 'w' ? bn : me.username;
  b.chess.header('White', white, 'Black', black, 'Result', result, 'Date', new Date().toISOString().slice(0, 10).replace(/-/g, '.'));
  const win = (result === '1-0' && b.color === 'w') || (result === '0-1' && b.color === 'b');
  showResult(`${result === '1/2-1/2' ? 'Ничья' : win ? 'Вы победили!' : 'Вы проиграли'} — ${REASONS[reason]}`, `Соперник: ${b.bot.a} ${b.bot.n} (≈${b.bot.e})`, b.chess.pgn());
}

/* ================= История и рейтинг ================= */
async function loadHistory() {
  const list = await api('/api/games');
  $('#hist-list').innerHTML = list.length ? '' : '<div class="muted">Пока нет партий. Сыграй первую!</div>';
  for (const g of list) {
    const d = document.createElement('div'); d.className = 'item';
    const date = new Date(g.created + 'Z').toLocaleString('ru-RU');
    d.innerHTML = `<div><b>${g.white}</b> vs <b>${g.black}</b> · ${g.result}<div class="muted">${g.minutes} мин · ${REASONS[g.reason] || g.reason} · ${date}</div></div><button class="green">Анализ</button>`;
    d.querySelector('button').onclick = async () => {
      const full = await api('/api/games/' + g.id);
      show('analysis'); $('#pgn-in').value = full.pgn; runAnalysis();
    };
    $('#hist-list').appendChild(d);
  }
}
async function loadLb() {
  const list = await api('/api/leaderboard');
  $('#lb').innerHTML = list.map((u, i) => `<div class="item"><span>${i + 1}. <b>${u.username}</b></span><span>${u.rating}</span></div>`).join('');
}

/* ================= Анализ (Stockfish в браузере) ================= */
const SF_URL = 'https://cdnjs.cloudflare.com/ajax/libs/stockfish.js/10.0.2/stockfish.js';
const DEPTH = 12;
const ab = new Board($('#an-board'));
let engine = null, an = { fens: [], uci: [], sans: [], evals: [], best: [], cls: [], idx: 0 };
let running = false;

async function createEngine() {
  const r = await fetch(SF_URL);
  if (!r.ok) throw new Error('не удалось скачать движок (HTTP ' + r.status + ')');
  const code = await r.text();
  const w = new Worker(URL.createObjectURL(new Blob([code], { type: 'text/javascript' })));
  await new Promise((res, rej) => {
    const timer = setTimeout(() => rej(new Error('движок не ответил за 20 секунд')), 20000);
    w.onerror = (e) => { clearTimeout(timer); rej(new Error(e.message || 'ошибка запуска движка')); };
    w.onmessage = (e) => { if (linesOf(e).some((l) => l.includes('uciok'))) { clearTimeout(timer); res(); } };
    w.postMessage('uci');
  });
  w.onerror = null;
  w.postMessage('isready');
  return w;
}
async function initEngine() { if (!engine) engine = await createEngine(); }

function evalFen(fen) {
  const c = new Chess(fen);
  if (c.isGameOver()) return Promise.resolve({ cp: c.isCheckmate() ? (c.turn() === 'w' ? -10000 : 10000) : 0, best: null });
  return new Promise((res) => {
    let cp = 0;
    engine.onmessage = (e) => {
      for (const l of linesOf(e)) {
        if (l.startsWith('info') && l.includes(' score ')) {
          const m = l.match(/score (cp|mate) (-?\d+)/);
          if (m) { let v = +m[2]; if (m[1] === 'mate') v = v > 0 ? 10000 - v : -10000 - v; cp = c.turn() === 'w' ? v : -v; }
        } else if (l.startsWith('bestmove')) res({ cp, best: l.split(' ')[1] });
      }
    };
    engine.postMessage('position fen ' + fen);
    engine.postMessage('go depth ' + DEPTH);
  });
}

const wp = (cp) => 50 + 50 * (2 / (1 + Math.exp(-0.00368208 * cp)) - 1);
const SYM = { best: '', good: '', inacc: '?!', mistake: '?', blunder: '??' };

function parsePgn(pgn) {
  const c = new Chess();
  try { c.loadPgn(pgn); } catch { return false; }
  const h = c.history({ verbose: true });
  if (!h.length) return false;
  an = {
    fens: [h[0].before, ...h.map((m) => m.after)], sans: h.map((m) => m.san),
    uci: h.map((m) => m.from + m.to + (m.promotion || '')), moves: h.map((m) => ({ from: m.from, to: m.to })),
    evals: [], best: [], cls: [], idx: 0,
  };
  return true;
}

async function runAnalysis() {
  if (running) return;
  if (!parsePgn($('#pgn-in').value.trim())) { alert('Не удалось прочитать PGN'); return; }
  running = true; $('#an-run').disabled = true; $('#acc').innerHTML = '';
  renderAnMoves(); goTo(0);
  try {
    $('#an-prog').textContent = 'Загружаю Stockfish…';
    await initEngine();
    for (let i = 0; i < an.fens.length; i++) {
      $('#an-prog').textContent = `Анализ позиции ${i + 1} / ${an.fens.length}…`;
      const r = await evalFen(an.fens[i]);
      an.evals[i] = r.cp; an.best[i] = r.best;
      if (i > 0) classify(i - 1);
      drawGraph(); renderAnMoves();
      if (i === an.idx) goTo(i);
    }
    $('#an-prog').textContent = 'Готово ✔';
    showAccuracy();
  } catch (e) {
    $('#an-prog').textContent = 'Ошибка движка: ' + e.message + ' (нужен интернет для загрузки Stockfish с CDN)';
  }
  running = false; $('#an-run').disabled = false; goTo(an.idx);
}

function classify(i) {
  const side = an.fens[i].split(' ')[1];
  const wb = wp(an.evals[i]), wa = wp(an.evals[i + 1]);
  const loss = Math.max(0, side === 'w' ? wb - wa : wa - wb);
  an.cls[i] = { side, loss, k: (an.uci[i] === an.best[i] || loss < 2) ? 'best' : loss < 10 ? 'good' : loss < 20 ? 'inacc' : loss < 30 ? 'mistake' : 'blunder' };
}

function showAccuracy() {
  const acc = { w: [], b: [] };
  an.cls.forEach((c) => acc[c.side].push(Math.max(0, Math.min(100, 103.1668 * Math.exp(-0.04354 * c.loss) - 3.1669))));
  const avg = (a) => (a.length ? (a.reduce((x, y) => x + y, 0) / a.length).toFixed(1) : '—');
  const cnt = (s, k) => an.cls.filter((c) => c.side === s && c.k === k).length;
  const line = (s, n) => `<div>${n}: ${avg(acc[s])}%<div class="muted">?! ${cnt(s, 'inacc')} · ? ${cnt(s, 'mistake')} · ?? ${cnt(s, 'blunder')}</div></div>`;
  $('#acc').innerHTML = line('w', '⚪ Белые') + line('b', '⚫ Чёрные');
}

function renderAnMoves() {
  let h = '';
  an.sans.forEach((m, i) => {
    if (i % 2 === 0) h += `<div class="n">${i / 2 + 1}.</div>`;
    const c = an.cls[i];
    h += `<div class="mv ${c ? c.k : ''} ${an.idx === i + 1 ? 'active' : ''}" data-i="${i + 1}">${m}${c ? SYM[c.k] : ''}</div>`;
  });
  $('#an-moves').innerHTML = h;
}
$('#an-moves').addEventListener('click', (e) => { const m = e.target.closest('.mv'); if (m) goTo(+m.dataset.i); });

function drawGraph() {
  const n = an.fens.length - 1; if (n < 1) return;
  const pts = an.evals.map((cp, i) => `${(i / n) * 400},${80 - (wp(cp) / 100) * 80}`);
  const last = an.evals.length - 1;
  $('#graph').innerHTML =
    `<polygon points="0,80 ${pts.join(' ')} ${(last / n) * 400},80" fill="#fff"/>` +
    `<line x1="0" y1="40" x2="400" y2="40" stroke="#888" stroke-width=".5"/>` +
    `<line x1="${(an.idx / n) * 400}" y1="0" x2="${(an.idx / n) * 400}" y2="80" stroke="#81b64c" stroke-width="2"/>`;
}
$('#graph').addEventListener('click', (e) => {
  const r = e.currentTarget.getBoundingClientRect();
  goTo(Math.round(((e.clientX - r.left) / r.width) * (an.fens.length - 1)));
});

function goTo(k) {
  if (!an.fens.length) return;
  const prev = an.idx;
  an.idx = Math.max(0, Math.min(an.fens.length - 1, k));
  const i = an.idx;
  if (i !== prev && i > 0) moveSound(an.sans[i - 1]);
  ab.set({
    animate: i === prev + 1,
    fen: an.fens[i], orient: 'w', last: i > 0 ? an.moves[i - 1] : null,
    hint: an.best[i] ? { from: an.best[i].slice(0, 2), to: an.best[i].slice(2, 4) } : null,
  });
  const cp = an.evals[i];
  if (cp !== undefined) {
    $('#evalfill').style.height = wp(cp) + '%';
    $('#evaltext').textContent = Math.abs(cp) > 9000 ? `Мат (${cp > 0 ? 'белые' : 'чёрные'})` : (cp / 100 > 0 ? '+' : '') + (cp / 100).toFixed(2);
  } else { $('#evalfill').style.height = '50%'; $('#evaltext').textContent = ''; }
  renderAnMoves(); drawGraph();
}
$('#an-first').onclick = () => goTo(0);
$('#an-prev').onclick = () => goTo(an.idx - 1);
$('#an-next').onclick = () => goTo(an.idx + 1);
$('#an-last').onclick = () => goTo(an.fens.length);
$('#an-run').onclick = runAnalysis;
document.addEventListener('keydown', (e) => {
  if (current !== 'analysis' || e.target.tagName === 'TEXTAREA') return;
  if (e.key === 'ArrowLeft') goTo(an.idx - 1);
  if (e.key === 'ArrowRight') goTo(an.idx + 1);
});

/* ================= Старт ================= */
api('/api/me').then(showApp).catch(showAuth);
