import Database from 'better-sqlite3';
import { User, PendingRegistration } from '../types/index.js';

export const db: Database.Database = new Database('wc3connector.db');

// ── Schema ───────────────────────────────────────────────────────────────────
// Drop and recreate users table if it's missing required columns (old installs).
// All other tables are safe to CREATE IF NOT EXISTS.

function ensureSchema() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      email TEXT UNIQUE,
      email_verified INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      last_ip TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_users_username ON users(username);

    CREATE TABLE IF NOT EXISTS pending_registrations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      email TEXT UNIQUE NOT NULL,
      ip TEXT,
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS verification_codes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      type TEXT NOT NULL,
      identifier TEXT NOT NULL,
      code TEXT NOT NULL,
      expires_at INTEGER NOT NULL,
      created_at INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_codes_lookup ON verification_codes(type, identifier);
  `);

  // Migrate older schemas in place instead of dropping user accounts.
  const userColumns = db.prepare('PRAGMA table_info(users)').all() as Array<{ name: string }>;
  const existingColumns = new Set(userColumns.map(column => column.name));
  if (!existingColumns.has('email')) db.exec('ALTER TABLE users ADD COLUMN email TEXT');
  if (!existingColumns.has('email_verified')) db.exec('ALTER TABLE users ADD COLUMN email_verified INTEGER NOT NULL DEFAULT 0');
  if (!existingColumns.has('last_ip')) db.exec('ALTER TABLE users ADD COLUMN last_ip TEXT');

  // Empty strings are not valid optional emails. Normalize old rows to NULL,
  // because SQLite UNIQUE permits multiple NULL values but not multiple ''.
  db.exec("UPDATE users SET email = NULL WHERE email = ''");

  // Email index — NULL values are allowed for accounts without email.
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_users_email ON users(email)');
}

ensureSchema();

// ── Users ────────────────────────────────────────────────────────────────────

const stmtGetByUsername = db.prepare('SELECT * FROM users WHERE username = ?');
const stmtGetByEmail    = db.prepare('SELECT * FROM users WHERE email = ?');
const stmtGetById       = db.prepare('SELECT * FROM users WHERE id = ?');
const stmtCreateUser    = db.prepare(
  'INSERT INTO users (username, password_hash, email, email_verified, created_at, last_ip) VALUES (?, ?, ?, ?, ?, ?)'
);
const stmtUpdatePassword  = db.prepare('UPDATE users SET password_hash = ? WHERE id = ?');
const stmtCountUsersByIp  = db.prepare(
  'SELECT COUNT(*) as n FROM users WHERE last_ip = ? AND created_at > ?'
);
const stmtSetLastIp = db.prepare('UPDATE users SET last_ip = ? WHERE id = ?');

export const dbGetUserByUsername = (username: string): User | undefined =>
  stmtGetByUsername.get(username) as User | undefined;

export const dbGetUserByEmail = (email: string): User | undefined => {
  const normalized = email?.trim().toLowerCase();
  if (!normalized) return undefined;
  return stmtGetByEmail.get(normalized) as User | undefined;
};

export const dbGetUserById = (id: number): User | undefined =>
  stmtGetById.get(id) as User | undefined;

export const dbCreateUser = (
  username: string,
  passwordHash: string,
  email: string | null,
  ip: string,
  emailVerified = 0
): User => {
  const normalizedEmail = email?.trim().toLowerCase() || null;
  const info = stmtCreateUser.run(username, passwordHash, normalizedEmail, emailVerified, Date.now(), ip);
  return stmtGetById.get(info.lastInsertRowid as number) as User;
};

export const dbUpdatePassword = (userId: number, passwordHash: string): void => {
  stmtUpdatePassword.run(passwordHash, userId);
};

export const dbCountUsersFromIpToday = (ip: string): number => {
  const row = stmtCountUsersByIp.get(ip, Date.now() - 24 * 60 * 60 * 1000) as { n: number };
  return row.n;
};

export const dbSetLastIp = (userId: number, ip: string): void => {
  stmtSetLastIp.run(ip, userId);
};

// ── Pending registrations ────────────────────────────────────────────────────

const stmtUpsertPending = db.prepare(`
  INSERT INTO pending_registrations (username, password_hash, email, ip, created_at)
  VALUES (?, ?, ?, ?, ?)
  ON CONFLICT(username) DO UPDATE SET
    password_hash = excluded.password_hash,
    email         = excluded.email,
    ip            = excluded.ip,
    created_at    = excluded.created_at
`);
const stmtUpsertPendingByEmail = db.prepare(`
  INSERT INTO pending_registrations (username, password_hash, email, ip, created_at)
  VALUES (?, ?, ?, ?, ?)
  ON CONFLICT(email) DO UPDATE SET
    username       = excluded.username,
    password_hash  = excluded.password_hash,
    ip             = excluded.ip,
    created_at     = excluded.created_at
`);
const stmtGetPendingByUsername  = db.prepare('SELECT * FROM pending_registrations WHERE username = ?');
const stmtGetPendingByEmail     = db.prepare('SELECT * FROM pending_registrations WHERE email = ?');
const stmtDeletePending         = db.prepare('DELETE FROM pending_registrations WHERE id = ?');
const stmtCountPendingByIpToday = db.prepare(
  'SELECT COUNT(*) as n FROM pending_registrations WHERE ip = ? AND created_at > ?'
);
const stmtDeleteStalePending = db.prepare(
  'DELETE FROM pending_registrations WHERE created_at < ?'
);

export const dbSavePendingRegistration = (
  username: string,
  passwordHash: string,
  email: string,
  ip: string
): void => {
  try {
    stmtUpsertPending.run(username, passwordHash, email, ip, Date.now());
  } catch {
    stmtUpsertPendingByEmail.run(username, passwordHash, email, ip, Date.now());
  }
};

export const dbGetPendingByUsername = (username: string): PendingRegistration | undefined =>
  stmtGetPendingByUsername.get(username) as PendingRegistration | undefined;

export const dbGetPendingByEmail = (email: string): PendingRegistration | undefined =>
  stmtGetPendingByEmail.get(email) as PendingRegistration | undefined;

export const dbDeletePending = (id: number): void => {
  stmtDeletePending.run(id);
};

export const dbCountPendingFromIpToday = (ip: string): number => {
  const row = stmtCountPendingByIpToday.get(ip, Date.now() - 24 * 60 * 60 * 1000) as { n: number };
  return row.n;
};

// ── Verification codes ───────────────────────────────────────────────────────

const stmtInsertCode = db.prepare(
  'INSERT INTO verification_codes (type, identifier, code, expires_at, created_at) VALUES (?, ?, ?, ?, ?)'
);
const stmtGetLatestCode = db.prepare(
  'SELECT * FROM verification_codes WHERE type = ? AND identifier = ? ORDER BY created_at DESC LIMIT 1'
);
const stmtDeleteCodes        = db.prepare('DELETE FROM verification_codes WHERE type = ? AND identifier = ?');
const stmtDeleteExpiredCodes = db.prepare('DELETE FROM verification_codes WHERE expires_at < ?');

export interface VerificationCodeRow {
  id: number;
  type: string;
  identifier: string;
  code: string;
  expires_at: number;
  created_at: number;
}

export const dbSaveVerificationCode = (
  type: 'register' | 'reset',
  identifier: string,
  code: string
): void => {
  stmtDeleteCodes.run(type, identifier);
  stmtInsertCode.run(type, identifier, code, Date.now() + 10 * 60 * 1000, Date.now());
};

export const dbGetLatestCode = (
  type: 'register' | 'reset',
  identifier: string
): VerificationCodeRow | undefined =>
  stmtGetLatestCode.get(type, identifier) as VerificationCodeRow | undefined;

export const dbInvalidateCode = (id: number): void => {
  stmtDeleteCodes.run(id);
};

// ── Periodic cleanup ─────────────────────────────────────────────────────────

export function startDbCleanup(): void {
  const hourMs = 60 * 60 * 1000;
  setInterval(() => {
    try {
      stmtDeleteExpiredCodes.run(Date.now());
      stmtDeleteStalePending.run(Date.now() - 24 * 60 * 60 * 1000);
    } catch (err) {
      console.error('[DB] cleanup error:', err);
    }
  }, hourMs).unref();
}
