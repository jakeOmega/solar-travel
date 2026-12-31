// Checks the GIF writer by reading its files back: node app/test_gif.mjs
import assert from "node:assert/strict";
import { Gif, paletteOf } from "./static/gif.js";

/** Reads a GIF as this writer makes them: [{ time, pixels }], pixels as colors after each frame. */
function read(b) {
  const word = i => b[i] | b[i + 1] << 8, width = word(6), height = word(8), color = i => b.slice(13 + 3 * i, 16 + 3 * i).join();
  const shown = Array(width * height), frames = [];
  let i = 13 + 768 + 19;
  while (b[i] !== 0x3b) {
    assert.equal(b[i], 0x21);
    const time = 10 * word(i + 4), clear = b[i + 6];
    i += 8;
    assert.equal(b[i], 0x2c);
    const [x, y, w, h] = [1, 3, 5, 7].map(k => word(i + k));
    i += 11;
    const bytes = [];
    for (; b[i]; i += b[i] + 1) bytes.push(...b.slice(i + 1, i + 1 + b[i]));
    i++;
    let at = 0, size = 9, table = [], last = null;
    const out = [], reset = () => { table = Array.from({ length: 258 }, (_, k) => [k]); size = 9; last = null; };
    for (;;) {
      let code = 0;
      for (let k = 0; k < size; k++, at++) code |= (bytes[at >> 3] >> (at & 7) & 1) << k;
      if (code === 256) { reset(); continue; }
      if (code === 257) break;
      const run = table[code] ?? [...last, last[0]];
      out.push(...run);
      if (last && table.length < 4096) table.push([...last, run[0]]);
      if (table.length === 1 << size && size < 12) size++;
      last = run;
    }
    assert.equal(out.length, w * h);
    out.forEach((c, k) => { if (c !== clear) shown[(y + (k / w | 0)) * width + x + k % w] = color(c); });
    frames.push({ time, pixels: [...shown] });
  }
  return frames;
}

const W = 160, H = 120;
/** Few colors, or noise that fills the compression table several times */
const picture = (k, noisy) => Uint8ClampedArray.from({ length: 4 * W * H }, (_, i) => {
  const p = i >> 2, c = i & 3, x = p % W, y = p / W | 0;
  if (c === 3) return 255;
  if (noisy) return 8 * ((Math.imul(p + 7 * k + 1, 2654435761) >>> 27) & 15) + c;
  return (x - 20 - 9 * k) ** 2 + (y - 60) ** 2 < 100 ? [200, 60, 20][c] : [247, 249, 251][c];
});
for (const noisy of [false, true]) {
  const pictures = [0, 1, 1, 2].map(k => picture(k, noisy)), gif = new Gif(W, H, paletteOf(pictures));
  pictures.forEach((p, k) => gif.add(p, 50 * (k + 1)));
  const file = new Uint8Array(await gif.blob().arrayBuffer()), frames = read(file);
  assert.deepEqual(frames.map(f => f.time), [50, 100, 150, 200]);
  frames.forEach((f, k) => f.pixels.forEach((c, p) => assert.equal(c, pictures[k].slice(4 * p, 4 * p + 3).join())));
  if (!noisy) assert(file.length < 5000, `${file.length} bytes`);
  console.log(`ok  ${noisy ? "noise" : "a moving dot"} reads back as it was, ${file.length} bytes`);
}
