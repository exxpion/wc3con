import { FastifyInstance, FastifyRequest } from 'fastify';
import { MultipartFile } from '@fastify/multipart';
import { createWriteStream } from 'fs';
import { pipeline } from 'stream/promises';
import path from 'path';
import { ensureMapsDir, getMapPath, parseMapInfo } from '../bot/map-parser.js';

export async function setupMapRoutes(app: FastifyInstance) {
  await ensureMapsDir();

  app.post('/api/maps/upload', {
    preHandler: async (req, reply) => {
      try {
        const token = req.headers.authorization?.replace('Bearer ', '');
        if (!token) throw new Error('No token');
        await app.jwt.verify(token);
      } catch {
        reply.code(401).send({ error: 'Unauthorized' });
      }
    },
  }, async (req: FastifyRequest, reply) => {
    const data: MultipartFile | undefined = await (req as any).file();
    if (!data) return reply.code(400).send({ error: 'No file uploaded' });
    
    const filename = data.filename;
    if (!filename.match(/\.(w3x|w3m)$/i)) {
      return reply.code(400).send({ error: 'Only .w3x and .w3m files allowed' });
    }

    const safeName = path.basename(filename);
    const mapPath = getMapPath(safeName);
    
    try {
      await pipeline(data.file, createWriteStream(mapPath));
      const info = await parseMapInfo(mapPath);
      if (!info) return reply.code(400).send({ error: 'Invalid map file' });
      
      return {
        success: true,
        filename: safeName,
        name: info.name,
        author: info.author,
        players: info.players,
      };
    } catch (err: any) {
      app.log.error({ err }, 'Map upload failed');
      return reply.code(500).send({ error: 'Upload failed' });
    }
  });

  app.get('/api/maps/list', {
    preHandler: async (req, reply) => {
      try {
        const token = req.headers.authorization?.replace('Bearer ', '');
        if (!token) throw new Error('No token');
        await app.jwt.verify(token);
      } catch {
        reply.code(401).send({ error: 'Unauthorized' });
      }
    },
  }, async (req, reply) => {
    const { readdir } = await import('fs/promises');
    try {
      const files = await readdir(getMapPath(''));
      const maps = files.filter((f) => /\.(w3x|w3m)$/i.test(f));
      return { maps };
    } catch {
      return { maps: [] };
    }
  });
}
