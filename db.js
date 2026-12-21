// Слой работы с базой данных: Supabase (облачный PostgreSQL).
// Сервер ходит в базу секретным service_role ключом — он никогда не попадает в браузер.
require('dotenv').config();
const { createClient } = require('@supabase/supabase-js');

const url = process.env.SUPABASE_URL;
const key = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_KEY;   // sb_secret_… (или старый service_role)
if (!url || !key) {
  console.error('\n❌ Не заданы SUPABASE_URL и SUPABASE_SECRET_KEY.\n   Создай файл .env рядом с server.js (образец — .env.example).\n');
  process.exit(1);
}
const sb = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });

const ok = ({ data, error }) => { if (error) throw new Error(error.message); return data; };
// Postgres отдаёт время как ISO; клиент ждёт строку вида "YYYY-MM-DD HH:MM:SS" (UTC)
const ts = (v) => (v ? new Date(v).toISOString().slice(0, 19).replace('T', ' ') : v);

async function withNames(rows) {
  if (!rows.length) return rows;
  const ids = [...new Set(rows.flatMap((r) => [r.white_id, r.black_id]))];
  const users = ok(await sb.from('users').select('id, username').in('id', ids));
  const name = Object.fromEntries(users.map((u) => [u.id, u.username]));
  return rows.map((r) => ({ ...r, white: name[r.white_id], black: name[r.black_id], created: ts(r.created) }));
}

let botId = null;
const GAME_COLS = 'id, white_id, black_id, result, reason, minutes, white_delta, black_delta, created';

module.exports = {
  async getUser(id) {
    return ok(await sb.from('users').select('id, username, rating').eq('id', id).maybeSingle());
  },
  async getUserByName(name) {
    return ok(await sb.from('users').select('*').eq('username_lower', String(name).toLowerCase()).maybeSingle());
  },
  // вернёт null, если ник уже занят
  async createUser(username, passwordHash) {
    const { data, error } = await sb.from('users')
      .insert({ username, username_lower: username.toLowerCase(), password_hash: passwordHash })
      .select('id, username, rating').single();
    if (error) { if (error.code === '23505') return null; throw new Error(error.message); }
    return data;
  },
  async changeRating(id, delta) {
    return ok(await sb.rpc('change_rating', { uid: id, delta }));
  },
  // вернёт { id } созданной партии
  async saveGame(g) {
    return ok(await sb.from('games').insert(g).select('id').single());
  },
  // служебный пользователь для партий с ботом (создаётся при первом обращении)
  async getBotUserId() {
    if (botId) return botId;
    const name = 'StockfishBot';
    let row = ok(await sb.from('users').select('id').eq('username_lower', name.toLowerCase()).maybeSingle());
    if (!row) {
      const { data, error } = await sb.from('users')
        .insert({ username: name, username_lower: name.toLowerCase(), password_hash: 'bot-no-login', rating: 1500 })
        .select('id').single();
      if (error && error.code !== '23505') throw new Error(error.message);
      row = data || ok(await sb.from('users').select('id').eq('username_lower', name.toLowerCase()).maybeSingle());
    }
    return (botId = row.id);
  },
  async listGames(uid) {
    const rows = ok(await sb.from('games').select(GAME_COLS)
      .or(`white_id.eq.${uid},black_id.eq.${uid}`).order('id', { ascending: false }).limit(50));
    return withNames(rows);
  },
  async getGame(id) {
    const row = ok(await sb.from('games').select(GAME_COLS + ', pgn').eq('id', id).maybeSingle());
    return row ? (await withNames([row]))[0] : null;
  },
  async leaderboard() {
    return ok(await sb.from('users').select('username, rating').order('rating', { ascending: false }).limit(20));
  },
  async dump() {
    const users = ok(await sb.from('users').select('id, username, password_hash, rating, created').order('id'));
    const games = ok(await sb.from('games').select(GAME_COLS).order('id', { ascending: false }).limit(200));
    return { users: users.map((u) => ({ ...u, created: ts(u.created) })), games: await withNames(games) };
  },
};
