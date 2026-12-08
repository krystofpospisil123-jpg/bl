// Canvas helpers that work both on the main thread and inside Web Workers.
export type AnyCanvas = HTMLCanvasElement | OffscreenCanvas;

export function createCanvas(w: number, h: number): AnyCanvas {
  if (typeof document !== 'undefined') {
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    return c;
  }
  return new OffscreenCanvas(w, h);
}

/** Tileable value noise used to break up flat colours. */
export function makeNoiseCanvas(size = 128, seed = 1, grid = 16): AnyCanvas {
  const c = createCanvas(size, size);
  const g = c.getContext('2d') as CanvasRenderingContext2D;
  const img = g.createImageData(size, size);
  let s = seed * 9301 + 49297;
  const rnd = () => ((s = (s * 9301 + 49297) % 233280) / 233280);
  const cells = size / grid;
  const v: number[] = [];
  for (let i = 0; i < cells * cells; i++) v.push(rnd());
  const at = (x: number, y: number) => v[((y + cells) % cells) * cells + ((x + cells) % cells)];
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      const fx = x / grid, fy = y / grid;
      const x0 = Math.floor(fx), y0 = Math.floor(fy);
      const tx = fx - x0, ty = fy - y0;
      const sx = tx * tx * (3 - 2 * tx), sy = ty * ty * (3 - 2 * ty);
      const n = (at(x0, y0) * (1 - sx) + at(x0 + 1, y0) * sx) * (1 - sy) + (at(x0, y0 + 1) * (1 - sx) + at(x0 + 1, y0 + 1) * sx) * sy;
      const val = Math.round(255 * (0.7 * n + 0.3 * rnd()));
      const k = (y * size + x) * 4;
      img.data[k] = img.data[k + 1] = img.data[k + 2] = val;
      img.data[k + 3] = 255;
    }
  g.putImageData(img, 0, 0);
  return c;
}

/**
 * Tileable ground pattern (`size` px, drawn at 1 px = 5 cm): speckles of the given colours on a
 * transparent background – grass blades, fallen needles and leaves, clods of soil.
 */
export function makeSpeckleCanvas(size: number, seed: number, colours: string[], count: number, len: [number, number], furrows = 0): AnyCanvas {
  const c = createCanvas(size, size);
  const g = c.getContext('2d') as CanvasRenderingContext2D;
  let s = seed * 7919 + 17;
  const rnd = () => ((s = (s * 9301 + 49297) % 233280) / 233280);
  if (furrows) {
    // Ploughed field: soft dark rows across the tile (period divides the tile, so it tiles).
    for (let y = 0; y < size; y += size / furrows) {
      g.fillStyle = 'rgba(60, 45, 25, 0.35)';
      g.fillRect(0, y, size, size / furrows / 2.5);
    }
  }
  g.lineCap = 'round';
  for (let i = 0; i < count; i++) {
    const x = rnd() * size, y = rnd() * size, a = rnd() * Math.PI * 2, l = len[0] + rnd() * (len[1] - len[0]);
    g.strokeStyle = colours[Math.floor(rnd() * colours.length)];
    g.lineWidth = 1 + rnd() * 1.5;
    for (const [ox, oy] of [[0, 0], [size, 0], [-size, 0], [0, size], [0, -size]]) {
      g.beginPath();
      g.moveTo(x + ox, y + oy);
      g.lineTo(x + ox + Math.cos(a) * l, y + oy + Math.sin(a) * l);
      g.stroke();
    }
  }
  return c;
}
