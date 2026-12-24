// Draws a default set of the page's character sprites, so an office works without Pipoya's pack: plain pixel
// people made here, free to ship and change (they are this repository's, under its license). Same files and
// layout as build-sprites.mjs makes from the pack, which you can run instead for nicer ones:
//
//   node install/default-sprites.mjs [out dir, default page/chars]
//
// Its output is kept in page/default-chars, which install/setup.sh copies, so a computer with no node gets them too:
// after changing this file, run it with page/default-chars and commit the PNGs.
//
// Each sheet is 96x128: 3 columns (step, stand, step) x 4 rows (down, left, right, up) of 32x32 frames.
// c00.png is you, k00.png the Codex secretary; p-female (91 sheets), p-school (134), p-enemy (35) and p-soldier
// (28) are columns of sheets the sessions draw from, where the page also takes school 128 as the English tutor,
// school 130 as the usage analyst and soldier 0 as the guard.
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import zlib from 'node:zlib'

const out = resolve(process.argv[2] ?? join(dirname(fileURLToPath(import.meta.url)), '..', 'page', 'chars'))

// ---- PNG out (RGBA) ----
const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0 })
const crc = b => { let c = ~0; for (const x of b) c = crcTable[(c ^ x) & 255] ^ (c >>> 8); return ~c >>> 0 }
const chunk = (kind, data) => { const len = Buffer.alloc(4), body = Buffer.concat([Buffer.from(kind, 'latin1'), data]), sum = Buffer.alloc(4); len.writeUInt32BE(data.length); sum.writeUInt32BE(crc(body)); return Buffer.concat([len, body, sum]) }
function encode(w, h, px) {
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6
  const raw = Buffer.alloc((w * 4 + 1) * h)
  for (let y = 0; y < h; y++) px.copy(raw, y * (w * 4 + 1) + 1, y * w * 4, (y + 1) * w * 4)
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))])
}

// ---- a seeded pick, so every run draws the same people ----
function rng(seed) { let s = seed >>> 0 || 1; return () => { s ^= s << 13; s >>>= 0; s ^= s >> 17; s ^= s << 5; s >>>= 0; return s / 2 ** 32 } }
const hex = h => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16), 255]
const SKIN = ['#f6d3b3', '#eabf98', '#d6a275', '#b07a52', '#8a5a3b', '#f2c9a5'].map(hex)
const HAIR = ['#2b2118', '#4a3121', '#7a4a26', '#b5762e', '#e3c15a', '#d9d4cc', '#5b5b66', '#8c2f2f', '#2f3f6e', '#c95f8f'].map(hex)
const SHIRT = ['#3f6fb5', '#c0453c', '#3d8b5a', '#d9a23a', '#7b4fa8', '#2f9aa6', '#e07a3c', '#566070', '#c2588a', '#8aa63b', '#eeeeee', '#30343c'].map(hex)
const PANTS = ['#2e3440', '#3b4a6b', '#5a4632', '#1f2a24', '#6b6f78', '#2a2340'].map(hex)
const INK = hex('#1c1c22'), WHITE = hex('#ffffff')
const pick = (r, a) => a[Math.floor(r() * a.length)]

// one 96x128 sheet into px (an atlas column) at row offset y0
function drawSheet(px, W, y0, look) {
  const set = (x, y, c) => { if (x < 0 || y < 0 || x >= 96 || y >= 128) return; const i = ((y0 + y) * W + x) * 4; px[i] = c[0]; px[i + 1] = c[1]; px[i + 2] = c[2]; px[i + 3] = c[3] }
  const rect = (x, y, w, h, c) => { for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) set(x + i, y + j, c) }
  const { skin, hair, shirt, pants, style, hat, glasses, robe } = look
  for (let row = 0; row < 4; row++) for (let col = 0; col < 3; col++) {
    const ox = col * 32, oy = row * 32, dir = ['down', 'left', 'right', 'up'][row]
    const step = col === 1 ? 0 : col === 0 ? -1 : 1
    const side = dir === 'left' || dir === 'right'
    const bodyW = side ? 8 : 12, bx = ox + (32 - bodyW) / 2
    // legs (they swing in turn as it walks), shoes
    const legY = oy + 24
    if (side) {
      rect(ox + 13 + (step > 0 ? 1 : 0), legY, 3, 5 - (step < 0 ? 1 : 0), pants); rect(ox + 16 - (step > 0 ? 1 : 0), legY, 3, 5 - (step > 0 ? 1 : 0), pants)
      rect(ox + 13, oy + 29, 6, 1, INK)
    } else {
      rect(ox + 12, legY, 3, 5 - (step < 0 ? 1 : 0), pants); rect(ox + 17, legY, 3, 5 - (step > 0 ? 1 : 0), pants)
      rect(ox + 12, oy + 29 - (step < 0 ? 1 : 0), 3, 1, INK); rect(ox + 17, oy + 29 - (step > 0 ? 1 : 0), 3, 1, INK)
    }
    // body: a shirt, or a long robe down to the shoes
    rect(bx, oy + 16, bodyW, robe ? 13 : 9, shirt)
    rect(bx, oy + 16, bodyW, 1, shirt.map((v, i) => (i < 3 ? Math.max(0, v - 30) : v)))
    // arms
    if (side) rect(ox + (dir === 'left' ? 14 : 15), oy + 17 + (step ? 1 : 0), 3, 6, shirt.map((v, i) => (i < 3 ? Math.max(0, v - 25) : v)))
    else { rect(bx - 2, oy + 17 + (step > 0 ? 1 : 0), 2, 6, shirt); rect(bx + bodyW, oy + 17 + (step < 0 ? 1 : 0), 2, 6, shirt); rect(bx - 2, oy + 22 + (step > 0 ? 1 : 0), 2, 2, skin); rect(bx + bodyW, oy + 22 + (step < 0 ? 1 : 0), 2, 2, skin) }
    // head
    const hx = ox + 10, hy = oy + 5
    rect(hx, hy, 12, 11, skin)
    // hair: a cap over the top, and per style down the sides or the back
    rect(hx - 1, hy - 1, 14, 4, hair)
    if (dir === 'up') rect(hx - 1, hy, 14, style === 'long' ? 14 : 10, hair)
    else if (side) {
      const back = dir === 'left' ? hx + 7 : hx - 1
      rect(back, hy, 6, style === 'long' ? 13 : 7, hair)
      if (style === 'bun') rect(dir === 'left' ? hx + 11 : hx - 3, hy, 3, 3, hair)
    } else {
      rect(hx - 1, hy + 2, 2, style === 'long' ? 12 : 5, hair); rect(hx + 11, hy + 2, 2, style === 'long' ? 12 : 5, hair)
      if (style === 'bun') rect(hx + 4, hy - 4, 4, 3, hair)
      if (style === 'fringe') rect(hx + 1, hy + 2, 10, 2, hair)
    }
    if (hat) { rect(hx - 2, hy - 2, 16, 4, hat); if (dir === 'down') rect(hx - 1, hy + 2, 14, 1, hat) }
    // face
    if (dir === 'down') {
      rect(hx + 3, hy + 6, 2, 2, INK); rect(hx + 7, hy + 6, 2, 2, INK)
      if (glasses) { rect(hx + 2, hy + 5, 4, 1, INK); rect(hx + 6, hy + 5, 4, 1, INK) }
      rect(hx + 5, hy + 9, 2, 1, skin.map((v, i) => (i < 3 ? Math.max(0, v - 50) : v)))
    } else if (side) {
      const ex = dir === 'left' ? hx + 2 : hx + 8
      rect(ex, hy + 6, 2, 2, INK)
      if (glasses) rect(ex - 1, hy + 5, 4, 1, INK)
    }
  }
}

function lookFor(seed, over = {}) {
  const r = rng(seed * 2654435761)
  return { skin: pick(r, SKIN), hair: pick(r, HAIR), shirt: pick(r, SHIRT), pants: pick(r, PANTS), style: pick(r, ['short', 'short', 'long', 'bun', 'fringe']), hat: null, glasses: r() < 0.2, robe: r() < 0.15, ...over }
}
function writeAtlas(name, n, special = {}, base = 0) {
  const W = 96, H = 128 * n, px = Buffer.alloc(W * H * 4)
  for (let k = 0; k < n; k++) drawSheet(px, W, k * 128, special[k] ?? lookFor(base + k))
  writeFileSync(join(out, name), encode(W, H, px))
}

mkdirSync(out, { recursive: true })
writeAtlas('c00.png', 1, { 0: lookFor(7, { shirt: hex('#c0453c'), hat: hex('#c0453c'), hair: hex('#d9d4cc'), style: 'short', glasses: false, robe: false }) })
writeAtlas('k00.png', 1, { 0: lookFor(11, { skin: hex('#9aa4ad'), hair: hex('#5b6670'), shirt: hex('#2f9aa6'), pants: hex('#3b4a6b'), style: 'short', hat: hex('#5b6670'), glasses: true, robe: false }) })
writeAtlas('p-female.png', 91, {}, 1000)
writeAtlas('p-school.png', 134, {
  128: lookFor(5128, { hair: hex('#e3c15a'), style: 'long', shirt: hex('#c2588a'), glasses: false, robe: false }), // the English tutor
  130: lookFor(5130, { hair: hex('#5b5b66'), style: 'short', shirt: hex('#3f6fb5'), glasses: true, robe: false }), // the usage analyst
}, 2000)
writeAtlas('p-enemy.png', 35, {}, 3000)
writeAtlas('p-soldier.png', 28, { 0: lookFor(4000, { shirt: hex('#566070'), hat: hex('#6b6f78'), hair: hex('#2b2118'), glasses: false, robe: false }) }, 4000) // the guard
console.log(`default sprites written to ${out}`)
