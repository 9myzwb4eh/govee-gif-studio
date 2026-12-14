// Reading PNG / JPG / GIF files (all GIF frames) and video clips into work-resolution cels.

import { decodeGIF } from './gif.js';
import { resizeInto, WORK_W, WORK_H, PANEL_W, PANEL_H, SCALE, isEmpty } from './raster.js';

// Returns { width, height, frames: [{ rgba, delay }] }
export async function readImageFile(file) {
  const buf = new Uint8Array(await file.arrayBuffer());
  const isGif = buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46;
  if (isGif) {
    const gif = decodeGIF(buf);
    return { width: gif.width, height: gif.height, frames: gif.frames.map((f) => ({ rgba: f.rgba, delay: f.delay })) };
  }
  const img = await loadImage(file);
  const c = document.createElement('canvas');
  c.width = img.width; c.height = img.height;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(img, 0, 0);
  return { width: c.width, height: c.height, frames: [{ rgba: ctx.getImageData(0, 0, c.width, c.height).data, delay: 100 }] };
}

async function loadImage(file) {
  if (window.createImageBitmap) {
    try { return await createImageBitmap(file); } catch { /* fall back to <img> */ }
  }
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file), img = new Image();
    img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('Could not read that image.')); };
    img.src = url;
  });
}

// Treat near-black pixels as transparent so imported art drops onto other layers cleanly.
export function knockOutBlack(buf, threshold = 12) {
  for (let p = 0; p < buf.length; p += 4) if (Math.max(buf[p], buf[p + 1], buf[p + 2]) < threshold) buf[p + 3] = 0;
  return buf;
}

export function toCels(image, { fit = 'fit', filter = 'box', blackTransparent = false, maxFrames = 480, focusX = 0.5, curtainLook = false, removeBg = 0, bold = 0, zoom = false, blocky = false } = {}) {
  const { width: w, height: h } = image;
  const frames = image.frames.slice(0, maxFrames);
  const cleaned = (f) => (removeBg ? removeBackground(f.rgba, w, h, removeBg) : f.rgba);
  // Zoom to subject: one crop for the whole clip (so the subject doesn't jump), around everything
  // that isn't background in any frame, shaped like the panel.
  const box = zoom ? subjectBox(frames, w, h, cleaned) : null;
  return frames.map((f) => {
    let src = cleaned(f), sw = w, sh = h;
    if (box) { src = cropRGBA(src, w, box); sw = box.w; sh = box.h; }
    if (bold) src = boldLines(src, sw, sh, Math.max(1, Math.round(bold * Math.max(sw, sh) / 110)));
    let cel = resizeInto(src, sw, sh, WORK_W, WORK_H, { filter, fit: box ? 'fit' : fit, focusX });
    if (curtainLook) curtainize(cel);
    // Video makes every bead different in every frame; storing each bead as one solid 5 x 5 block
    // looks identical on the curtain and keeps long clips small to save.
    if (blocky) cel = toBlocks(cel);
    if (blackTransparent) knockOutBlack(cel);
    return { cel: isEmpty(cel) ? null : cel, delay: f.delay };
  });
}

// The panel-shaped area (20:26) that holds everything lit in a sample of the frames, plus a margin.
export function subjectBox(frames, w, h, cleaned = (f) => f.rgba, { margin = 0.02, threshold = 28 } = {}) {
  const every = Math.max(1, Math.ceil(frames.length / 24));
  const cols = new Uint32Array(w), rows = new Uint32Array(h);
  let used = 0;
  for (let k = 0; k < frames.length; k += every) {
    const px = cleaned(frames[k]); used++;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const p = (y * w + x) * 4;
      if (px[p + 3] > 0 && Math.max(px[p], px[p + 1], px[p + 2]) > threshold) { cols[x]++; rows[y]++; }
    }
  }
  // Ignore stray specks: a line counts once it's lit in a fair share of the sampled frames.
  const edge = (counts, n, need) => { let a = 0, b = n - 1; while (a < n && counts[a] < need) a++; while (b > a && counts[b] < need) b--; return a > b ? null : [a, b + 1]; };
  const ex = edge(cols, w, used * h * 0.004 + 1), ey = edge(rows, h, used * w * 0.004 + 1);
  if (!ex || !ey) return null;
  let [x0, x1] = ex, [y0, y1] = ey;
  const mx = (x1 - x0) * margin, my = (y1 - y0) * margin;
  x0 -= mx; x1 += mx; y0 -= my; y1 += my;
  // Grow the short side to the panel's shape, centred, then keep it inside the frame where possible.
  const aspect = PANEL_W / PANEL_H;
  let bw = x1 - x0, bh = y1 - y0;
  if (bw / bh < aspect) { const nw = bh * aspect; x0 -= (nw - bw) / 2; bw = nw; } else { const nh = bw / aspect; y0 -= (nh - bh) / 2; bh = nh; }
  const shift = (a, len, max) => (len >= max ? (max - len) / 2 : Math.max(0, Math.min(max - len, a)));
  x0 = shift(x0, bw, w); y0 = shift(y0, bh, h);
  const box = { x: Math.round(x0), y: Math.round(y0), w: Math.max(2, Math.round(bw)), h: Math.max(2, Math.round(bh)) };
  // Nothing worth zooming: the subject already fills the frame.
  if (box.w >= w * 0.95 && box.h >= h * 0.95) return null;
  return box;
}

// Copies a rectangle out of an RGBA image; parts outside the image are black.
export function cropRGBA(src, sw, { x, y, w, h }) {
  const sh = src.length / 4 / sw, out = new Uint8ClampedArray(w * h * 4);
  for (let r = 0; r < h; r++) {
    const sy = y + r;
    for (let c = 0; c < w; c++) {
      const sx = x + c, d = (r * w + c) * 4;
      if (sx < 0 || sy < 0 || sx >= sw || sy >= sh) { out[d + 3] = 255; continue; }
      const s = (sy * sw + sx) * 4;
      out[d] = src[s]; out[d + 1] = src[s + 1]; out[d + 2] = src[s + 2]; out[d + 3] = src[s + 3];
    }
  }
  return out;
}

// Each 5 x 5 block replaced by its average (what the curtain shows anyway).
export function toBlocks(cel) {
  const out = new Uint8ClampedArray(cel.length);
  for (let by = 0; by < PANEL_H; by++) for (let bx = 0; bx < PANEL_W; bx++) {
    let r = 0, g = 0, b = 0, a = 0;
    for (let y = 0; y < SCALE; y++) for (let x = 0; x < SCALE; x++) {
      const p = ((by * SCALE + y) * WORK_W + bx * SCALE + x) * 4, al = cel[p + 3];
      r += cel[p] * al; g += cel[p + 1] * al; b += cel[p + 2] * al; a += al;
    }
    const n = SCALE * SCALE, ar = a / n;
    const R = a ? r / a : 0, G = a ? g / a : 0, B = a ? b / a : 0;
    for (let y = 0; y < SCALE; y++) for (let x = 0; x < SCALE; x++) {
      const p = ((by * SCALE + y) * WORK_W + bx * SCALE + x) * 4;
      out[p] = R; out[p + 1] = G; out[p + 2] = B; out[p + 3] = ar;
    }
  }
  return out;
}

// Photos and video are made for screens: murky backgrounds light the whole curtain and mid-tones look
// washed out. This pushes dim areas to black (LEDs off), adds contrast and saturates the colours.
export function curtainize(buf, { black = 0.06, contrast = 1.08, saturation = 1.2 } = {}) {
  const lut = new Uint8ClampedArray(256);
  for (let v = 0; v < 256; v++) {
    let x = Math.max(0, (v / 255 - black) / (1 - black));
    x = 0.5 + (x - 0.5) * contrast;
    lut[v] = Math.round(Math.max(0, Math.min(1, x)) * 255);
  }
  for (let p = 0; p < buf.length; p += 4) {
    let r = lut[buf[p]], g = lut[buf[p + 1]], b = lut[buf[p + 2]];
    const l = 0.299 * r + 0.587 * g + 0.114 * b;
    buf[p] = l + (r - l) * saturation; buf[p + 1] = l + (g - l) * saturation; buf[p + 2] = l + (b - l) * saturation;
  }
  return buf;
}

// Downloads a clip from a link. Only works for direct file links on sites that allow other apps to
// fetch them (CORS); page links from video sites are refused with a clear explanation.
export async function fetchClip(input) {
  let url;
  try { url = new URL(String(input).trim()); } catch { throw new Error('That doesn\'t look like a link. Paste the full address starting with https://'); }
  const host = url.hostname.replace(/^www\./, '');
  if (/(^|\.)(youtube\.com|youtu\.be|tiktok\.com|instagram\.com|facebook\.com|x\.com|twitter\.com|pinterest\.)/.test(host)) {
    throw new Error(`${host} doesn't let apps download its videos. Save or screen-record the clip to Photos, then choose it with the button above.`);
  }
  // Giphy page links point at a web page; the clip itself lives at a predictable media address.
  const giphy = host.endsWith('giphy.com') && url.pathname.match(/\/(?:gifs|stickers|clips)\/(?:.*-)?([A-Za-z0-9]+)\/?$/);
  if (giphy) url = new URL(`https://media.giphy.com/media/${giphy[1]}/giphy.mp4`);
  let res;
  try { res = await fetch(url.href, { mode: 'cors' }); } catch {
    throw new Error('That site doesn\'t allow apps to download its files. Save the clip to Photos (long-press it, then Save), then choose it with the button above.');
  }
  if (!res.ok) throw new Error(`The link didn't work (error ${res.status}). Check it opens in Safari.`);
  const blob = await res.blob();
  if (blob.size > 60 * 1024 * 1024) throw new Error('That file is over 60 MB. Pick a shorter clip.');
  const type = blob.type || '';
  if (/text\/html/.test(type)) throw new Error('That link is a web page, not a video or image file. Open it, long-press the clip and copy its own address, or save it to Photos.');
  const name = decodeURIComponent(url.pathname.split('/').pop() || 'clip') || 'clip';
  return new File([blob], name, { type });
}

// Blacks out the background behind a subject: starting from the frame's edges, it spreads across
// pixels that change only gradually (plain walls, gradients, sky, studio backdrops) and stops at the
// sharp edges of the subject. strength 1..10 sets how big a change still counts as background.
export function removeBackground(rgba, w, h, strength = 5) {
  const out = new Uint8ClampedArray(rgba);
  const step = 6 + strength * 3.2, total = 40 + strength * 14;
  const seen = new Uint8Array(w * h), queue = new Int32Array(w * h);
  let head = 0, tail = 0;
  // Reference colour: the median-ish average of the border, to stop slow drift into the subject.
  let br = 0, bg = 0, bb = 0, bn = 0;
  const push = (i) => { if (!seen[i]) { seen[i] = 1; queue[tail++] = i; } };
  for (let x = 0; x < w; x++) { push(x); push((h - 1) * w + x); }
  for (let y = 0; y < h; y++) { push(y * w); push(y * w + w - 1); }
  for (let k = 0; k < tail; k++) { const p = queue[k] * 4; br += rgba[p]; bg += rgba[p + 1]; bb += rgba[p + 2]; bn++; }
  br /= bn; bg /= bn; bb /= bn;
  // Already on black (the best kind of source): nothing to remove, and flooding from a black border
  // would eat into the subject's own shadows.
  if (Math.max(br, bg, bb) < 22) return out;
  const diff = (a, b) => Math.abs(rgba[a] - rgba[b]) + Math.abs(rgba[a + 1] - rgba[b + 1]) + Math.abs(rgba[a + 2] - rgba[b + 2]);
  // Border pixels that clearly belong to the subject (it touches the edge) are not seeds.
  const seeds = queue.slice(0, tail);
  head = 0; tail = 0; seen.fill(0);
  const lum = (p) => 0.299 * rgba[p] + 0.587 * rgba[p + 1] + 0.114 * rgba[p + 2];
  const bl = 0.299 * br + 0.587 * bg + 0.114 * bb;
  for (const i of seeds) { const p = i * 4; if (Math.abs(lum(p) - bl) < total) push(i); }
  while (head < tail) {
    const i = queue[head++], x = i % w, y = (i / w) | 0, p = i * 4;
    out[p] = out[p + 1] = out[p + 2] = 0; out[p + 3] = 255;
    const tryN = (j) => {
      if (seen[j]) return;
      const q = j * 4;
      if (diff(p, q) <= step && Math.abs(rgba[q] - br) + Math.abs(rgba[q + 1] - bg) + Math.abs(rgba[q + 2] - bb) <= total * 3) push(j);
    };
    if (x > 0) tryN(i - 1); if (x < w - 1) tryN(i + 1); if (y > 0) tryN(i - w); if (y < h - 1) tryN(i + w);
  }
  return out;
}

// Thin lines (outlines, bones, strings) average away to nothing at 20 x 26. Spreading each bright
// pixel over its neighbours first (a max filter, by brightness) keeps them visible on the curtain.
export function boldLines(rgba, w, h, radius) {
  const lum = (a, p) => a[p] * 0.299 + a[p + 1] * 0.587 + a[p + 2] * 0.114;
  const pass = (src, horizontal) => {
    const out = new Uint8ClampedArray(src.length);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      let best = (y * w + x) * 4, bl = lum(src, best);
      for (let d = -radius; d <= radius; d++) {
        const xx = horizontal ? x + d : x, yy = horizontal ? y : y + d;
        if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
        const q = (yy * w + xx) * 4, l = lum(src, q);
        if (l > bl) { bl = l; best = q; }
      }
      const o = (y * w + x) * 4;
      out[o] = src[best]; out[o + 1] = src[best + 1]; out[o + 2] = src[best + 2]; out[o + 3] = Math.max(src[o + 3], src[best + 3]);
    }
    return out;
  };
  return pass(pass(rgba, true), false);
}

export function isVideoFile(file) {
  return /^video\//.test(file.type) || /\.(mp4|mov|m4v|webm)$/i.test(file.name || '');
}

// Opens a video so frames can be pulled from it. Call .frames(start, length, fps) for
// { width, height, frames: [{ rgba, delay }] } and .close() when done.
export async function openVideo(file) {
  const url = URL.createObjectURL(file);
  const v = document.createElement('video');
  v.muted = true; v.playsInline = true; v.preload = 'auto'; v.src = url;
  await new Promise((resolve, reject) => {
    v.onloadeddata = resolve;
    v.onerror = () => reject(new Error("Couldn't open that video. Try a .mp4 or .mov clip."));
    v.load();
  });
  // Frames are pulled at a modest size: the curtain is 20 x 26, so more pixels only cost memory.
  // Reading an LED grid off a screen recording needs more, so each bead covers several pixels.
  const c = document.createElement('canvas');
  const ctx = c.getContext('2d', { willReadFrequently: true });
  const seek = (t) => new Promise((resolve) => {
    const done = () => { v.removeEventListener('seeked', done); resolve(); };
    v.addEventListener('seeked', done);
    v.currentTime = t;
    setTimeout(done, 1500); // some browsers skip the event when the time doesn't change
  });
  return {
    duration: v.duration || 0,
    async frames(start = 0, length = 3, fps = 12, onProgress, { maxSide = 320 } = {}) {
      const n = Math.max(1, Math.min(480, Math.round(length * fps)));
      // Long clips are read smaller so a few hundred frames still fit in a phone's memory (~50 MB).
      const aspect = Math.min(v.videoWidth, v.videoHeight) / Math.max(v.videoWidth, v.videoHeight);
      const side = Math.max(140, Math.min(maxSide, Math.sqrt(50e6 / (n * 4 * aspect))));
      const k = Math.min(1, side / Math.max(v.videoWidth, v.videoHeight));
      const w = Math.max(1, Math.round(v.videoWidth * k)), h = Math.max(1, Math.round(v.videoHeight * k));
      c.width = w; c.height = h;
      const end = Math.max(0, (v.duration || length) - 0.05), out = [];
      for (let i = 0; i < n; i++) {
        await seek(Math.min(end, start + i / fps));
        ctx.drawImage(v, 0, 0, w, h);
        out.push({ rgba: ctx.getImageData(0, 0, w, h).data, delay: Math.round(1000 / fps) });
        onProgress?.(i + 1, n);
      }
      return { width: w, height: h, frames: out };
    },
    close() { v.removeAttribute('src'); v.load(); URL.revokeObjectURL(url); },
  };
}
