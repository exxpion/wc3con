import Fastify from 'fastify';
import { ExpBot } from './expbot.js';
import { ensureMapsDir } from './map-parser.js';

const HTTP_PORT = Number(process.env.BOT_HTTP_PORT ?? 6120);
const bot = new ExpBot();

const app = Fastify({ logger: true });

app.post<{ Body: { name: string; mapPath: string; mapName: string; maxPlayers?: number } }>('/create', async (req, reply) => {
  const { name, mapPath, mapName, maxPlayers } = req.body;
  if (!name || !mapPath || !mapName) return reply.code(400).send({ error: 'name, mapPath, mapName required' });
  bot.createGame(name, mapPath, mapName, maxPlayers ?? 12);
  return { success: true };
});

app.post('/close', async (req, reply) => {
  bot.closeGame();
  return { success: true };
});

app.get('/status', async (req, reply) => {
  return bot.getStatus();
});

app.get('/health', async (req, reply) => {
  return { status: 'ok' };
});

async function start() {
  try {
    await ensureMapsDir();
    await bot.start();
    await app.listen({ port: HTTP_PORT, host: '127.0.0.1' });
    console.log(`[ExpBot HTTP] listening on 127.0.0.1:${HTTP_PORT}`);
  } catch (err) {
    app.log.error(err);
    process.exit(1);
  }
}

process.on('SIGTERM', () => {
  bot.stop();
  app.close();
  process.exit(0);
});

process.on('SIGINT', () => {
  bot.stop();
  app.close();
  process.exit(0);
});

start();
