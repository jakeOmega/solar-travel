// Writes animated GIFs, for flat drawings with few colors.
//
// Each frame holds only the box that changed since the one before, with what didn't change in it left see-through, so
// a map with a few moving dots stays small.

const CLEAR = 255;                              // palette entry for "same as before"

/** GIF's variant of LZW compression, in blocks of at most 255 bytes. */
function pack(pixels, out) {
  const bytes = [];
  let bits = 0, held = 0, size = 9, next = 258, codes = new Map();
  const put = code => {
    held |= code << bits;
    bits += size;
    while (bits >= 8) { bytes.push(held & 255); held >>>= 8; bits -= 8; }
  };
  put(256);
  let run = pixels[0];
  for (let i = 1; i < pixels.length; i++) {
    const longer = run << 8 | pixels[i], known = codes.get(longer);
    if (known !== undefined) { run = known; continue; }
    put(run);
    if (next < 4096) {
      codes.set(longer, next);
      if (next++ === 1 << size && size < 12) size++;
    } else {
      put(256);
      codes = new Map(); next = 258; size = 9;
    }
    run = pixels[i];
  }
  put(run);
  put(257);
  if (bits) bytes.push(held & 255);
  out.push(8);
  for (let i = 0; i < bytes.length; i += 255) {
    const part = bytes.slice(i, i + 255);
    out.push(part.length, ...part);
  }
  out.push(0);
}

/** The 255 most used colors of some pictures, near-equal ones counted together: [[r, g, b], ...]. */
export function paletteOf(pictures) {
  const groups = new Map();
  for (const data of pictures) for (let i = 0; i < data.length; i += 4) {
    const near = data[i] >> 3 << 10 | data[i + 1] >> 3 << 5 | data[i + 2] >> 3, exact = data[i] << 16 | data[i + 1] << 8 | data[i + 2];
    let group = groups.get(near);
    if (!group) groups.set(near, group = { count: 0, exact: new Map() });
    group.count++;
    group.exact.set(exact, (group.exact.get(exact) ?? 0) + 1);
  }
  return [...groups.values()].sort((a, b) => b.count - a.count).slice(0, CLEAR).map(({ exact }) => {
    const [c] = [...exact].reduce((a, b) => b[1] > a[1] ? b : a);
    return [c >> 16, c >> 8 & 255, c & 255];
  });
}

export class Gif {
  #parts = []; #width; #height; #palette; #known = new Map(); #last = null;

  constructor(width, height, palette) {
    this.#width = width; this.#height = height; this.#palette = palette;
    const word = n => [n & 255, n >> 8], colors = palette.flat();
    this.#parts.push(new Uint8Array([..."GIF89a"].map(c => c.charCodeAt(0)).concat(word(width), word(height), [0xf7, 0, 0],
      colors, Array(768 - colors.length).fill(0), [0x21, 0xff, 11], [..."NETSCAPE2.0"].map(c => c.charCodeAt(0)), [3, 1, 0, 0, 0])));
  }

  #index(color) {
    let at = this.#known.get(color);
    if (at === undefined) {
      const r = color >> 16, g = color >> 8 & 255, b = color & 255;
      let least = Infinity;
      this.#palette.forEach((c, i) => {
        const far = 2 * (c[0] - r) ** 2 + 4 * (c[1] - g) ** 2 + 3 * (c[2] - b) ** 2;
        if (far < least) { least = far; at = i; }
      });
      this.#known.set(color, at);
    }
    return at;
  }

  /** Adds a frame of RGBA pixels, shown for `time` ms. */
  add(data, time) {
    const w = this.#width, h = this.#height, now = new Uint8Array(w * h), was = this.#last;
    let x0 = w, x1 = -1, y0 = h, y1 = -1;
    for (let y = 0, i = 0; y < h; y++) for (let x = 0; x < w; x++, i++) {
      now[i] = this.#index(data[4 * i] << 16 | data[4 * i + 1] << 8 | data[4 * i + 2]);
      if (was && was[i] === now[i]) continue;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      y1 = y;
    }
    if (x1 < 0) x0 = x1 = y0 = y1 = 0;          // nothing changed: one pixel, to pass the time
    const wide = x1 - x0 + 1, tall = y1 - y0 + 1, box = new Uint8Array(wide * tall);
    for (let y = 0; y < tall; y++) for (let x = 0; x < wide; x++) {
      const i = (y0 + y) * w + x0 + x;
      box[y * wide + x] = was && was[i] === now[i] ? CLEAR : now[i];
    }
    const word = n => [n & 255, n >> 8], out = [0x21, 0xf9, 4, 0b101, ...word(Math.round(time / 10)), CLEAR, 0,
      0x2c, ...word(x0), ...word(y0), ...word(wide), ...word(tall), 0];
    pack(box, out);
    this.#parts.push(new Uint8Array(out));
    this.#last = now;
  }

  /** The finished file. */
  blob() { return new Blob([...this.#parts, new Uint8Array([0x3b])], { type: "image/gif" }); }
}
