// Extracts common.j and blizzard.j from a Warcraft III 1.26 installation into bot-data/.
// Usage: node scripts/extract-war3-scripts.mjs "<path to Warcraft III folder>"
import { MpqArchive } from 'stormlib-js/browser';
import { mkdirSync, readFileSync, writeFileSync } from 'fs';
import path from 'path';

const dir = process.argv[2];
if (!dir) { console.error('Usage: node scripts/extract-war3-scripts.mjs "<Warcraft III folder>"'); process.exit(1); }
const out = process.env.BOT_DATA_DIR || path.join(process.cwd(), 'bot-data');
mkdirSync(out, { recursive: true });

const archives = ['War3Patch.mpq', 'War3x.mpq', 'war3.mpq'];
for (const [src, dst] of [['Scripts\\common.j', 'common.j'], ['Scripts\\Blizzard.j', 'blizzard.j']]) {
  let done = false;
  for (const name of archives) {
    let mpq;
    try { mpq = MpqArchive.openFromBuffer(readFileSync(path.join(dir, name))); } catch (e) { console.error(`${name}: ${e.message}`); continue; }
    try {
      if (mpq.hasFile(src)) {
        writeFileSync(path.join(out, dst), mpq.extractFile(src));
        console.log(`${dst} <- ${name}`);
        done = true;
        break;
      }
    } finally { mpq.close(); }
  }
  if (!done) { console.error(`${src} not found in ${archives.join(', ')}`); process.exit(1); }
}
