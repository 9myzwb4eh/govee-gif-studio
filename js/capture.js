// Reading an animation back off a screen: a screen recording (or screenshot) of the Govee app's
// preview, or of any 20 x 26 LED grid. Govee keeps saved and community DIY effects in its cloud and
// offers no export, so recording the preview is the one route that works on any phone. Each frame is
// read bead by bead at the grid's cell centres, so the result is the exact 20 x 26 picture rather than
// a blurred resize of the screen.

import { PANEL_W, PANEL_H, SCALE, WORK_W, WORK_H } from './raster.js';

const lumAt = (a, p) => 0.299 * a[p] + 0.587 * a[p + 1] + 0.114 * a[p + 2];

// Finds the LED grid in a set of frames: the area that lights up at some point, then (when the dots
// are clearly spaced) widened to a whole number of beads, so edge beads that never light still count.
// Returns { x0, y0, x1, y1 } as fractions of the frame, and confidence 0..1.
export function detectGrid(frames, w, h, { cols = PANEL_W, rows = PANEL_H } = {}) {
  const peak = new Float32Array(w * h);
  const use = frames.length > 24 ? frames.filter((_, k) => k % Math.ceil(frames.length / 24) === 0) : frames;
  for (const f of use) for (let i = 0, p = 0; i < peak.length; i++, p += 4) { const l = lumAt(f.rgba, p); if (l > peak[i]) peak[i] = l; }
  // Ignore the phone's own UI: the status bar and buttons are usually white, small and thin, while the
  // grid is the largest lit block. Rows/columns count as lit when enough of their pixels are.
  const thr = 48;
  const colHits = new Float32Array(w), rowHits = new Float32Array(h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (peak[y * w + x] > thr) { colHits[x]++; rowHits[y]++; }
  const span = (hits, n, other) => {
    // The longest run of lines that each have a fair share of lit pixels (gaps of a few lines allowed).
    const need = Math.max(2, other * 0.04);
    let best = [0, n - 1, 0], start = -1, last = -1, gap = 0;
    const maxGap = Math.max(2, Math.round(n * 0.03));
    for (let i = 0; i <= n; i++) {
      const on = i < n && hits[i] >= need;
      if (on) { if (start < 0) start = i; last = i; gap = 0; }
      else if (start >= 0 && (++gap > maxGap || i === n)) {
        if (last - start > best[2]) best = [start, last, last - start];
        start = -1; gap = 0;
      }
    }
    return best[2] > 0 ? [best[0], best[1] + 1] : [0, n];
  };
  let [x0, x1] = span(colHits, w, h), [y0, y1] = span(rowHits, h, w);
  // Recount within the found columns so UI elsewhere on the screen doesn't stretch the rows.
  rowHits.fill(0);
  for (let y = 0; y < h; y++) for (let x = x0; x < x1; x++) if (peak[y * w + x] > thr) rowHits[y]++;
  [y0, y1] = span(rowHits, h, x1 - x0);
  colHits.fill(0);
  for (let y = y0; y < y1; y++) for (let x = 0; x < w; x++) if (peak[y * w + x] > thr) colHits[x]++;
  [x0, x1] = span(colHits, w, y1 - y0);

  // Dot spacing: autocorrelation of the brightness profile across the found area.
  const pitch = (axis) => {
    const n = axis ? y1 - y0 : x1 - x0, count = axis ? rows : cols;
    const prof = new Float32Array(n);
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) prof[axis ? y - y0 : x - x0] += peak[y * w + x];
    let mean = 0; for (const v of prof) mean += v; mean /= n || 1;
    let varSum = 0; for (let i = 0; i < n; i++) { prof[i] -= mean; varSum += prof[i] * prof[i]; }
    if (!varSum || n < 3 * count / 2) return { pitch: n / count, score: 0 };
    // The lit area may cover only part of the grid, so try every spacing up to half its size and
    // take the smallest one that scores nearly as well as the best (multiples of it also score well).
    const scores = [];
    for (let lag = 3; lag <= n >> 1; lag++) {
      let s = 0; for (let i = 0; i + lag < n; i++) s += prof[i] * prof[i + lag];
      scores[lag] = s / (varSum * (n - lag) / n);
    }
    let top = 0; for (let lag = 3; lag < scores.length; lag++) top = Math.max(top, scores[lag]);
    for (let lag = 4; lag < scores.length - 1; lag++) {
      if (scores[lag] >= top * 0.85 && scores[lag] >= scores[lag - 1] && scores[lag] >= scores[lag + 1]) return { pitch: lag, score: scores[lag] };
    }
    return { pitch: n / count, score: 0 };
  };
  let px = pitch(0), py = pitch(1);
  // Beads are spaced the same both ways, so a clear spacing on one axis stands in for the other.
  if (px.score > 0.3 && py.score <= 0.3) py = { ...px, score: px.score * 0.8 };
  if (py.score > 0.3 && px.score <= 0.3) px = { ...py, score: py.score * 0.8 };
  let confidence = 0;
  if (px.score > 0.3 && py.score > 0.3) {
    confidence = Math.min(1, (px.score + py.score) / 2);
    // Size the grid to whole beads and line its cells up with the dots (the dot centres' phase),
    // centred on the lit area, never past the frame.
    const place = (a, b, p, count, max, axis) => {
      let re = 0, im = 0;
      for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
        const v = peak[y * w + x]; if (v <= thr) continue;
        const ang = 2 * Math.PI * (axis ? y : x) / p; re += v * Math.cos(ang); im += v * Math.sin(ang);
      }
      const phase = ((Math.atan2(im, re) / (2 * Math.PI)) * p + p) % p; // a dot centre sits at phase + k * p
      const want = p * count;
      let start = (a + b) / 2 - want / 2;
      start = phase - p / 2 + Math.round((start - (phase - p / 2)) / p) * p;
      start = Math.max(0, Math.min(max - want, start));
      return [start, Math.min(max, start + want)];
    };
    const nx = place(x0, x1, px.pitch, cols, w, 0), ny = place(y0, y1, py.pitch, rows, h, 1);
    [x0, x1] = nx; [y0, y1] = ny;
  }
  return { x0: x0 / w, y0: y0 / h, x1: x1 / w, y1: y1 / h, confidence };
}

// Reads one frame as cols x rows bead colours. rect is in fractions of the frame. Each bead is the
// average of the brighter half of the pixels near its cell centre, so the dark gaps between dots and
// the glow around them don't dim or bleed into it.
export function sampleGrid(rgba, w, h, rect, { cols = PANEL_W, rows = PANEL_H, core = 0.55 } = {}) {
  const out = new Uint8ClampedArray(cols * rows * 3);
  const gx0 = rect.x0 * w, gy0 = rect.y0 * h, cw = (rect.x1 - rect.x0) * w / cols, ch = (rect.y1 - rect.y0) * h / rows;
  const lums = [], idx = [];
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
    const cx = gx0 + (c + 0.5) * cw, cy = gy0 + (r + 0.5) * ch;
    const rx = Math.max(0.5, cw * core / 2), ry = Math.max(0.5, ch * core / 2);
    let xa = Math.max(0, Math.floor(cx - rx)), xb = Math.min(w - 1, Math.ceil(cx + rx) - 1);
    let ya = Math.max(0, Math.floor(cy - ry)), yb = Math.min(h - 1, Math.ceil(cy + ry) - 1);
    if (xb < xa) xb = xa = Math.min(w - 1, Math.max(0, Math.round(cx)));
    if (yb < ya) yb = ya = Math.min(h - 1, Math.max(0, Math.round(cy)));
    lums.length = 0; idx.length = 0;
    for (let y = ya; y <= yb; y++) for (let x = xa; x <= xb; x++) { const p = (y * w + x) * 4; lums.push(lumAt(rgba, p)); idx.push(p); }
    const order = idx.map((_, k) => k).sort((a, b) => lums[b] - lums[a]);
    const take = Math.max(1, Math.ceil(order.length / 2));
    let R = 0, G = 0, B = 0;
    for (let k = 0; k < take; k++) { const p = idx[order[k]]; R += rgba[p]; G += rgba[p + 1]; B += rgba[p + 2]; }
    out.set([R / take, G / take, B / take], (r * cols + c) * 3);
  }
  return out;
}

// A 20 x 26 picture as a work-resolution cel (each bead a solid 5 x 5 block), so it downscales back exactly.
export function gridToCel(rgb, { blackTransparent = false } = {}) {
  const cel = new Uint8ClampedArray(WORK_W * WORK_H * 4);
  for (let y = 0; y < WORK_H; y++) for (let x = 0; x < WORK_W; x++) {
    const s = (((y / SCALE) | 0) * PANEL_W + ((x / SCALE) | 0)) * 3, d = (y * WORK_W + x) * 4;
    cel[d] = rgb[s]; cel[d + 1] = rgb[s + 1]; cel[d + 2] = rgb[s + 2];
    cel[d + 3] = blackTransparent && Math.max(rgb[s], rgb[s + 1], rgb[s + 2]) < 12 ? 0 : 255;
  }
  return cel;
}

// Mean absolute difference per channel between two bead pictures (0..255).
export function frameDiff(a, b) {
  let s = 0; for (let i = 0; i < a.length; i++) s += Math.abs(a[i] - b[i]);
  return s / a.length;
}

// A screen recording repeats a frame many times when the effect holds still; merge those into one
// frame with the summed duration. tol is the mean difference that still counts as the same picture.
export function mergeRepeats(frames, tol = 2.5) {
  const out = [];
  for (const f of frames) {
    const last = out[out.length - 1];
    if (last && frameDiff(last.rgb, f.rgb) <= tol) last.delay += f.delay;
    else out.push({ rgb: f.rgb, delay: f.delay });
  }
  return out;
}

// Finds the shortest repeat in a recording that covers more than one loop. Returns the loop length in
// frames, or 0 when nothing repeats. Works on unmerged frames (even timing). A repeat counts when it
// matches far better than one frame's worth of motion.
export function findLoop(frames) {
  const n = frames.length;
  const steps = [];
  for (let k = 1; k < n; k++) { const d = frameDiff(frames[k - 1].rgb, frames[k].rgb); if (d > 1) steps.push(d); }
  if (!steps.length) return 0;
  steps.sort((a, b) => a - b);
  const tol = Math.max(1.5, 0.4 * steps[steps.length >> 1]);
  const err = [];
  for (let L = 3; L <= n - 3; L++) {
    const overlap = Math.min(n - L, L);
    let e = 0; for (let k = 0; k < overlap; k++) e += frameDiff(frames[k].rgb, frames[k + L].rgb);
    err[L] = e / overlap;
  }
  for (let L = 4; L <= n - 3; L++) {
    if (err[L] > tol || err[L] > err[L - 1] || (L + 1 <= n - 3 && err[L] > err[L + 1])) continue;
    // A still picture "repeats" at every length; the loop must contain some motion.
    let motion = 0; for (let k = 1; k < L; k++) motion = Math.max(motion, frameDiff(frames[0].rgb, frames[k].rgb));
    if (motion > tol * 2) return L;
  }
  return 0;
}

// Numbers that describe how an animation is made, for comparing community work with ours.
export function analyseFrames(frames) {
  const n = frames.length, beads = frames[0] ? frames[0].rgb.length / 3 : 0;
  const colours = new Set();
  let lit = 0, dimLit = 0, brightSum = 0, satSum = 0, change = 0, total = 0;
  for (let k = 0; k < n; k++) {
    const rgb = frames[k].rgb;
    total += frames[k].delay;
    for (let i = 0; i < rgb.length; i += 3) {
      const r = rgb[i], g = rgb[i + 1], b = rgb[i + 2], mx = Math.max(r, g, b), mn = Math.min(r, g, b);
      colours.add((r >> 3) << 10 | (g >> 3) << 5 | (b >> 3));
      if (mx >= 24) { lit++; brightSum += mx; satSum += mx ? (mx - mn) / mx : 0; if (mx < 110) dimLit++; }
    }
    if (k) change += frameDiff(frames[k - 1].rgb, rgb);
  }
  const all = n * beads || 1;
  return {
    frames: n,
    duration: total,
    fps: total ? n / (total / 1000) : 0,
    colours: colours.size,
    litShare: lit / all,
    brightness: lit ? brightSum / lit / 255 : 0,
    saturation: lit ? satSum / lit : 0,
    softShare: lit ? dimLit / lit : 0,
    motion: n > 1 ? change / (n - 1) : 0,
  };
}

export function describeAnalysis(a) {
  const pct = (v) => `${Math.round(v * 100)}%`;
  const smooth = a.softShare > 0.3 ? 'lots of soft, dimmed beads (smooth edges and glows)' : a.softShare > 0.12 ? 'some soft edges' : 'mostly hard, full-brightness beads';
  const pace = a.motion > 18 ? 'fast, big changes between frames' : a.motion > 6 ? 'steady motion' : 'gentle, small steps between frames';
  return [
    `${a.frames} frames over ${(a.duration / 1000).toFixed(1)} s (about ${a.fps.toFixed(0)} frames/s)`,
    `${a.colours} distinct colours; ${pct(a.litShare)} of beads lit on average`,
    `Lit beads: ${pct(a.brightness)} average brightness, ${pct(a.saturation)} saturation`,
    `${smooth}; ${pace}`,
  ];
}

// App previews often draw switched-off beads as dim grey dots. Those would glow on the curtain, so
// the darkest common bead level is taken as "off" and the levels are stretched to put it at black.
export function offLevel(frames) {
  const hist = new Uint32Array(256);
  let n = 0;
  for (const f of frames) for (let i = 0; i < f.rgb.length; i += 3) { hist[Math.max(f.rgb[i], f.rgb[i + 1], f.rgb[i + 2])]++; n++; }
  // The 5th percentile of bead brightness: most effects leave plenty of beads off.
  let acc = 0;
  for (let v = 0; v < 256; v++) { acc += hist[v]; if (acc >= n * 0.05) return v < 70 ? v : 0; }
  return 0;
}
export function liftBlack(frames, off) {
  if (!off) return frames;
  const k = 255 / (255 - off);
  return frames.map((f) => ({ ...f, rgb: f.rgb.map((v) => Math.max(0, (v - off) * k)) }));
}
