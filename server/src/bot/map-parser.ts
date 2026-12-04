import { createReadStream } from 'fs';
import { mkdir, access, constants } from 'fs/promises';
import path from 'path';
import unzipper from 'unzipper';

export interface MapInfo {
  name: string;
  author: string;
  description: string;
  players: number;
  width: number;
  height: number;
}

const MAPS_DIR = process.env.MAPS_DIR || path.join(process.cwd(), 'maps');

export async function ensureMapsDir(): Promise<void> {
  try {
    await access(MAPS_DIR, constants.R_OK | constants.W_OK);
  } catch {
    await mkdir(MAPS_DIR, { recursive: true });
  }
}

export function getMapPath(filename: string): string {
  return path.join(MAPS_DIR, filename);
}

export async function parseMapInfo(mapPath: string): Promise<MapInfo | null> {
  try {
    const directory = await unzipper.Open.file(mapPath);
    const w3iFile = directory.files.find((f: any) => f.path === 'war3map.w3i');
    if (!w3iFile) return null;
    const buffer = await w3iFile.buffer();
    
    // war3map.w3i format for 1.26 (simplified)
    let offset = 0;
    const fileVersion = buffer.readUInt32LE(offset); offset += 4;
    if (fileVersion !== 18 && fileVersion !== 25) return null; // 1.26 uses version 18 or 25
    
    const mapVersion = buffer.readUInt32LE(offset); offset += 4;
    const editorVersion = buffer.readUInt32LE(offset); offset += 4;
    
    // Map name (null-terminated string)
    const nameEnd = buffer.indexOf(0, offset);
    const name = buffer.toString('utf8', offset, nameEnd);
    offset = nameEnd + 1;
    
    // Author (null-terminated)
    const authorEnd = buffer.indexOf(0, offset);
    const author = buffer.toString('utf8', offset, authorEnd);
    offset = authorEnd + 1;
    
    // Description (null-terminated)
    const descEnd = buffer.indexOf(0, offset);
    const description = buffer.toString('utf8', offset, descEnd);
    offset = descEnd + 1;
    
    // Players suggested (null-terminated)
    const playersEnd = buffer.indexOf(0, offset);
    const playersStr = buffer.toString('utf8', offset, playersEnd);
    offset = playersEnd + 1;
    
    // Skip camera bounds (8 floats = 32 bytes)
    offset += 32;
    
    // Width and height
    const width = buffer.readUInt32LE(offset); offset += 4;
    const height = buffer.readUInt32LE(offset); offset += 4;
    
    return {
      name: name || 'Unknown Map',
      author: author || 'Unknown',
      description: description || '',
      players: parseInt(playersStr) || 12,
      width,
      height,
    };
  } catch (err) {
    console.error('[MapParser] failed to parse:', err);
    return null;
  }
}
