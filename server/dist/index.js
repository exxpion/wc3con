import './env.js'; // must stay first: loads .env before the other modules read process.env
import { createRequire } from 'module';
import Fastify from 'fastify';
import cors from '@fastify/cors';
import jwt from '@fastify/jwt';
import multipart from '@fastify/multipart';
import { setupAuthRoutes } from './auth/index.js';
import { setupMapRoutes } from './routes/maps.js';
import { setupWebSocketServer } from './ws/index.js';
import { startDbCleanup } from './db/index.js';
import { initMailer } from './mailer.js';
// Init mailer after .env is loaded
initMailer();
// pino-pretty is a devDependency: use it only when it is actually installed, so a server
// started without dev packages (npm ci --omit=dev) or with a missing .env still boots.
function prettyLoggerAvailable() {
    if (process.env.NODE_ENV === 'production')
        return false;
    try {
        createRequire(import.meta.url).resolve('pino-pretty');
        return true;
    }
    catch {
        return false;
    }
}
const app = Fastify({
    logger: prettyLoggerAvailable()
        ? {
            level: 'info',
            transport: {
                target: 'pino-pretty',
                options: { translateTime: 'HH:MM:ss Z', ignore: 'pid,hostname' },
            },
        }
        : { level: 'info' },
});
const JWT_SECRET = process.env.JWT_SECRET;
if (!JWT_SECRET || JWT_SECRET.length < 32 || JWT_SECRET.includes('change-this-secret')) {
    throw new Error('JWT_SECRET must be set to a unique random value of at least 32 characters');
}
const jwtSecret = JWT_SECRET;
async function start() {
    try {
        await app.register(cors, { origin: true, credentials: true });
        await app.register(jwt, { secret: jwtSecret });
        await app.register(multipart, { limits: { fileSize: 128 * 1024 * 1024 } });
        setupAuthRoutes(app);
        await setupMapRoutes(app);
        setupWebSocketServer(app);
        startDbCleanup();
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