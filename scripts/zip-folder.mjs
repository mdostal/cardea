#!/usr/bin/env node
// zip-folder (PANT-3695): zips one folder with its Unix modes, so an app bundle built on Linux keeps its executable
// files executable when the Mac unpacks it. scripts/mac-app uses it where macOS's own ditto is not there.
//
//   node scripts/zip-folder.mjs <parent folder> <name of the folder in it> <zip file>
//
// Deflate, no extra fields, entries in a fixed order with a fixed date, so the same files give the same zip.

import { lstatSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { deflateRawSync } from 'node:zlib';

const [parent, name, target] = process.argv.slice(2);
if (!parent || !name || !target) {
  process.stderr.write('usage: zip-folder.mjs <parent folder> <folder name> <zip file>\n');
  process.exit(2);
}

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(buf) {
  let c = 0xffffffff;
  for (const byte of buf) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** Every entry under the folder, folders first in each level, names sorted. */
function walk(rel) {
  const full = join(parent, rel);
  const stat = lstatSync(full);
  if (stat.isSymbolicLink()) throw new Error(`${rel} is a link; the app holds none`);
  if (stat.isDirectory()) {
    const inner = readdirSync(full)
      .sort()
      .flatMap((n) => walk(`${rel}/${n}`));
    return [{ rel: `${rel}/`, mode: 0o40755, data: Buffer.alloc(0) }, ...inner];
  }
  return [{ rel, mode: 0o100000 | (stat.mode & 0o777), data: readFileSync(full) }];
}

// 1 January 2026, 00:00, in MS-DOS form.
const DOS_TIME = 0;
const DOS_DATE = ((2026 - 1980) << 9) | (1 << 5) | 1;

const locals = [];
const centrals = [];
let offset = 0;
for (const entry of walk(name)) {
  const nameBuf = Buffer.from(entry.rel, 'utf8');
  const isDir = entry.rel.endsWith('/');
  const packed = isDir ? Buffer.alloc(0) : deflateRawSync(entry.data, { level: 9 });
  const method = isDir ? 0 : 8;
  const crc = isDir ? 0 : crc32(entry.data);
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(20, 4);
  local.writeUInt16LE(0x0800, 6); // names are UTF-8
  local.writeUInt16LE(method, 8);
  local.writeUInt16LE(DOS_TIME, 10);
  local.writeUInt16LE(DOS_DATE, 12);
  local.writeUInt32LE(crc, 14);
  local.writeUInt32LE(packed.length, 18);
  local.writeUInt32LE(entry.data.length, 22);
  local.writeUInt16LE(nameBuf.length, 26);
  local.writeUInt16LE(0, 28);
  locals.push(local, nameBuf, packed);

  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE((3 << 8) | 20, 4); // made by Unix, so the mode below is read
  central.writeUInt16LE(20, 6);
  central.writeUInt16LE(0x0800, 8);
  central.writeUInt16LE(method, 10);
  central.writeUInt16LE(DOS_TIME, 12);
  central.writeUInt16LE(DOS_DATE, 14);
  central.writeUInt32LE(crc, 16);
  central.writeUInt32LE(packed.length, 20);
  central.writeUInt32LE(entry.data.length, 24);
  central.writeUInt16LE(nameBuf.length, 28);
  central.writeUInt16LE(0, 30);
  central.writeUInt16LE(0, 32);
  central.writeUInt16LE(0, 34);
  central.writeUInt16LE(0, 36);
  central.writeUInt32LE(((entry.mode << 16) | (isDir ? 0x10 : 0)) >>> 0, 38);
  central.writeUInt32LE(offset, 42);
  centrals.push(central, nameBuf);
  offset += local.length + nameBuf.length + packed.length;
}
const centralBuf = Buffer.concat(centrals);
const end = Buffer.alloc(22);
end.writeUInt32LE(0x06054b50, 0);
end.writeUInt16LE(centrals.length / 2, 8);
end.writeUInt16LE(centrals.length / 2, 10);
end.writeUInt32LE(centralBuf.length, 12);
end.writeUInt32LE(offset, 16);
writeFileSync(target, Buffer.concat([...locals, centralBuf, end]));
