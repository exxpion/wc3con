"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const fastify_1 = __importDefault(require("fastify"));
const expbot_js_1 = require("./expbot.js");
const map_js_1 = require("./map.js");
const HTTP_PORT = Number(process.env.BOT_HTTP_PORT ?? 6120);
const bot = new expbot_js_1.ExpBot();
const app = (0, fastify_1.default)({ logger: true });
app.post('/create', async (req, reply) => {
    const { name, mapFile } = req.body ?? {};
    if (typeof name !== 'string' || !name || typeof mapFile !== 'string' || !mapFile) {
        return reply.code(400).send({ error: 'name and mapFile required' });
    }
    try {
        const info = await bot.createGame(name.slice(0, 31), mapFile);
        return { success: true, ...info };
    }
    catch (err) {
        app.log.warn({ err }, 'create game failed');
        return reply.code(422).send({ error: err.message });
    }
});
app.post('/close', async () => {
    bot.closeGame();
    return { success: true };
});
app.get('/status', async () => bot.getStatus());
app.get('/health', async () => ({ status: 'ok' }));
async function start() {
    try {
        await (0, map_js_1.ensureMapsDir)();
        await bot.start();
        await app.listen({ port: HTTP_PORT, host: '127.0.0.1' });
        console.log(`[ExpBot HTTP] listening on 127.0.0.1:${HTTP_PORT}`);
    }
    catch (err) {
        app.log.error(err);
        process.exit(1);
    }
}
const shutdown = () => { bot.stop(); app.close(); process.exit(0); };
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
start();
//# sourceMappingURL=index.js.map