"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const fs_1 = require("fs");
const path_1 = __importDefault(require("path"));
const fastify_1 = __importDefault(require("fastify"));
const cors_1 = __importDefault(require("@fastify/cors"));
const jwt_1 = __importDefault(require("@fastify/jwt"));
const multipart_1 = __importDefault(require("@fastify/multipart"));
const index_js_1 = require("./auth/index.js");
const maps_js_1 = require("./routes/maps.js");
const index_js_2 = require("./ws/index.js");
const index_js_3 = require("./db/index.js");
const mailer_js_1 = require("./mailer.js");
// Load a local .env file without adding a runtime dependency. Existing process
// environment variables always take precedence.
const envPath = path_1.default.resolve(process.cwd(), '.env');
if ((0, fs_1.existsSync)(envPath)) {
    for (const line of (0, fs_1.readFileSync)(envPath, 'utf8').split(/\r?\n/)) {
        const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
        if (match && process.env[match[1]] === undefined)
            process.env[match[1]] = match[2].replace(/^['"]|['"]$/g, '');
    }
}
// Init mailer after .env is loaded
(0, mailer_js_1.initMailer)();
const app = (0, fastify_1.default)({
    logger: process.env.NODE_ENV === 'production'
        ? { level: 'info' }
        : {
            level: 'info',
            transport: {
                target: 'pino-pretty',
                options: { translateTime: 'HH:MM:ss Z', ignore: 'pid,hostname' },
            },
        },
});
const JWT_SECRET = process.env.JWT_SECRET;
if (!JWT_SECRET || JWT_SECRET.length < 32 || JWT_SECRET.includes('change-this-secret')) {
    throw new Error('JWT_SECRET must be set to a unique random value of at least 32 characters');
}
const jwtSecret = JWT_SECRET;
async function start() {
    try {
        await app.register(cors_1.default, { origin: true, credentials: true });
        await app.register(jwt_1.default, { secret: jwtSecret });
        await app.register(multipart_1.default, { limits: { fileSize: 128 * 1024 * 1024 } });
        (0, index_js_1.setupAuthRoutes)(app);
        await (0, maps_js_1.setupMapRoutes)(app);
        (0, index_js_2.setupWebSocketServer)(app);
        (0, index_js_3.startDbCleanup)();
        app.get('/health', async () => ({ status: 'ok', timestamp: Date.now() }));
        const PORT = process.env.PORT ? parseInt(process.env.PORT) : 3000;
        const HOST = process.env.HOST || '0.0.0.0';
        await app.listen({ port: PORT, host: HOST });
        console.log(`Server running on http://${HOST}:${PORT}`);
        console.log(`WebSocket available on ws://${HOST}:${PORT}/ws`);
    }
    catch (err) {
        app.log.error(err);
        process.exit(1);
    }
}
start();
//# sourceMappingURL=index.js.map