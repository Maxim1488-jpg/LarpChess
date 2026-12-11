// Встроенный SQLite из Node.js (node:sqlite) — ничего компилировать не нужно
const { DatabaseSync } = require('node:sqlite');
const db = new DatabaseSync('chess.db');
db.exec('PRAGMA journal_mode = WAL');
db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT UNIQUE NOT NULL COLLATE NOCASE,
  password_hash TEXT NOT NULL,
  rating INTEGER NOT NULL DEFAULT 1200,
  created TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS games (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  white_id INTEGER NOT NULL REFERENCES users(id),
  black_id INTEGER NOT NULL REFERENCES users(id),
  pgn TEXT NOT NULL,
  result TEXT NOT NULL,
  reason TEXT,
  minutes INTEGER,
  white_delta INTEGER DEFAULT 0,
  black_delta INTEGER DEFAULT 0,
  created TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
`);
module.exports = db;
