/**
 * UX-126: generate opaque PWA / apple-touch PNG icons from house colours.
 * Never hand-edit the PNGs — re-run this script.
 */
import { createHash } from "node:crypto";
import { deflateSync } from "node:zlib";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const BUTTERCUP = [0xf5, 0xc4, 0x00] as const;
const INK = [0x1a, 0x1a, 0x18] as const;

function crc32(data: Uint8Array): number {
  let c = 0xffffffff;
  for (const byte of data) {
    c ^= byte;
    for (let i = 0; i < 8; i++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Uint8Array): Buffer {
  const typeBuf = Buffer.from(type, "ascii");
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([typeBuf, Buffer.from(data)]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

/** Solid buttercup with a centred ink mark (safe for maskable when inset). */
function png(size: number, insetRatio = 0): Buffer {
  const rows: Buffer[] = [];
  const mark = Math.floor(size * 0.28);
  const inset = Math.floor(size * insetRatio);
  const cx = size / 2;
  const cy = size / 2;
  for (let y = 0; y < size; y++) {
    const row = Buffer.alloc(1 + size * 3);
    row[0] = 0;
    for (let x = 0; x < size; x++) {
      const inSafe = x >= inset && x < size - inset && y >= inset && y < size - inset;
      const dx = x - cx;
      const dy = y - cy;
      const inMark = inSafe && Math.abs(dx) < mark / 2 && Math.abs(dy) < mark / 2;
      const [r, g, b] = inMark ? INK : BUTTERCUP;
      const i = 1 + x * 3;
      row[i] = r;
      row[i + 1] = g;
      row[i + 2] = b;
    }
    rows.push(row);
  }
  const raw = Buffer.concat(rows);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw, { level: 9 })),
    chunk("IEND", new Uint8Array()),
  ]);
}

const outDir = join(fileURLToPath(new URL("..", import.meta.url)), "public");
mkdirSync(outDir, { recursive: true });
const files: [string, Buffer][] = [
  ["apple-touch-icon.png", png(180)],
  ["icon-192.png", png(192)],
  ["icon-512.png", png(512)],
  ["icon-maskable-512.png", png(512, 0.2)],
];
for (const [name, body] of files) {
  const path = join(outDir, name);
  writeFileSync(path, body);
  const hash = createHash("sha256").update(body).digest("hex").slice(0, 12);
  console.log(`Wrote ${name} (${body.length} bytes, ${hash})`);
}
