import { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { createWriteStream } from 'fs';
import { rename, rm, readdir } from 'fs/promises';
import { pipeline } from 'stream/promises';
import { ensureMapsDir, loadMapFile, mapExists, mapFilePath, safeMapName, MAPS_DIR, MAP_NAME_MAX } from '../bot/map.js';

export const MAX_MAP_BYTES = 128 * 1024 * 1024;

async function requireAuth(req: FastifyRequest, reply: FastifyReply) {
  try {
    await req.jwtVerify();
  } catch {
    return reply.code(401).send({ error: 'Unauthorized' });
  }
}

export async function setupMapRoutes(app: FastifyInstance) {
  await ensureMapsDir();

  app.get<{ Querystring: { name?: string; size?: string } }>('/api/maps/check', { preHandler: requireAuth }, async (req, reply) => {
    const name = safeMapName(String(req.query.name ?? ''));
    const size = Number(req.query.size);
    if (!name) return reply.code(400).send({ error: `Недопустимое имя карты: до ${MAP_NAME_MAX} символов, латиница/цифры, .w3x или .w3m` });
    return { exists: await mapExists(name, Number.isFinite(size) ? size : undefined), filename: name };
  });

  app.post('/api/maps/upload', { preHandler: requireAuth }, async (req, reply) => {
    const file = await (req as any).file({ limits: { fileSize: MAX_MAP_BYTES } });
    if (!file) return reply.code(400).send({ error: 'Файл не передан' });
    const name = safeMapName(file.filename);
    if (!name) {
      file.file.resume();
      return reply.code(400).send({ error: `Недопустимое имя карты: до ${MAP_NAME_MAX} символов, латиница/цифры, .w3x или .w3m` });
    }
    const tmp = mapFilePath(`${name}.part`);
    try {
      await pipeline(file.file, createWriteStream(tmp));
      if (file.file.truncated) throw new Error(`Карта больше ${MAX_MAP_BYTES / 1024 / 1024} МБ`);
      const map = await loadMapFile(tmp, name);
      await rename(tmp, mapFilePath(name));
      app.log.info({ name, size: map.data.length }, 'map uploaded');
      return { success: true, filename: name, title: map.title, players: map.slots.length, size: map.data.length };
    } catch (err) {
      await rm(tmp, { force: true });
      app.log.warn({ err, name }, 'map upload rejected');
      return reply.code(422).send({ error: (err as Error).message });
    }
  });

  app.get('/api/maps/list', { preHandler: requireAuth }, async () => {
    const files = await readdir(MAPS_DIR).catch(() => [] as string[]);
    return { maps: files.filter((f) => /\.(w3x|w3m)$/i.test(f)) };
  });
}
