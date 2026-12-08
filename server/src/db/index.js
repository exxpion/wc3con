"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.dbInvalidateCode = exports.dbGetLatestCode = exports.dbSaveVerificationCode = exports.dbCountPendingFromIpToday = exports.dbDeletePending = exports.dbGetPendingByEmail = exports.dbGetPendingByUsername = exports.dbSavePendingRegistration = exports.dbSetLastIp = exports.dbCountUsersFromIpToday = exports.dbUpdatePassword = exports.dbCreateUser = exports.dbGetUserById = exports.dbGetUserByEmail = exports.dbGetUserByUsername = exports.db = void 0;
exports.startDbCleanup = startDbCleanup;
const better_sqlite3_1 = __importDefault(require("better-sqlite3"));
exports.db = new better_sqlite3_1.default('wc3connector.db');
// ── Schema ───────────────────────────────────────────────────────────────────
// Drop and recreate users table if it's missing required columns (old installs).
// All other tables are safe to CREATE IF NOT EXISTS.
function ensureSchema() {
    exports.db.exec(`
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
    const userColumns = exports.db.prepare('PRAGMA table_info(users)').all();
    const existingColumns = new Set(userColumns.map(column => column.name));
    if (!existingColumns.has('email'))
        exports.db.exec('ALTER TABLE users ADD COLUMN email TEXT');
    if (!existingColumns.has('email_verified'))
        exports.db.exec('ALTER TABLE users ADD COLUMN email_verified INTEGER NOT NULL DEFAULT 0');
    if (!existingColumns.has('last_ip'))
        exports.db.exec('ALTER TABLE users ADD COLUMN last_ip TEXT');
    // Empty strings are not valid optional emails. Normalize old rows to NULL,
    // because SQLite UNIQUE permits multiple NULL values but not multiple ''.
    exports.db.exec("UPDATE users SET email = NULL WHERE email = ''");
    // Email index — NULL values are allowed for accounts without email.
    exports.db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_users_email ON users(email)');
}
ensureSchema();
// ── Users ────────────────────────────────────────────────────────────────────
const stmtGetByUsername = exports.db.prepare('SELECT * FROM users WHERE username = ?');
const stmtGetByEmail = exports.db.prepare('SELECT * FROM users WHERE email = ?');
const stmtGetById = exports.db.prepare('SELECT * FROM users WHERE id = ?');
const stmtCreateUser = exports.db.prepare('INSERT INTO users (username, password_hash, email, email_verified, created_at, last_ip) VALUES (?, ?, ?, ?, ?, ?)');
const stmtUpdatePassword = exports.db.prepare('UPDATE users SET password_hash = ? WHERE id = ?');
const stmtCountUsersByIp = exports.db.prepare('SELECT COUNT(*) as n FROM users WHERE last_ip = ? AND created_at > ?');
const stmtSetLastIp = exports.db.prepare('UPDATE users SET last_ip = ? WHERE id = ?');
const dbGetUserByUsername = (username) => stmtGetByUsername.get(username);
exports.dbGetUserByUsername = dbGetUserByUsername;
const dbGetUserByEmail = (email) => {
    const normalized = email?.trim().toLowerCase();
    if (!normalized)
        return undefined;
    return stmtGetByEmail.get(normalized);
};
exports.dbGetUserByEmail = dbGetUserByEmail;
const dbGetUserById = (id) => stmtGetById.get(id);
exports.dbGetUserById = dbGetUserById;
const dbCreateUser = (username, passwordHash, email, ip, emailVerified = 0) => {
    const normalizedEmail = email?.trim().toLowerCase() || null;
    const info = stmtCreateUser.run(username, passwordHash, normalizedEmail, emailVerified, Date.now(), ip);
    return stmtGetById.get(info.lastInsertRowid);
};
exports.dbCreateUser = dbCreateUser;
const dbUpdatePassword = (userId, passwordHash) => {
    stmtUpdatePassword.run(passwordHash, userId);
};
exports.dbUpdatePassword = dbUpdatePassword;
const dbCountUsersFromIpToday = (ip) => {
    const row = stmtCountUsersByIp.get(ip, Date.now() - 24 * 60 * 60 * 1000);
    return row.n;
};
exports.dbCountUsersFromIpToday = dbCountUsersFromIpToday;
const dbSetLastIp = (userId, ip) => {
    stmtSetLastIp.run(ip, userId);
};
exports.dbSetLastIp = dbSetLastIp;
// ── Pending registrations ────────────────────────────────────────────────────
const stmtUpsertPending = exports.db.prepare(`
  INSERT INTO pending_registrations (username, password_hash, email, ip, created_at)
  VALUES (?, ?, ?, ?, ?)
  ON CONFLICT(username) DO UPDATE SET
    password_hash = excluded.password_hash,
    email         = excluded.email,
    ip            = excluded.ip,
    created_at    = excluded.created_at
`);
const stmtUpsertPendingByEmail = exports.db.prepare(`
  INSERT INTO pending_registrations (username, password_hash, email, ip, created_at)
  VALUES (?, ?, ?, ?, ?)
  ON CONFLICT(email) DO UPDATE SET
    username       = excluded.username,
    password_hash  = excluded.password_hash,
    ip             = excluded.ip,
    created_at     = excluded.created_at
`);
const stmtGetPendingByUsername = exports.db.prepare('SELECT * FROM pending_registrations WHERE username = ?');
const stmtGetPendingByEmail = exports.db.prepare('SELECT * FROM pending_registrations WHERE email = ?');
const stmtDeletePending = exports.db.prepare('DELETE FROM pending_registrations WHERE id = ?');
const stmtCountPendingByIpToday = exports.db.prepare('SELECT COUNT(*) as n FROM pending_registrations WHERE ip = ? AND created_at > ?');
const stmtDeleteStalePending = exports.db.prepare('DELETE FROM pending_registrations WHERE created_at < ?');
const dbSavePendingRegistration = (username, passwordHash, email, ip) => {
    try {
        stmtUpsertPending.run(username, passwordHash, email, ip, Date.now());
    }
    catch {
        stmtUpsertPendingByEmail.run(username, passwordHash, email, ip, Date.now());
    }
};
exports.dbSavePendingRegistration = dbSavePendingRegistration;
const dbGetPendingByUsername = (username) => stmtGetPendingByUsername.get(username);
exports.dbGetPendingByUsername = dbGetPendingByUsername;
const dbGetPendingByEmail = (email) => stmtGetPendingByEmail.get(email);
exports.dbGetPendingByEmail = dbGetPendingByEmail;
const dbDeletePending = (id) => {
    stmtDeletePending.run(id);
};
exports.dbDeletePending = dbDeletePending;
const dbCountPendingFromIpToday = (ip) => {
    const row = stmtCountPendingByIpToday.get(ip, Date.now() - 24 * 60 * 60 * 1000);
    return row.n;
};
exports.dbCountPendingFromIpToday = dbCountPendingFromIpToday;
// ── Verification codes ───────────────────────────────────────────────────────
const stmtInsertCode = exports.db.prepare('INSERT INTO verification_codes (type, identifier, code, expires_at, created_at) VALUES (?, ?, ?, ?, ?)');
const stmtGetLatestCode = exports.db.prepare('SELECT * FROM verification_codes WHERE type = ? AND identifier = ? ORDER BY created_at DESC LIMIT 1');
const stmtDeleteCodes = exports.db.prepare('DELETE FROM verification_codes WHERE type = ? AND identifier = ?');
const stmtDeleteExpiredCodes = exports.db.prepare('DELETE FROM verification_codes WHERE expires_at < ?');
const dbSaveVerificationCode = (type, identifier, code) => {
    stmtDeleteCodes.run(type, identifier);
    stmtInsertCode.run(type, identifier, code, Date.now() + 10 * 60 * 1000, Date.now());
};
exports.dbSaveVerificationCode = dbSaveVerificationCode;
const dbGetLatestCode = (type, identifier) => stmtGetLatestCode.get(type, identifier);
exports.dbGetLatestCode = dbGetLatestCode;
const dbInvalidateCode = (id) => {
    stmtDeleteCodes.run(id);
};
exports.dbInvalidateCode = dbInvalidateCode;
// ── Periodic cleanup ─────────────────────────────────────────────────────────
function startDbCleanup() {
    const hourMs = 60 * 60 * 1000;
    setInterval(() => {
        try {
            stmtDeleteExpiredCodes.run(Date.now());
            stmtDeleteStalePending.run(Date.now() - 24 * 60 * 60 * 1000);
        }
        catch (err) {
            console.error('[DB] cleanup error:', err);
        }
    }, hourMs).unref();
}
//# sourceMappingURL=index.js.map