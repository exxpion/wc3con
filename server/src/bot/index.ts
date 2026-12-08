import '../env.js'; // must stay first: the bot process reads BOT_*/MAPS_DIR from .env too
import Fastify from 'fastify';
import { ExpBot } from './expbot.js';
import { ensureMapsDir } from './map.js';

const HTTP_PORT = Number(process.env.BOT_HTTP_PORT ?? 6120);
const bot = new ExpBot();

const app = Fastify({ logger: true });

app.post<{ Body: { name: string; mapFile: string } }>('/create', async (req, reply) => {
  const { name, mapFile } = req.body ?? ({} as any);
  if (typeof name !== 'string' || !name || typeof mapFile !== 'string' || !mapFile) {
    return reply.code(400).send({ error: 'name and mapFile required' });
  }
  try {
    const info = await bot.createGame(name.slice(0, 31), mapFile);
    return { success: true, ...info };
  } catch (err) {
    app.log.warn({ err }, 'create game failed');
    return reply.code(422).send({ error: (err as Error).message });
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
    await ensureMapsDir();
    await bot.start();
    await app.listen({ port: HTTP_PORT, host: '127.0.0.1' });
    console.log(`[ExpBot HTTP] listening on 127.0.0.1:${HTTP_PORT}`);
  } catch (err) {
    app.log.error(err);
    process.exit(1);
  }
}

const shutdown = () => { bot.stop(); app.close(); process.exit(0); };
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

start();
