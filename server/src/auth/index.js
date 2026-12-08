"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.setupAuthRoutes = setupAuthRoutes;
const bcrypt_1 = __importDefault(require("bcrypt"));
const index_js_1 = require("../db/index.js");
const mailer_js_1 = require("../mailer.js");
const SALT_ROUNDS = 10;
const CODE_LENGTH = 6;
const IP_DAILY_LIMIT = 3;
// Подтверждение регистрации и сброс пароля по почте.
// По умолчанию ВЫКЛЮЧЕНО (SMTP на сервере недоступен). Чтобы вернуть —
// поставьте REQUIRE_EMAIL_VERIFICATION=true в .env и настройте SMTP_*.
const requireEmailVerification = () => process.env.REQUIRE_EMAIL_VERIFICATION === 'true';
function getClientIp(request) {
    const forwarded = request.headers['x-forwarded-for'];
    if (typeof forwarded === 'string')
        return forwarded.split(',')[0].trim();
    return request.ip ?? '0.0.0.0';
}
function generateCode() {
    return String(Math.floor(100000 + Math.random() * 900000));
}
function validateEmail(email) {
    return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email);
}
async function setupAuthRoutes(app) {
    app.post('/api/auth/register/start', async (request, reply) => {
        const { username, password } = request.body ?? {};
        const emailInput = typeof request.body?.email === 'string' ? request.body.email.trim() : '';
        const email = emailInput ? emailInput.toLowerCase() : undefined;
        const ip = getClientIp(request);
        if (!username || !password) {
            return reply.code(400).send({ error: 'Укажите логин и пароль' });
        }
        if (username.length < 3 || username.length > 20) {
            return reply.code(400).send({ error: 'Логин: от 3 до 20 символов' });
        }
        if (!/^[a-zA-Z0-9_]+$/.test(username)) {
            return reply.code(400).send({ error: 'Логин: только латиница, цифры и _' });
        }
        if (password.length < 6) {
            return reply.code(400).send({ error: 'Пароль: минимум 6 символов' });
        }
        // Дубли
        if ((0, index_js_1.dbGetUserByUsername)(username)) {
            return reply.code(409).send({ error: 'Такой логин уже занят' });
        }
        if (email && (0, index_js_1.dbGetUserByEmail)(email)) {
            return reply.code(409).send({ error: 'Этот email уже используется' });
        }
        // Rate limit: не более IP_DAILY_LIMIT завершённых + незавершённых регистраций с одного IP за 24ч
        const completedToday = (0, index_js_1.dbCountUsersFromIpToday)(ip);
        const pendingToday = (0, index_js_1.dbCountPendingFromIpToday)(ip);
        if (completedToday + pendingToday >= IP_DAILY_LIMIT) {
            return reply.code(429).send({ error: `С одного IP можно создать не более ${IP_DAILY_LIMIT} аккаунтов в сутки` });
        }
        const passwordHash = await bcrypt_1.default.hash(password, SALT_ROUNDS);
        // Почта временно отключена: создаём аккаунт сразу, без кода подтверждения.
        if (!requireEmailVerification()) {
            if (email && !validateEmail(email)) {
                return reply.code(400).send({ error: 'Укажите корректный email или оставьте поле пустым' });
            }
            const user = (0, index_js_1.dbCreateUser)(username, passwordHash, email ?? null, ip, 0);
            const token = app.jwt.sign({ userId: user.id, username: user.username });
            return reply.send({ ok: true, token, user: { id: user.id, username: user.username } });
        }
        if (!email || !validateEmail(email)) {
            return reply.code(400).send({ error: 'Укажите корректный email' });
        }
        (0, index_js_1.dbSavePendingRegistration)(username, passwordHash, email, ip);
        const code = generateCode();
        (0, index_js_1.dbSaveVerificationCode)('register', username, code);
        try {
            await (0, mailer_js_1.sendVerificationCode)(email, code);
        }
        catch (err) {
            console.error('[MAIL] Failed to send verification code:', err);
            return reply.code(500).send({ error: 'Не удалось отправить письмо. Проверьте email.' });
        }
        return reply.send({ ok: true });
    });
    // ── POST /api/auth/register/confirm ──────────────────────────────────────
    app.post('/api/auth/register/confirm', async (request, reply) => {
        const { username, code } = request.body ?? {};
        const ip = getClientIp(request);
        if (!username || !code) {
            return reply.code(400).send({ error: 'Укажите логин и код' });
        }
        const pending = (0, index_js_1.dbGetPendingByUsername)(username);
        if (!pending) {
            return reply.code(400).send({ error: 'Регистрация не найдена. Начните заново.' });
        }
        const record = (0, index_js_1.dbGetLatestCode)('register', username);
        if (!record) {
            return reply.code(400).send({ error: 'Код не найден. Начните регистрацию заново.' });
        }
        if (Date.now() > record.expires_at) {
            return reply.code(400).send({ error: 'Код истёк. Начните регистрацию заново.' });
        }
        if (record.code !== code.trim()) {
            return reply.code(400).send({ error: 'Неверный код' });
        }
        // Финальная проверка дублей (могло измениться пока ждали)
        if ((0, index_js_1.dbGetUserByUsername)(username)) {
            return reply.code(409).send({ error: 'Такой логин уже занят' });
        }
        if ((0, index_js_1.dbGetUserByEmail)(pending.email)) {
            return reply.code(409).send({ error: 'Этот email уже используется' });
        }
        const user = (0, index_js_1.dbCreateUser)(username, pending.password_hash, pending.email, ip, 1);
        const token = app.jwt.sign({ userId: user.id, username: user.username });
        return reply.send({ token, user: { id: user.id, username: user.username } });
    });
    // ── POST /api/auth/login ──────────────────────────────────────────────────
    app.post('/api/auth/login', async (request, reply) => {
        const { username, password } = request.body ?? {};
        if (!username || !password) {
            return reply.code(400).send({ error: 'Укажите логин и пароль' });
        }
        const user = (0, index_js_1.dbGetUserByUsername)(username);
        if (!user) {
            return reply.code(401).send({ error: 'Неверный логин или пароль' });
        }
        const ok = await bcrypt_1.default.compare(password, user.password_hash);
        if (!ok) {
            return reply.code(401).send({ error: 'Неверный логин или пароль' });
        }
        const token = app.jwt.sign({ userId: user.id, username: user.username });
        return reply.send({ token, user: { id: user.id, username: user.username } });
    });
    // ── POST /api/auth/forgot-password ───────────────────────────────────────
    app.post('/api/auth/forgot-password', async (request, reply) => {
        const { email } = request.body ?? {};
        if (!requireEmailVerification()) {
            return reply.code(503).send({ error: 'Сброс пароля по почте временно отключён. Обратитесь к администратору.' });
        }
        if (!email || !validateEmail(email)) {
            return reply.code(400).send({ error: 'Укажите корректный email' });
        }
        const user = (0, index_js_1.dbGetUserByEmail)(email);
        // Не раскрываем, есть ли email в базе
        if (!user) {
            return reply.send({ ok: true });
        }
        const code = generateCode();
        (0, index_js_1.dbSaveVerificationCode)('reset', email, code);
        try {
            await (0, mailer_js_1.sendPasswordResetCode)(email, code);
        }
        catch (err) {
            console.error('[MAIL] Failed to send password reset code:', err);
            return reply.code(500).send({ error: 'Не удалось отправить письмо' });
        }
        return reply.send({ ok: true });
    });
    // ── POST /api/auth/reset-password ────────────────────────────────────────
    app.post('/api/auth/reset-password', async (request, reply) => {
        const { email, code, newPassword } = request.body ?? {};
        if (!email || !code || !newPassword) {
            return reply.code(400).send({ error: 'Укажите email, код и новый пароль' });
        }
        if (newPassword.length < 6) {
            return reply.code(400).send({ error: 'Новый пароль: минимум 6 символов' });
        }
        const user = (0, index_js_1.dbGetUserByEmail)(email);
        if (!user) {
            return reply.code(400).send({ error: 'Аккаунт с таким email не найден' });
        }
        const record = (0, index_js_1.dbGetLatestCode)('reset', email);
        if (!record) {
            return reply.code(400).send({ error: 'Код не найден. Запросите новый.' });
        }
        if (Date.now() > record.expires_at) {
            return reply.code(400).send({ error: 'Код истёк. Запросите новый.' });
        }
        if (record.code !== code.trim()) {
            return reply.code(400).send({ error: 'Неверный код' });
        }
        const hash = await bcrypt_1.default.hash(newPassword, SALT_ROUNDS);
        (0, index_js_1.dbUpdatePassword)(user.id, hash);
        return reply.send({ ok: true });
    });
    // ── GET /api/auth/verify ──────────────────────────────────────────────────
    app.get('/api/auth/verify', async (request, reply) => {
        try {
            await request.jwtVerify();
            return reply.send({ valid: true, user: request.user });
        }
        catch {
            return reply.code(401).send({ valid: false });
        }
    });
}
//# sourceMappingURL=index.js.map