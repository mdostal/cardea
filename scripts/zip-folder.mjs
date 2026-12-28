#!/usr/bin/env node
// zip-folder (PANT-3695): zips one folder with its Unix modes, so an app bundle built on Linux keeps its executable
// files executable when the Mac unpacks it. scripts/mac-app uses it where macOS's own ditto is not there, and
// scripts/windows-bundle.mjs (PANT-3726) zips the Windows bundle with it.
//
//   node scripts/zip-folder.mjs <parent folder> <name of the folder in it> <zip file>
//
// Deflate, no extra fields, entries in a fixed order with a fixed date, so the same files give the same zip.
// Entries are written one at a time, so a large folder is never held in memory. No zip64: a folder with more than
// 65,535 entries, or a zip over 4 GiB, is refused.

import { closeSync, lstatSync, openSync, readdirSync, readFileSync, writeSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateRawSync } from 'node:zlib';

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
export function crc32(buf) {
  let c = 0xffffffff;
  for (const byte of buf) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** Every entry under the folder, folders first in each level, names sorted. */
function walk(parent, rel) {
  const full = join(parent, rel);
  const stat = lstatSync(full);
  if (stat.isSymbolicLink()) throw new Error(`${rel} is a link; the zip holds none`);
  if (stat.isDirectory()) {
    const inner = readdirSync(full)
      .sort()
      .flatMap((n) => walk(parent, `${rel}/${n}`));
    return [{ rel: `${rel}/`, mode: 0o40755 }, ...inner];
  }
  return [{ rel, mode: 0o100000 | (stat.mode & 0o777) }];
}

// 1 January 2026, 00:00, in MS-DOS form.
const DOS_TIME = 0;
const DOS_DATE = ((2026 - 1980) << 9) | (1 << 5) | 1;
const MAX_ENTRIES = 0xffff;
const MAX_OFFSET = 0xffffffff;

/** Zips `<parent>/<name>` into `target`; returns the number of entries. */
export function zipFolder(parent, name, target) {
  const entries = walk(parent, name);
  if (entries.length > MAX_ENTRIES) {
    throw new Error(`${name} has ${entries.length} entries; a zip without zip64 holds at most ${MAX_ENTRIES}`);
  }
  const fd = openSync(target, 'w');
  const centrals = [];
  let offset = 0;
  try {
    for (const entry of entries) {
      const nameBuf = Buffer.from(entry.rel, 'utf8');
      const isDir = entry.rel.endsWith('/');
      const data = isDir ? Buffer.alloc(0) : readFileSync(join(parent, entry.rel));
      const packed = isDir ? data : deflateRawSync(data, { level: 9 });
      const method = isDir ? 0 : 8;
      const crc = isDir ? 0 : crc32(data);
      if (offset + 30 + nameBuf.length + packed.length > MAX_OFFSET) {
        throw new Error(`${name} makes a zip over 4 GiB, which needs zip64`);
      }
      const local = Buffer.alloc(30);
      local.writeUInt32LE(0x04034b50, 0);
      local.writeUInt16LE(20, 4);
      local.writeUInt16LE(0x0800, 6); // names are UTF-8
      local.writeUInt16LE(method, 8);
      local.writeUInt16LE(DOS_TIME, 10);
      local.writeUInt16LE(DOS_DATE, 12);
      local.writeUInt32LE(crc, 14);
      local.writeUInt32LE(packed.length, 18);
      local.writeUInt32LE(data.length, 22);
      local.writeUInt16LE(nameBuf.length, 26);
      local.writeUInt16LE(0, 28);
      writeSync(fd, local);
      writeSync(fd, nameBuf);
      if (packed.length > 0) writeSync(fd, packed);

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
      central.writeUInt32LE(data.length, 24);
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
    if (offset + centralBuf.length + 22 > MAX_OFFSET)
      throw new Error(`${name} makes a zip over 4 GiB, which needs zip64`);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(entries.length, 8);
    end.writeUInt16LE(entries.length, 10);
    end.writeUInt32LE(centralBuf.length, 12);
    end.writeUInt32LE(offset, 16);
    writeSync(fd, centralBuf);
    writeSync(fd, end);
  } finally {
    closeSync(fd);
  }
  return entries.length;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [parent, name, target] = process.argv.slice(2);
  if (!parent || !name || !target) {
    process.stderr.write('usage: zip-folder.mjs <parent folder> <folder name> <zip file>\n');
    process.exit(2);
  }
  zipFolder(parent, name, target);
}
