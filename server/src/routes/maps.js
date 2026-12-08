"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.MAX_MAP_BYTES = void 0;
exports.setupMapRoutes = setupMapRoutes;
const fs_1 = require("fs");
const promises_1 = require("fs/promises");
const promises_2 = require("stream/promises");
const map_js_1 = require("../bot/map.js");
exports.MAX_MAP_BYTES = 128 * 1024 * 1024;
async function requireAuth(req, reply) {
    try {
        await req.jwtVerify();
    }
    catch {
        return reply.code(401).send({ error: 'Unauthorized' });
    }
}
async function setupMapRoutes(app) {
    await (0, map_js_1.ensureMapsDir)();
    app.get('/api/maps/check', { preHandler: requireAuth }, async (req, reply) => {
        const name = (0, map_js_1.safeMapName)(String(req.query.name ?? ''));
        const size = Number(req.query.size);
        if (!name)
            return reply.code(400).send({ error: `Недопустимое имя карты: до ${map_js_1.MAP_NAME_MAX} символов, латиница/цифры, .w3x или .w3m` });
        return { exists: await (0, map_js_1.mapExists)(name, Number.isFinite(size) ? size : undefined), filename: name };
    });
    app.post('/api/maps/upload', { preHandler: requireAuth }, async (req, reply) => {
        const file = await req.file({ limits: { fileSize: exports.MAX_MAP_BYTES } });
        if (!file)
            return reply.code(400).send({ error: 'Файл не передан' });
        const name = (0, map_js_1.safeMapName)(file.filename);
        if (!name) {
            file.file.resume();
            return reply.code(400).send({ error: `Недопустимое имя карты: до ${map_js_1.MAP_NAME_MAX} символов, латиница/цифры, .w3x или .w3m` });
        }
        const tmp = (0, map_js_1.mapFilePath)(`${name}.part`);
        try {
            await (0, promises_2.pipeline)(file.file, (0, fs_1.createWriteStream)(tmp));
            if (file.file.truncated)
                throw new Error(`Карта больше ${exports.MAX_MAP_BYTES / 1024 / 1024} МБ`);
            const map = await (0, map_js_1.loadMapFile)(tmp, name);
            await (0, promises_1.rename)(tmp, (0, map_js_1.mapFilePath)(name));
            app.log.info({ name, size: map.data.length }, 'map uploaded');
            return { success: true, filename: name, title: map.title, players: map.slots.length, size: map.data.length };
        }
        catch (err) {
            await (0, promises_1.rm)(tmp, { force: true });
            app.log.warn({ err, name }, 'map upload rejected');
            return reply.code(422).send({ error: err.message });
        }
    });
    app.get('/api/maps/list', { preHandler: requireAuth }, async () => {
        const files = await (0, promises_1.readdir)(map_js_1.MAPS_DIR).catch(() => []);
        return { maps: files.filter((f) => /\.(w3x|w3m)$/i.test(f)) };
    });
}
//# sourceMappingURL=maps.js.map