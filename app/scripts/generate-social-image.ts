/**
 * SEO-6: generate the default link-preview image (public/social-default.png, 1200×630) from house colours.
 * A shelf of book spines on buttercup, with no library name, so any instance can use it.
 * Staff can replace it per instance in Settings. Never hand-edit the PNG — re-run this script.
 */
import { createHash } from "node:crypto";
import { deflateSync } from "node:zlib";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

type Rgb = readonly [number, number, number];
const hex = (value: string): Rgb => [0, 2, 4].map((i) => parseInt(value.slice(1 + i, 3 + i), 16)) as unknown as Rgb;
const BUTTERCUP = hex("#F5C400");
const INK = hex("#1A1A18");
const RECEIPT = hex("#F6F5F1");
const WHITE = hex("#FFFFFF");
const CONCRETE = hex("#D9D6CF");
const MUTED = hex("#55534D");

const WIDTH = 1200;
const HEIGHT = 630;
const pixels = new Uint8Array(WIDTH * HEIGHT * 3);

function rect(x: number, y: number, w: number, h: number, colour: Rgb): void {
  for (let row = Math.max(0, y); row < Math.min(HEIGHT, y + h); row++) {
    for (let col = Math.max(0, x); col < Math.min(WIDTH, x + w); col++) {
      const i = (row * WIDTH + col) * 3;
      pixels[i] = colour[0];
      pixels[i + 1] = colour[1];
      pixels[i + 2] = colour[2];
    }
  }
}

// Deterministic pseudo-random so the PNG is reproducible.
let seed = 7;
function random(): number {
  seed = (seed * 1103515245 + 12345) % 2147483648;
  return seed / 2147483648;
}

rect(0, 0, WIDTH, HEIGHT, BUTTERCUP);

const shelfY = 500;
const spineColours: Rgb[] = [INK, RECEIPT, INK, WHITE, MUTED, INK, CONCRETE, RECEIPT];
const spines: { w: number; h: number; colour: Rgb }[] = [];
let total = 0;
while (total < 760) {
  const w = 34 + Math.floor(random() * 38);
  const h = 230 + Math.floor(random() * 150);
  const colour = spineColours[spines.length % spineColours.length]!;
  spines.push({ w, h, colour });
  total += w + 6;
}
let x = Math.floor((WIDTH - total) / 2);
for (const spine of spines) {
  const top = shelfY - spine.h;
  rect(x, top, spine.w, spine.h, spine.colour);
  const band = spine.colour === INK || spine.colour === MUTED ? BUTTERCUP : INK;
  // Two thin bands near the top and one near the foot, like a cloth binding.
  rect(x, top + 22, spine.w, 5, band);
  rect(x, top + 34, spine.w, 5, band);
  rect(x, shelfY - 30, spine.w, 5, band);
  // A short title block on the wider spines.
  if (spine.w > 50) rect(x + Math.floor(spine.w / 2) - 4, top + 60, 8, Math.floor(spine.h * 0.35), band);
  x += spine.w + 6;
}
rect(0, shelfY, WIDTH, 16, INK);

function crc32(data: Uint8Array): number {
  let c = 0xffffffff;
  for (const byte of data) {
    c ^= byte;
    for (let i = 0; i < 8; i++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Uint8Array): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "ascii"), Buffer.from(data)]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

const rows: Buffer[] = [];
for (let y = 0; y < HEIGHT; y++) {
  rows.push(Buffer.concat([Buffer.from([0]), Buffer.from(pixels.subarray(y * WIDTH * 3, (y + 1) * WIDTH * 3))]));
}
const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(WIDTH, 0);
ihdr.writeUInt32BE(HEIGHT, 4);
ihdr[8] = 8;
ihdr[9] = 2;
const body = Buffer.concat([
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
  chunk("IHDR", ihdr),
  chunk("IDAT", deflateSync(Buffer.concat(rows), { level: 9 })),
  chunk("IEND", new Uint8Array()),
]);
const path = join(fileURLToPath(new URL("..", import.meta.url)), "public", "social-default.png");
writeFileSync(path, body);
console.log(`Wrote social-default.png (${body.length} bytes, ${createHash("sha256").update(body).digest("hex").slice(0, 12)})`);
