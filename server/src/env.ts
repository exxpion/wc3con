// Loads server/.env into process.env without extra dependencies.
// Must be the FIRST import of every entry point (index.ts, bot/index.ts): ES module imports
// are evaluated before the importing file's own code, so modules that read process.env at
// load time (e.g. bot/map.ts: MAPS_DIR, BOT_DATA_DIR) only see the .env values when this
// file has already run. Variables already present in the real environment always win.
import { existsSync, readFileSync } from 'fs';
import path from 'path';

const envPath = path.resolve(process.cwd(), '.env');
if (existsSync(envPath)) {
  for (const line of readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (match && process.env[match[1]] === undefined) process.env[match[1]] = match[2].replace(/^['"]|['"]$/g, '');
  }
}
