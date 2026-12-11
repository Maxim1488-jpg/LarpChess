import { Chess } from 'https://cdn.jsdelivr.net/npm/chess.js@1.0.0/+esm';

const missingEls = new Set();
const dummy = new Proxy(function () {}, {
  get: (t, k) => (k === 'classList' ? { add() {}, remove() {}, toggle() {}, contains: () => false }
    : k === 'style' || k === 'dataset' ? {} : k === 'value' ? '' : () => dummy),
  set: () => true, apply: () => dummy,
});
const $ = (sel) => {
  const el = document.querySelector(sel);
  if (el) return el;
  if (!missingEls.has(sel)) {
    missingEls.add(sel);
    showErr('в index.html нет элементов: ' + [...missingEls].join(', '));
  }
  return dummy;
};
const api = async (url, method = 'GET', body) => {
  const r = await fetch(url, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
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

/* ================= Звуки ================= */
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
function knock(freq, dur, vol, delay = 0) {
  const c = ctx(), t = c.currentTime + delay, o = c.createOscillator(), g = c.createGain();
  o.type = 'sine'; o.frequency.setValueAtTime(freq, t); o.frequency.exponentialRampToValueAtTime(freq * 0.55, t + dur);
  g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  o.connect(g); g.connect(master); o.start(t); o.stop(t + dur + 0.02);
}
function click(freq, dur, vol, delay = 0, q = 1) {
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
const wood = (v = 1, delay = 0) => {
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

/* ================= Доска ================= */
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
  flip() {
    this.orient = this.orient === 'w' ? 'b' : 'w';
    this.render();
  }
  set(o) {
    const { animate, ...rest } = o;
    const fenChanged = rest.fen !== undefined && rest.fen !== this.fen;
    Object.assign(this, rest); this.sel = null; this.targets = []; this.promo = null; this.render();
    if (fenChanged && this.last) {
      const k = this.last.from + this.last.to;
      if (this.skipNext === k) this.skipNext = null;
      else if (animate) this.slide(this.last.from, this.last.to);
      else this.skipNext = null;
    }
  }
  slide(from, to) {
    const list = [[from, to]], p = new Chess(this.fen).get(to);
    if (p && p.type === 'k' && Math.abs(from.charCodeAt(0) - to.charCodeAt(0)) === 2) {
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
      else if (own) { if (prevSel === sq) this.clear(); }
      else if (this.sel && to) this.tryMove(to);
    };
    window.addEventListener('pointermove', mv);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
    e.preventDefault();
  }
  arrowSvg() {
    const pos = (sq) => { const f = sq.charCodeAt(0) - 97, rk = +sq[1]; return this.orient === 'w' ? [f + 0.5, 8 - rk + 0.5] : [7 - f + 0.5, rk - 0.5]; };
    const [x1, y1] = pos(this.arrow.from), [x2, y2] = pos(this.arrow.to);
    const len = Math.hypot(x2 - x1, y2 - y1) || 1, ux = (x2 - x1) / len, uy = (y2 - y1) / len, hl = 0.4, hw = 0.3;
    const bx = x2 - ux * hl, by = y2 - uy * hl, col = 'rgba(129,182,76,.92)';
    return `<svg class="arrows" viewBox="0 0 8 8"><line x1="${x1 + ux * 0.15}" y1="${y1 + uy * 0.15}" x2="${bx}" y2="${by}" stroke="${col}" stroke-width=".17" stroke-linecap="round"/>` +
      `<polygon points="${x2 - ux * 0.05},${y2 - uy * 0.05} ${bx - uy * hw},${by + ux * hw} ${bx + uy * hw},${by - ux * hw}" fill="${col}"/></svg>`;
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
      if (p) inner += `<img${this.mate && this.mate.loser === sq ? ' class="fallen"' : ''} src="${piece(p.color, p.type)}" alt="" draggable="false">`;
      if (this.mate && this.mate.winner === sq) inner += '<span class="crown">👑</span>';
      if (this.badge && this.badge.sq === sq) inner += `<span class="bdg" style="background:${this.badge.c}">${this.badge.txt}</span>`;
      if (this.targets.some((m) => m.to === sq)) inner += p ? '<span class="ring"></span>' : '<span class="dot"></span>';
      html += `<div class="${cls.join(' ')}" data-sq="${sq}">${inner}</div>`;
    }
    if (this.arrow) html += this.arrowSvg();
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
window.addEventListener('pagehide', () => { if (socket) socket.disconnect(); });

/* ================= Шахматные часы ================= */
const clock = {
  on: false,
  go: false,
  side: 'w',
  my: 'w',
  ms: { w: 0, b: 0 },
  t0: 0,
  onZero: null,

  fmt(v) {
    const s = Math.max(0, Math.floor(v / 1000));
    return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
  },
  off() {
    this.on = false;
    this.go = false;
    this.onZero = null;
    ['#top-clock', '#bot-clock'].forEach((id) => {
      const el = document.querySelector(id);
      if (el) { el.textContent = '--:--'; el.classList.remove('active'); }
    });
  },
  start({ minutes, mySide, turn, runNow, onZero }) {
    this.off();
    if (!minutes || minutes <= 0) return;
    this.on = true;
    this.my = mySide || 'w';
    this.side = turn || 'w';
    this.ms = { w: minutes * 60000, b: minutes * 60000 };
    this.go = !!runNow;
    this.t0 = performance.now();
    this.onZero = onZero || null;
    this.tick();
  },
  setTurn(turn, runNow, wMs, bMs) {
    if (!this.on) return;
    const now = performance.now();
    if (this.go) {
      this.ms[this.side] = Math.max(0, this.ms[this.side] - (now - this.t0));
    }
    this.t0 = now;
    if (typeof wMs === 'number') this.ms.w = Math.max(0, wMs);
    if (typeof bMs === 'number') this.ms.b = Math.max(0, bMs);
    if (turn) this.side = turn;
    this.go = !!runNow;
    this.tick();
  },
  stop() {
    this.go = false;
    ['#top-clock', '#bot-clock'].forEach((id) => {
      const el = document.querySelector(id);
      if (el) el.classList.remove('active');
    });
  },
  tick() {
    if (!this.on) return;
    const now = performance.now();
    const cur = { w: this.ms.w, b: this.ms.b };
    if (this.go) {
      cur[this.side] = Math.max(0, cur[this.side] - (now - this.t0));
    }
    const opp = this.my === 'w' ? 'b' : 'w';
    const topEl = document.querySelector('#top-clock');
    const botEl = document.querySelector('#bot-clock');
    if (topEl) {
      topEl.textContent = this.fmt(cur[opp]);
      topEl.classList.toggle('active', this.go && this.side === opp);
    }
    if (botEl) {
      botEl.textContent = this.fmt(cur[this.my]);
      botEl.classList.toggle('active', this.go && this.side === this.my);
    }
    if (this.go && cur[this.side] <= 0) {
      this.ms[this.side] = 0;
      this.go = false;
      this.tick();
      const cb = this.onZero;
      this.onZero = null;
      if (cb) cb(this.side);
    }
  },
};
setInterval(() => clock.tick(), 100);

/* ================= Игра: общее ================= */
let mode = null;
let game = null, botGame = null, lastPgn = null, timeoutSentGameId = null;
const pb = new Board($('#play-board'), (mv) => {
  if (mode === 'bot') humanBotMove(mv);
  else if (mode === 'online' && game && !game.over) socket.emit('move', { gameId: game.id, ...mv });
});
$('#flip-play').onclick = () => pb.flip();

const REASONS = {
  checkmate: 'мат', timeout: 'время вышло', resign: 'сдача', stalemate: 'пат',
  threefold: 'троекратное повторение', insufficient: 'недостаточно материала', draw: 'ничья', agreement: 'по соглашению',
};

function enterGameUI(isBot) {
  mode = isBot ? 'bot' : 'online';
  timeoutSentGameId = null;
  $('#lobby').classList.add('hidden'); $('#ingame').classList.remove('hidden');
  $('#resign').classList.remove('hidden'); $('#result').classList.add('hidden');
  $('#newgame').classList.add('hidden'); $('#goanalyze').classList.add('hidden');
  $('#draw').classList.toggle('hidden', isBot); $('#draw').disabled = false; $('#draw').textContent = '🤝 Ничья';
  $('#draw-box').classList.add('hidden');
  $('#chat').classList.toggle('hidden', isBot); $('#chat-log').innerHTML = '';
  clock.off();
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
  for (let i = 0; i < sans.length; i += 2) {
    h += `<div class="n">${i / 2 + 1}.</div>`;
    h += `<div class="mv">${sans[i]}</div>`;
    h += i + 1 < sans.length ? `<div class="mv">${sans[i + 1]}</div>` : `<div class="mv muted">—</div>`;
  }
  $('#moves').innerHTML = h; $('#moves').scrollTop = 1e6;
}
$('#goanalyze').onclick = () => { openPgnInAnalysis(lastPgn); };

/* ---------- Онлайн ---------- */
function connectSocket() {
  if (socket) socket.disconnect();
  socket = io();
  socket.on('unauth', showAuth);
  socket.on('seeking', (m) => {
    $('#seek-status').textContent = `Ищем соперника (${m} мин)…`;
    $('#cancel').classList.remove('hidden');
  });
  socket.on('game:start', (s) => {
    botGame = null; game = { ...s, over: false };
    enterGameUI(false);
    pb.myColor = s.color;
    clock.start({
      minutes: s.minutes || 5,
      mySide: s.color,
      turn: s.turn,
      runNow: !game.over && s.moves.length >= 2,
      onZero: () => {
        if (game && !game.over && timeoutSentGameId !== game.id && socket && socket.connected) {
          timeoutSentGameId = game.id;
          socket.emit('game:timeout', game.id);
        }
      },
    });
    applyState(s);
  });
  document.querySelectorAll('.tc').forEach((b) => {
  b.onclick = () => {
    document.querySelectorAll('.tc').forEach((x) => x.classList.toggle('on', x === b));
    socket.emit('seek', +b.dataset.m);
  };
});
$('#cancel').onclick = () => {
  socket.emit('cancel');
  $('#cancel').classList.add('hidden');
  document.querySelectorAll('.tc').forEach((x) => x.classList.remove('on'));
  $('#seek-status').textContent = 'Поиск отменён.';
}
  socket.on('game:state', (s) => applyState(s));
  socket.on('game:over', (r) => {
    if (!game) return;
    game.over = true; pb.enabled = false; pb.render();
    clock.stop();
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
  game = { ...game, ...s };
  pb.set({
    fen: s.fen, orient: game.color, last: s.lastMove,
    enabled: !game.over && s.turn === game.color, animate: s.moves.length === prevLen + 1,
  });
  const opp = game.color === 'w' ? s.black : s.white, mine = game.color === 'w' ? s.white : s.black;
  $('#top-name').textContent = `${opp.username} (${opp.rating})`;
  $('#bot-name').textContent = `${mine.username} (${mine.rating})`;
  setMoves(s.moves);
  if (s.moves.length > prevLen) moveSound(s.moves[s.moves.length - 1]);
  if (s.time) clock.setTurn(s.turn, !game.over && s.moves.length >= 2, s.time.w, s.time.b);
  $('#draw-box').classList.add('hidden'); $('#draw').disabled = false; $('#draw').textContent = '🤝 Ничья';
}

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
  mode = null; game = null; botGame = null; timeoutSentGameId = null;
  clock.off();
  pb.set({ fen: START, orient: 'w', last: null, enabled: false, myColor: null });
  $('#ingame').classList.add('hidden'); $('#lobby').classList.remove('hidden');
  $('#top-name').textContent = 'Соперник'; $('#bot-name').textContent = 'Вы'; setMoves([]);
};

/* ---------- Игра с ботом ---------- */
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
  } catch (e) {
    alert('Не удалось загрузить Stockfish (нужен интернет): ' + e.message);
    btn.disabled = false; btn.textContent = 'Играть';
    return;
  }
  btn.disabled = false; btn.textContent = 'Играть';
  if (socket && socket.connected) socket.emit('cancel');
  const bot = BOTS[botIdx], P = botParams(bot.e);
  botEngine.postMessage('setoption name Skill Level value ' + P.skill);
  let color = $('#bot-color').value; if (color === 'r') color = Math.random() < 0.5 ? 'w' : 'b';
  const tcSelect = document.querySelector('#bot-tc');
  const mins = tcSelect ? +tcSelect.value : 3;
  game = null;
  botGame = { chess: new Chess(), color, over: false, thinking: false, bot, P };
  enterGameUI(true);
  pb.myColor = color;
  $('#top-name').textContent = `${bot.a} ${bot.n} (${bot.e})`;
  $('#bot-name').textContent = `${me.username} (${me.rating})`;
  clock.start({
    minutes: mins,
    mySide: color,
    turn: botGame.chess.turn(),
    runNow: false,
    onZero: (loser) => {
      if (botGame && !botGame.over) endBot({ result: loser === 'w' ? '0-1' : '1-0', reason: 'timeout' });
    },
  });
  renderBot();
  if (botGame.chess.turn() !== color) botThink();
};

function renderBot() {
  const b = botGame, h = b.chess.history({ verbose: true }), last = h[h.length - 1];
  pb.set({
    fen: b.chess.fen(), orient: b.color, last: last ? { from: last.from, to: last.to } : null,
    enabled: !b.over && !b.thinking && b.chess.turn() === b.color, animate: true,
  });
  setMoves(h.map((m) => m.san));
}
function botResult(c) {
  const result = c.isCheckmate() ? (c.turn() === 'w' ? '0-1' : '1-0') : '1/2-1/2';
  const reason = c.isCheckmate() ? 'checkmate' : c.isStalemate() ? 'stalemate'
    : c.isThreefoldRepetition() ? 'threefold' : c.isInsufficientMaterial() ? 'insufficient' : 'draw';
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
  clock.setTurn(b.chess.turn(), h.length >= 1);
  if (b.chess.turn() !== b.color) botThink();
}
async function botThink() {
  const b = botGame; b.thinking = true; renderBot();
  const t0 = Date.now();
  let from, to, promotion;
  if (Math.random() < b.P.randP) {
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
  clock.stop();
  const bn = `${b.bot.n} (${b.bot.e})`, white = b.color === 'w' ? me.username : bn, black = b.color === 'w' ? bn : me.username;
  const freshGame = new Chess();
  for (const m of b.chess.history({ verbose: true })) {
    freshGame.move({ from: m.from, to: m.to, promotion: m.promotion });
  }
  freshGame.header(
    'White', white, 'Black', black,
    'WhiteElo', String(b.color === 'w' ? me.rating : b.bot.e),
    'BlackElo', String(b.color === 'w' ? b.bot.e : me.rating),
    'Result', result, 'Date', new Date().toISOString().slice(0, 10).replace(/-/g, '.')
  );
  const pgn = freshGame.pgn();
  api('/api/games/bot', 'POST', {
    pgn, result, reason, color: b.color, botName: b.bot.n, botElo: b.bot.e,
  }).catch(() => {});
  const win = (result === '1-0' && b.color === 'w') || (result === '0-1' && b.color === 'b');
  showResult(`${result === '1/2-1/2' ? 'Ничья' : win ? 'Вы победили!' : 'Вы проиграли'} — ${REASONS[reason]}`, `Соперник: ${b.bot.a} ${b.bot.n} (≈${b.bot.e})`, pgn);
}

/* ================= История и рейтинг ================= */
function openPgnInAnalysis(pgn) {
  if (!pgn) return;
  an = newAn();
  $('#pgn-in').value = pgn;
  $('#acc').innerHTML = '';
  $('#opening').textContent = '';
  $('#an-prog').textContent = '';
  show('analysis');
  runAnalysis();
}

async function loadHistory() {
  const list = await api('/api/games');
  $('#hist-list').innerHTML = list.length ? '' : '<div class="muted">Пока нет партий. Сыграй первую!</div>';
  for (const g of list) {
    const gameId = g.id;
    const d = document.createElement('div'); d.className = 'item';
    const date = new Date(g.created + 'Z').toLocaleString('ru-RU');
    const tcText = g.minutes ? `${g.minutes} мин` : 'Бот';
    d.innerHTML = `<div><b>${g.white}</b> vs <b>${g.black}</b> · ${g.result}<div class="muted">${tcText} · ${REASONS[g.reason] || g.reason} · ${date}</div></div><button class="green">Анализ</button>`;
    d.querySelector('button').onclick = async () => {
      const full = await api('/api/games/' + gameId);
      openPgnInAnalysis(full.pgn);
    };
    $('#hist-list').appendChild(d);
  }
}
async function loadLb() {
  const list = await api('/api/leaderboard');
  $('#lb').innerHTML = list.map((u, i) => `<div class="item"><span>${i + 1}. <b>${u.username}</b></span><span>${u.rating}</span></div>`).join('');
}

/* ================= Анализ партий (в стиле chess.com) ================= */
const SF_URL = 'https://cdnjs.cloudflare.com/ajax/libs/stockfish.js/10.0.2/stockfish.js';
const DEPTH = 12;
const esc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const moveLabel = (halfMoveIdx) => {
  const full = Math.floor(halfMoveIdx / 2) + 1;
  const sideName = halfMoveIdx % 2 === 0 ? 'белые' : 'чёрные';
  return `ход ${full} (${sideName})`;
};

const CLS = {
  brilliant: { t: 'Блестящий', ic: '!!', c: '#26c2a3', msg: 'блестящий ход!' },
  great: { t: 'Сильный', ic: '!', c: '#5c8bb0', msg: 'сильный ход' },
  best: { t: 'Лучший', ic: '★', c: '#81b64c', msg: 'лучший ход' },
  excellent: { t: 'Отличный', ic: '👍', c: '#96bc4b', msg: 'отличный ход' },
  good: { t: 'Хороший', ic: '✓', c: '#a3b87a', msg: 'хороший ход' },
  book: { t: 'Теория', ic: '📖', c: '#a88865', msg: 'теоретический ход' },
  inacc: { t: 'Неточность', ic: '?!', c: '#f7c631', msg: 'неточность' },
  mistake: { t: 'Ошибка', ic: '?', c: '#e58f2a', msg: 'ошибка' },
  miss: { t: 'Упущенный шанс', ic: '✕', c: '#ff7769', msg: 'упущенный шанс' },
  blunder: { t: 'Зевок', ic: '??', c: '#ca3431', msg: 'зевок' },
};
const BAD = new Set(['inacc', 'mistake', 'miss', 'blunder']);
const QUIET = new Set(['good', 'excellent']);

const OPENINGS = [
  ['Испанская партия', 'e4 e5 Nf3 Nc6 Bb5'],
  ['Испанская партия: вариант Морфи', 'e4 e5 Nf3 Nc6 Bb5 a6 Ba4 Nf6 O-O Be7 Re1 b5 Bb3 d6 c3 O-O'],
  ['Испанская партия: Берлинская защита', 'e4 e5 Nf3 Nc6 Bb5 Nf6 O-O Nxe4 d4 Nd6 Bxc6 dxc6 dxe5 Nf5'],
  ['Итальянская партия', 'e4 e5 Nf3 Nc6 Bc4 Bc5'],
  ['Итальянская партия: Джуоко пьяно', 'e4 e5 Nf3 Nc6 Bc4 Bc5 c3 Nf6 d3 d6 O-O O-O'],
  ['Гамбит Эванса', 'e4 e5 Nf3 Nc6 Bc4 Bc5 b4 Bxb4 c3 Ba5 d4 exd4 O-O'],
  ['Защита двух коней', 'e4 e5 Nf3 Nc6 Bc4 Nf6 Ng5 d5 exd5 Na5 Bb5 c6 dxc6 bxc6 Be2 h6'],
  ['Шотландская партия', 'e4 e5 Nf3 Nc6 d4 exd4 Nxd4 Nf6 Nxc6 bxc6 e5 Qe7 Qe2 Nd5 c4 Ba6'],
  ['Русская партия', 'e4 e5 Nf3 Nf6 Nxe5 d6 Nf3 Nxe4 d4 d5 Bd3 Nc6 O-O Be7 c4 Nb4 Be2 O-O Nc3 Bf5'],
  ['Защита Филидора', 'e4 e5 Nf3 d6 d4 Nf6 Nc3 Nbd7 Bc4 Be7 O-O O-O'],
  ['Королевский гамбит', 'e4 e5 f4 exf4 Nf3 g5 h4 g4 Ne5 Nf6'],
  ['Венская партия', 'e4 e5 Nc3 Nf6 f4 d5 fxe5 Nxe4 Nf3 Be7'],
  ['Центральная партия', 'e4 e5 d4 exd4 Qxd4 Nc6 Qe3 Nf6'],
  ['Сицилианская защита', 'e4 c5'],
  ['Сицилианская защита: Найдорф', 'e4 c5 Nf3 d6 d4 cxd4 Nxd4 Nf6 Nc3 a6 Be3 e5 Nb3 Be6 f3 Be7 Qd2 O-O O-O-O'],
  ['Сицилианская защита: Дракон', 'e4 c5 Nf3 d6 d4 cxd4 Nxd4 Nf6 Nc3 g6 Be3 Bg7 f3 O-O Qd2 Nc6'],
  ['Сицилианская защита: Свешников', 'e4 c5 Nf3 Nc6 d4 cxd4 Nxd4 Nf6 Nc3 e5 Ndb5 d6 Bg5 a6 Na3 b5 Nd5 Be7'],
  ['Сицилианская защита: Паульсен', 'e4 c5 Nf3 e6 d4 cxd4 Nxd4 a6 Bd3 Nf6 O-O Qc7 Qe2 d6 c4 g6'],
  ['Сицилианская защита: Алапин', 'e4 c5 c3 Nf6 e5 Nd5 d4 cxd4 Nf3 Nc6 cxd4 d6 Bc4 Nb6 Bb5 dxe5 Nxe5 Bd7'],
  ['Французская защита', 'e4 e6 d4 d5'],
  ['Французская защита: Тарраш', 'e4 e6 d4 d5 Nd2 Nf6 e5 Nfd7 Bd3 c5 c3 Nc6 Ne2 cxd4 cxd4 f6'],
  ['Французская защита: Винавер', 'e4 e6 d4 d5 Nc3 Bb4 e5 c5 a3 Bxc3 bxc3 Ne7 Qg4 Qc7 Qxg7 Rg8 Qxh7 cxd4'],
  ['Французская защита: классическая', 'e4 e6 d4 d5 Nc3 Nf6 Bg5 Be7 e5 Nfd7 Bxe7 Qxe7 f4 O-O Nf3 c5'],
  ['Защита Каро-Канн', 'e4 c6 d4 d5'],
  ['Каро-Канн: классическая', 'e4 c6 d4 d5 Nc3 dxe4 Nxe4 Bf5 Ng3 Bg6 h4 h6 Nf3 Nd7 h5 Bh7 Bd3 Bxd3 Qxd3 e6'],
  ['Каро-Канн: вариант Наступления', 'e4 c6 d4 d5 e5 Bf5 Nf3 e6 Be2 c5 Be3 Nd7 O-O Ne7'],
  ['Скандинавская защита', 'e4 d5 exd5 Qxd5 Nc3 Qa5 d4 Nf6 Nf3 c6 Bc4 Bf5 Bd2 e6 Nd5'],
  ['Защита Алехина', 'e4 Nf6 e5 Nd5 d4 d6 Nf3 Bg4 Be2 e6 O-O Be7 c4 Nb6'],
  ['Современная защита', 'e4 g6 d4 Bg7 Nc3 d6 Nf3 Nf6 Be2 O-O O-O'],
  ['Ферзевый гамбит', 'd4 d5 c4'],
  ['Ферзевый гамбит отказанный', 'd4 d5 c4 e6 Nc3 Nf6 Bg5 Be7 e3 O-O Nf3 Nbd7 Rc1 c6 Bd3 dxc4 Bxc4 Nd5'],
  ['Славянская защита', 'd4 d5 c4 c6 Nf3 Nf6 Nc3 dxc4 a4 Bf5 e3 e6 Bxc4 Bb4 O-O O-O'],
  ['Ферзевый гамбит принятый', 'd4 d5 c4 dxc4 Nf3 Nf6 e3 e6 Bxc4 c5 O-O a6'],
  ['Староиндийская защита', 'd4 Nf6 c4 g6 Nc3 Bg7 e4 d6 Nf3 O-O Be2 e5 O-O Nc6 d5 Ne7'],
  ['Защита Грюнфельда', 'd4 Nf6 c4 g6 Nc3 d5 cxd5 Nxd5 e4 Nxc3 bxc3 Bg7 Nf3 c5 Be3 Qa5'],
  ['Защита Нимцовича', 'd4 Nf6 c4 e6 Nc3 Bb4 e3 O-O Bd3 d5 Nf3 c5 O-O Nc6 a3 Bxc3 bxc3 dxc4 Bxc4 Qc7'],
  ['Новоиндийская защита', 'd4 Nf6 c4 e6 Nf3 b6 g3 Bb7 Bg2 Be7 O-O O-O Nc3 Ne4'],
  ['Лондонская система', 'd4 d5 Bf4 Nf6 e3 e6 Nf3 Bd6 Bg3 O-O Nbd2 c5 c3 Nc6 Bd3'],
  ['Лондонская система', 'd4 Nf6 Bf4 d5 e3 e6 Nf3 Bd6 Bg3 O-O Nbd2 c5 c3 Nc6 Bd3'],
  ['Английское начало', 'c4 e5 Nc3 Nf6 Nf3 Nc6 g3 d5 cxd5 Nxd5 Bg2 Nb6 O-O Be7'],
  ['Английское начало: симметричный вариант', 'c4 c5 Nc3 Nc6 g3 g6 Bg2 Bg7 Nf3 e6 O-O Nge7 d3 O-O'],
  ['Начало Рети', 'Nf3 d5 g3 Nf6 Bg2 e6 O-O Be7 d3 O-O Nbd2 c5 e4 Nc6'],
  ['Королевская индийская атака', 'Nf3 Nf6 g3 g6 Bg2 Bg7 O-O O-O d3 d6 Nbd2 Nc6 e4 e5'],
];
const norm = (s) => s.replace(/[+#]/g, '');
const BOOK = OPENINGS.map(([n, l]) => ({ n, m: l.split(' ').map(norm) }));
function bookInfo(sans) {
  const g = sans.map(norm);
  let upTo = 0, hits = [];
  for (let k = 1; k <= g.length; k++) {
    const h = BOOK.filter((o) => o.m.length >= k && o.m.slice(0, k).every((x, j) => x === g[j]));
    if (!h.length) break;
    upTo = k; hits = h;
  }
  if (!upTo) return { upTo: 0, name: '' };
  const full = BOOK.filter((o) => o.m.length <= upTo && o.m.every((x, j) => x === g[j])).sort((a, b) => b.m.length - a.m.length);
  return { upTo, name: hits.length === 1 ? hits[0].n : full.length ? full[0].n : hits[0].n };
}

const VAL = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };
const wp = (cp, rating = 2500) => {
  const sc = Math.max(0.6, Math.min(1, 0.6 + ((rating - 250) / 2250) * 0.4));
  return 50 + 50 * (2 / (1 + Math.exp(-0.00368208 * sc * cp)) - 1);
};

function isSacrifice(i) {
  try {
    const c = new Chess(an.fens[i]);
    const mv = c.move({ from: an.moves[i].from, to: an.moves[i].to, promotion: an.uci[i][4] });
    if (!mv || VAL[mv.piece] < 3) return false;
    const caps = c.moves({ verbose: true }).filter((m) => m.to === mv.to && m.captured);
    if (!caps.length) return false;
    caps.sort((a, b) => VAL[a.piece] - VAL[b.piece]);
    const att = caps[0], c2 = new Chess(c.fen());
    c2.move({ from: att.from, to: att.to, promotion: att.promotion });
    const recapture = c2.moves({ verbose: true }).some((m) => m.to === mv.to && m.captured);
    const net = VAL[mv.piece] - (mv.captured ? VAL[mv.captured] : 0) - (recapture ? VAL[att.piece] : 0);
    return net >= 2;
  } catch { return false; }
}

function classify(i) {
  const side = an.fens[i].split(' ')[1];
  const rating = (an.elo && an.elo[side]) || 1500;
  const pov = (cp) => { const w = wp(cp, rating); return side === 'w' ? w : 100 - w; };
  const wb = pov(an.evals[i]), wa = pov(an.evals[i + 1]);
  const loss = Math.max(0, (wb - wa) / 100);
  const isBest = an.uci[i] === an.best[i];
  const inaccThreshold = i < 2 ? 0.12 : 0.10;
  const goodThreshold = i < 2 ? 0.12 : 0.05;

  let k = isBest ? 'best' : loss < 0.02 ? 'excellent' : loss < goodThreshold ? 'good' : loss < inaccThreshold ? 'inacc' : loss < 0.20 ? 'mistake' : 'blunder';
  if (k === 'best' || k === 'excellent') {
    if (wb < 92 && wa >= 45 && isSacrifice(i)) k = 'brilliant';
    else if (k === 'best' && an.second[i] !== undefined && wb >= 20 && wb <= 92 && wb - pov(an.second[i]) >= 15) k = 'great';
  }
  const prev = an.cls[i - 1];
  if ((k === 'mistake' || k === 'blunder') && prev && ['mistake', 'blunder', 'miss'].includes(prev.k) && wb >= 65 && wa >= 35) k = 'miss';
  if (i < an.bookUpTo && loss < goodThreshold) k = 'book';
  an.cls[i] = { side, loss, k };
}

let engine = null, running = false;
const newAn = () => ({ fens: [], uci: [], sans: [], moves: [], evals: [], second: [], best: [], cls: [], idx: 0, bookUpTo: 0, opening: '', names: { w: 'Белые', b: 'Чёрные' }, elo: { w: 1500, b: 1500 }, depth: 0 });
let an = newAn();
const ab = new Board($('#an-board'));
$('#an-flip').onclick = () => ab.flip();
if (!document.querySelector('#comment')) { const d = document.createElement('div'); d.id = 'comment'; d.className = 'comment'; $('.navbtns').after(d); }
if (!document.querySelector('#opening')) { const d = document.createElement('div'); d.id = 'opening'; d.className = 'opening'; $('#acc').before(d); }
$('#acc').classList.remove('acc'); $('#acc').classList.add('review');

async function createEngine() {
  const r = await fetch(SF_URL);
  if (!r.ok) throw new Error('не удалось скачать движок (HTTP ' + r.status + ')');
  const code = await r.text();
  const w = new Worker(URL.createObjectURL(new Blob([code], { type: 'text/javascript' })));
  await new Promise((res, rej) => {
    const t = setTimeout(() => rej(new Error('движок не ответил за 20 секунд')), 20000);
    w.onerror = (e) => { clearTimeout(t); rej(new Error(e.message || 'ошибка запуска движка')); };
    w.onmessage = (e) => { if (linesOf(e).some((l) => l.includes('uciok'))) { clearTimeout(t); res(); } };
    w.postMessage('uci');
  });
  w.onerror = null;
  w.postMessage('isready');
  return w;
}
async function initEngine() {
  if (engine) return;
  engine = await createEngine();
  engine.postMessage('setoption name MultiPV value 2');
}

function evalFen(fen) {
  const c = new Chess(fen);
  if (c.isGameOver()) return Promise.resolve({ cp: c.isCheckmate() ? (c.turn() === 'w' ? -10000 : 10000) : 0, cp2: undefined, best: null });
  return new Promise((res) => {
    const sc = {};
    engine.onmessage = (e) => {
      for (const l of linesOf(e)) {
        if (l.startsWith('info') && l.includes(' score ') && !/bound/.test(l)) {
          const m = l.match(/score (cp|mate) (-?\d+)/), mp = +((l.match(/multipv (\d+)/) || [0, 1])[1]);
          if (m) { let v = +m[2]; if (m[1] === 'mate') v = v > 0 ? 10000 - v : -10000 - v; sc[mp] = c.turn() === 'w' ? v : -v; }
        } else if (l.startsWith('bestmove')) res({ cp: sc[1] !== undefined ? sc[1] : 0, cp2: sc[2], best: l.split(' ')[1] });
      }
    };
    engine.postMessage('position fen ' + fen);
    engine.postMessage('go depth ' + (an.depth || DEPTH));
  });
}

function parsePgn(pgn) {
  const c = new Chess();
  try { c.loadPgn(pgn); } catch { return false; }
  const h = c.history({ verbose: true });
  if (!h.length) return false;
  const hd = c.header();
  an = newAn();
  an.fens = [h[0].before, ...h.map((m) => m.after)];
  an.sans = h.map((m) => m.san);
  an.uci = h.map((m) => m.from + m.to + (m.promotion || ''));
  an.moves = h.map((m) => ({ from: m.from, to: m.to }));
  an.names = { w: hd.White || 'Белые', b: hd.Black || 'Чёрные' };
  an.elo = { w: +hd.WhiteElo || 1500, b: +hd.BlackElo || 1500 };
  if (h[0].before.startsWith('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w')) {
    const bk = bookInfo(an.sans); an.bookUpTo = bk.upTo; an.opening = bk.name;
  }
  return true;
}

async function runAnalysis() {
  if (running) return;
  if (!parsePgn($('#pgn-in').value.trim())) { alert('Не удалось прочитать PGN'); return; }
  an.depth = +(document.querySelector('#an-depth') || {}).value || DEPTH;
  running = true; $('#an-run').disabled = true; $('#acc').innerHTML = '';
  $('#opening').textContent = an.opening ? '📖 ' + an.opening : '';
  renderAnMoves(); goTo(0);
  try {
    $('#an-prog').textContent = 'Загружаю Stockfish…';
    await initEngine();
    for (let i = 0; i < an.fens.length; i++) {
      $('#an-prog').textContent = `Анализ позиции ${i + 1} / ${an.fens.length}…`;
      const r = await evalFen(an.fens[i]);
      an.evals[i] = r.cp; an.second[i] = r.cp2; an.best[i] = r.best;
      if (i > 0) classify(i - 1);
      drawGraph(); renderAnMoves();
      if (i === an.idx || i - 1 === an.idx - 1) goTo(an.idx);
    }
    $('#an-prog').textContent = 'Готово ✔';
    showReview();
  } catch (e) {
    $('#an-prog').textContent = 'Ошибка движка: ' + e.message + ' (нужен интернет для загрузки Stockfish с CDN)';
  }
  running = false; $('#an-run').disabled = false; goTo(an.idx);
}

function showReview() {
  const stats = { w: {}, b: {} }, accs = { w: [], b: [] };
  an.cls.forEach((c) => {
    stats[c.side][c.k] = (stats[c.side][c.k] || 0) + 1;
    accs[c.side].push(Math.max(0, Math.min(100, 103.1668 * Math.exp(-0.04354 * c.loss * 100) - 3.1669)));
  });
  const avg = (a) => {
    if (!a.length) return '—';
    const am = a.reduce((x, y) => x + y, 0) / a.length, hm = a.length / a.reduce((x, y) => x + 1 / Math.max(y, 1), 0);
    return ((am + hm) / 2).toFixed(1);
  };
  const row = (k) => {
    const w = stats.w[k] || 0, b = stats.b[k] || 0;
    return `<div class="rrow ${w + b ? '' : 'zero'}"><span>${w}</span><span class="rl"><span class="ic" style="background:${CLS[k].c}">${CLS[k].ic}</span>${CLS[k].t}</span><span>${b}</span></div>`;
  };
  $('#acc').innerHTML =
    `<div class="rhead"><div><div class="muted">⚪ ${esc(an.names.w)}</div><div class="big">${avg(accs.w)}</div><div class="muted">точность</div></div>` +
    `<div><div class="muted">⚫ ${esc(an.names.b)}</div><div class="big">${avg(accs.b)}</div><div class="muted">точность</div></div></div>` +
    Object.keys(CLS).map(row).join('');
}

function renderAnMoves() {
  let h = '';
  for (let i = 0; i < an.sans.length; i += 2) {
    h += `<div class="n">${i / 2 + 1}.</div>`;
    for (let j = i; j < i + 2; j++) {
      if (j < an.sans.length) {
        const c = an.cls[j];
        const ic = c && !QUIET.has(c.k) ? `<span class="ic" style="background:${CLS[c.k].c}">${CLS[c.k].ic}</span>` : '';
        h += `<div class="mv ${an.idx === j + 1 ? 'active' : ''}" data-i="${j + 1}">${esc(an.sans[j])}${ic}</div>`;
      } else {
        h += `<div class="mv muted">—</div>`;
      }
    }
  }
  $('#an-moves').innerHTML = h;
}
$('#an-moves').addEventListener('click', (e) => { const m = e.target.closest('.mv[data-i]'); if (m) goTo(+m.dataset.i); });

function drawGraph() {
  const n = an.fens.length - 1; if (n < 1 || !an.evals.length) return;
  const y = (cp) => 80 - (wp(cp) / 100) * 80;
  const pts = an.evals.map((cp, i) => `${(i / n) * 400},${y(cp)}`);
  const last = an.evals.length - 1;
  let dots = '';
  an.cls.forEach((c, i) => {
    if (['brilliant', 'great', 'mistake', 'miss', 'blunder'].includes(c.k) && an.evals[i + 1] !== undefined)
      dots += `<circle cx="${((i + 1) / n) * 400}" cy="${y(an.evals[i + 1])}" r="3" fill="${CLS[c.k].c}"/>`;
  });
  $('#graph').innerHTML =
    `<polygon points="0,80 ${pts.join(' ')} ${(last / n) * 400},80" fill="#fff"/>` +
    `<line x1="0" y1="40" x2="400" y2="40" stroke="#888" stroke-width=".5"/>` + dots +
    `<line x1="${(an.idx / n) * 400}" y1="0" x2="${(an.idx / n) * 400}" y2="80" stroke="#81b64c" stroke-width="2"/>`;
}
$('#graph').addEventListener('click', (e) => {
  const r = e.currentTarget.getBoundingClientRect();
  goTo(Math.round(((e.clientX - r.left) / r.width) * (an.fens.length - 1)));
});

function kingSquare(fen, color) {
  const b = new Chess(fen).board();
  for (let r = 0; r < 8; r++) for (let f = 0; f < 8; f++) {
    const p = b[r][f];
    if (p && p.type === 'k' && p.color === color) return 'abcdefgh'[f] + (8 - r);
  }
  return null;
}

function pieceNameRu(type, plural = false) {
  const map = {
    p: plural ? 'пешки' : 'пешку',
    n: plural ? 'кони' : 'коня',
    b: plural ? 'слоны' : 'слона',
    r: plural ? 'ладьи' : 'ладью',
    q: plural ? 'ферзи' : 'ферзя',
    k: plural ? 'короли' : 'короля',
  };
  return map[type] || 'фигуру';
}

function materialScore(fen, side) {
  const b = new Chess(fen).board();
  let sum = 0;
  for (let r = 0; r < 8; r++) {
    for (let f = 0; f < 8; f++) {
      const p = b[r][f];
      if (p && p.color === side) sum += VAL[p.type] || 0;
    }
  }
  return sum;
}

function bestMoveObj(i) {
  try {
    const u = an.best[i];
    if (!u || u.length < 4) return null;
    const c = new Chess(an.fens[i]);
    return c.move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] || undefined });
  } catch {
    return null;
  }
}

function explainMove(i) {
  const c = an.cls[i];
  const prevFen = an.fens[i];
  const nextFen = an.fens[i + 1];
  const actual = an.moves[i];
  const side = c.side;
  const opp = side === 'w' ? 'b' : 'w';

  const beforeChess = new Chess(prevFen);
  const afterChess = new Chess(nextFen);
  const playedObj = beforeChess.move({
    from: actual.from,
    to: actual.to,
    promotion: an.uci[i] && an.uci[i][4] ? an.uci[i][4] : undefined,
  });

  const matBefore = materialScore(prevFen, side) - materialScore(prevFen, opp);
  const matAfter = materialScore(nextFen, side) - materialScore(nextFen, opp);
  const matLoss = matBefore - matAfter;

  const bestObj = bestMoveObj(i);
  const reasons = [];

  if (matLoss >= 1) reasons.push(`теряет материал (перевес просел примерно на ${matLoss})`);
  if (playedObj && afterChess.isAttacked(playedObj.to, opp)) {
    const val = VAL[playedObj.piece] || 0;
    if (val >= 3) reasons.push(`${pieceNameRu(playedObj.piece)} на ${playedObj.to} попадает под атаку соперника`);
  }
  if (an.evals[i] !== undefined && an.evals[i + 1] !== undefined) {
    const cpBefore = side === 'w' ? an.evals[i] : -an.evals[i];
    const cpAfter = side === 'w' ? an.evals[i + 1] : -an.evals[i + 1];
    if (cpBefore > 9000 && cpAfter <= 9000) reasons.push('упущен форсированный мат');
    else if (cpBefore >= 250 && cpAfter < 100 && !reasons.length) reasons.push('существенно падает преимущество в позиции');
  }
  if (!reasons.length) {
    if (c.k === 'blunder') reasons.push('резко ухудшает позицию и даёт сопернику сильные возможности');
    else if (c.k === 'mistake') reasons.push('ослабляет позицию и уступает более активному продолжению');
    else if (c.k === 'miss') reasons.push('упускает более сильный или точный вариант');
    else reasons.push('чуть медленнее или пассивнее лучшего продолжения');
  }

  let betterPart = '';
  if (bestObj && an.best[i] !== an.uci[i]) {
    const extras = [];
    if (bestObj.captured) extras.push(`забирает ${pieceNameRu(bestObj.captured)} на ${bestObj.to}`);
    if (bestObj.san.includes('+')) extras.push('даёт шах');
    if (bestObj.san.includes('#')) extras.push('ставит мат');
    const detail = extras.length ? ` (${extras.join(', ')})` : '';
    betterPart = `Лучше было <b>${esc(bestObj.san)}</b>${detail}`;
  }

  return { why: `Почему слабее: ${reasons.join('; ')}`, better: betterPart };
}

function renderComment(i, mated) {
  const el = $('#comment');
  if (!an.fens.length) { el.innerHTML = ''; return; }
  if (i === 0) { el.innerHTML = '<span class="muted">Начальная позиция</span>'; return; }
  const c = an.cls[i - 1], san = an.sans[i - 1];
  if (!c) { el.innerHTML = `<b>${esc(san)}</b> (${moveLabel(i - 1)}) <span class="muted">— анализирую…</span>`; return; }
  const m = CLS[c.k];
  let txt = `<b>${esc(san)}</b> <span class="muted">(${moveLabel(i - 1)})</span> — ${m.msg}`;
  if (c.k === 'book' && an.opening) txt += `<div class="muted">${esc(an.opening)}</div>`;
  if (BAD.has(c.k)) {
    const exp = explainMove(i - 1);
    txt += `<div class="muted">${exp.why}</div>`;
    if (exp.better) txt += `<div class="muted">${exp.better}</div>`;
  }
  if (mated) txt += '<div class="muted">Мат! Партия окончена</div>';
  el.innerHTML = `<span class="ic big" style="background:${m.c}">${m.ic}</span><div>${txt}</div>`;
}

function goTo(k) {
  if (!an.fens.length) return;
  const prev = an.idx;
  an.idx = Math.max(0, Math.min(an.fens.length - 1, k));
  const i = an.idx;
  if (i !== prev && i > 0) moveSound(an.sans[i - 1]);
  const c = i > 0 ? an.cls[i - 1] : null;
  let arrow = null, mate = null, badge = null;
  if (c) {
    if (!QUIET.has(c.k)) badge = { sq: an.moves[i - 1].to, txt: CLS[c.k].ic, c: CLS[c.k].c };
    if (BAD.has(c.k) && an.best[i - 1] && an.best[i - 1] !== an.uci[i - 1])
      arrow = { from: an.best[i - 1].slice(0, 2), to: an.best[i - 1].slice(2, 4) };
  }
  const ch = new Chess(an.fens[i]), mated = ch.isCheckmate();
  if (mated) {
    const loser = ch.turn();
    mate = { loser: kingSquare(an.fens[i], loser), winner: kingSquare(an.fens[i], loser === 'w' ? 'b' : 'w') };
  }
  ab.set({
    animate: i === prev + 1, fen: an.fens[i], orient: ab.orient, last: i > 0 ? an.moves[i - 1] : null,
    hint: null, arrow, mate, badge,
  });
  const cp = an.evals[i];
  if (cp !== undefined) {
    $('#evalfill').style.height = wp(cp) + '%';
    $('#evaltext').textContent = Math.abs(cp) > 9000 ? `Мат (${cp > 0 ? 'белые' : 'чёрные'})` : (cp / 100 > 0 ? '+' : '') + (cp / 100).toFixed(2);
  } else { $('#evalfill').style.height = '50%'; $('#evaltext').textContent = ''; }
  renderComment(i, mated); renderAnMoves(); drawGraph();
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
