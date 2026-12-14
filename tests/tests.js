// Browser self-test: open tests/index.html. Results also go to the console and window.__results.
import { WORK_W, WORK_H, PANEL_W, PANEL_H, newBuffer, downscale, compositeLayers, transformBuffer, ledEncode } from '../js/raster.js';
import { createProject, renderPanel, serialize, deserialize, writableCel } from '../js/model.js';
import { encodeGIF, decodeGIF } from '../js/gif.js';
import { Stroke } from '../js/paint.js';
import { tween, centroid, text } from '../js/effects.js';
import { TEMPLATES } from '../js/templates.js';
import { layoutText } from '../js/font.js';
import { sceneFromText, renderScene, describeTips } from '../js/scene.js';
import { panelFrames, ledFrames, analyse } from '../js/exporter.js';
import { chatPrompt, parseSceneReply } from '../js/ai.js';
import { curtainize, removeBackground, toCels, subjectBox } from '../js/importer.js';
import { videoPrompt } from '../js/ai.js';
import { detectGrid, sampleGrid, gridToCel, mergeRepeats, findLoop } from '../js/capture.js';

const results = [];
const check = (name, ok, detail = '') => results.push({ name, ok: !!ok, detail });

// 1. A 100 x 130 drawing downscales to exactly 20 x 26.
check('Work canvas is 100 x 130', WORK_W === 100 && WORK_H === 130, `${WORK_W} x ${WORK_H}`);
const p = createProject('test');
const layerId = p.layers[1].id;
const buf = writableCel(p.frames[0], layerId);
for (let y = 0; y < 5; y++) for (let x = 0; x < 5; x++) buf.set([255, 0, 0, 255], (y * WORK_W + x) * 4);          // LED (0,0) full red
for (let y = 0; y < 5; y++) for (let x = 5; x < 10; x++) if (x < 7 || (x === 7 && y < 3)) buf.set([0, 0, 255, 255], (y * WORK_W + x) * 4); // LED (1,0) 13/25 blue
for (let y = 125; y < 130; y++) for (let x = 95; x < 100; x++) buf.set([255, 255, 255, 255], (y * WORK_W + x) * 4); // last LED white
const panel = renderPanel(p, p.frames[0]);
check('Downscale gives exactly 20 x 26 = 520 LEDs', panel.length === PANEL_W * PANEL_H * 3, `${panel.length / 3} pixels`);
check('Full 5 x 5 block keeps its exact color', panel[0] === 255 && panel[1] === 0 && panel[2] === 0, `[${panel[0]},${panel[1]},${panel[2]}]`);
check('Partly covered block is the area average', Math.abs(panel[5] - Math.round(255 * 13 / 25)) <= 1, `blue = ${panel[5]}, expected ${Math.round(255 * 13 / 25)}`);
check('Bottom-right block maps to LED (19, 25)', panel[(25 * 20 + 19) * 3] === 255, `${panel[(25 * 20 + 19) * 3]}`);
const small = downscale(compositeLayers([{ buf, opacity: 1, blend: 'normal' }]));
check('downscale() output size', small.length === 520 * 3);

// 2. GIF export has the right dimensions, frame count, timing and pixels.
const frames = [0, 1, 2].map((k) => {
  const rgb = new Uint8ClampedArray(520 * 3);
  for (let i = 0; i < 520; i++) rgb.set([(i * 3 + k * 40) % 256, (i * 7) % 256, (k * 90) % 256], i * 3);
  return { rgb, delay: 60 + k * 20 };
});
const gif = encodeGIF(frames, PANEL_W, PANEL_H, { loop: 0 });
const w = gif[6] | (gif[7] << 8), h = gif[8] | (gif[9] << 8);
check('GIF header says 20 x 26', w === 20 && h === 26, `${w} x ${h}`);
const dec = decodeGIF(gif);
check('GIF decodes to 3 frames of 20 x 26', dec.frames.length === 3 && dec.width === 20 && dec.height === 26);
check('GIF frame durations kept', dec.frames.map((f) => f.delay).join() === '60,80,100', dec.frames.map((f) => f.delay).join());
check('GIF loops forever', dec.loop === 0, `loop = ${dec.loop}`);
let maxErr = 0;
dec.frames.forEach((f, k) => { for (let i = 0; i < 520; i++) for (let c = 0; c < 3; c++) maxErr = Math.max(maxErr, Math.abs(f.rgba[i * 4 + c] - frames[k].rgb[i * 3 + c])); });
check('GIF pixels match the preview exactly', maxErr === 0, `max error ${maxErr}`);
const exp = analyse(ledFrames(p));
const ew = exp.bytes[6] | (exp.bytes[7] << 8), eh = exp.bytes[8] | (exp.bytes[9] << 8);
check('Project export is 20 x 26', ew === 20 && eh === 26, `${ew} x ${eh}, ${exp.size} bytes`);
const back = decodeGIF(exp.bytes).frames[0].rgba;
const ledPanel = ledEncode(panel, p.output);
let same = true;
for (let i = 0; i < 520; i++) for (let c = 0; c < 3; c++) if (back[i * 4 + c] !== ledPanel[i * 3 + c]) same = false;
check('Exported GIF equals the on-screen panel after LED correction', same);

// LED correction: full colors untouched, dark tones pushed toward off, hue kept.
const probe = Uint8ClampedArray.from([255, 128, 0, 30, 20, 60, 120, 60, 0, 4, 4, 4]);
const enc = ledEncode(probe, { ledGamma: 2.4, blackCut: 6 });
check('LED correction keeps full-brightness colors', enc[0] === 255 && Math.abs(enc[1] - 128) <= 1 && enc[2] === 0, `[${enc[0]},${enc[1]},${enc[2]}]`);
check('LED correction darkens a dim navy that would glow on the curtain', enc[5] <= 8, `[${enc[3]},${enc[4]},${enc[5]}]`);
check('LED correction keeps hue (dark orange stays orange)', enc[6] > 0 && Math.abs(enc[7] / enc[6] - 0.5) < 0.05, `[${enc[6]},${enc[7]},${enc[8]}]`);
check('Near-black switches LEDs off', enc[9] === 0 && enc[10] === 0 && enc[11] === 0);
const off = ledEncode(probe, { ledGamma: 1, blackCut: 0 });
check('Correction off leaves values unchanged', off.every((v, i) => v === probe[i]));

// 3. Soft brush and sub-pixel motion.
const s = new Stroke(newBuffer(), { color: [255, 255, 255] });
s.dab(50, 50, 10, 0.3);
check('Soft brush has partial alpha at the edge', s.target[(50 * WORK_W + 54) * 4 + 3] > 0 && s.target[(50 * WORK_W + 54) * 4 + 3] < 255);
const moved = transformBuffer(s.target, WORK_W, WORK_H, { dx: 2.5 });
const c0 = centroid(s.target), c1 = centroid(moved);
check('Sub-pixel move shifts by 2.5 cells (half an LED)', Math.abs(c1[0] - c0[0] - 2.5) < 0.15, `${(c1[0] - c0[0]).toFixed(2)}`);

// 4. Tween.
const tp = createProject('tween');
const lid = tp.layers[1].id;
tp.frames.push({ ...tp.frames[0], id: 'f2', cels: { ...tp.frames[0].cels } });
const a = new Stroke(writableCel(tp.frames[0], lid), { color: [255, 120, 0] }); a.dab(20, 60, 12, 0.5);
const b = new Stroke(writableCel(tp.frames[1], lid), { color: [255, 120, 0] }); b.dab(80, 60, 12, 0.5);
const added = tween(tp, { layerId: lid, startIndex: 0, endIndex: 1, steps: 5, auto: true, easing: 'linear' });
const xs = tp.frames.map((f) => centroid(f.cels[lid])[0]);
check('Tween adds 5 frames', added === 5 && tp.frames.length === 7);
check('Tween moves evenly start → end', xs.every((x, i) => !i || x > xs[i - 1]) && Math.abs(xs[3] - 50) < 1, xs.map((x) => x.toFixed(1)).join(' → '));

// 5. Project file round trip.
const json = JSON.stringify(serialize(p));
const p2 = deserialize(JSON.parse(json));
const panel2 = renderPanel(p2, p2.frames[0]);
check('Project file reopens identically', panel2.every((v, i) => v === panel[i]), `${json.length} bytes`);

// 6. Text.
const textP = createProject('text');
text(textP, { value: 'BOO', color: '#ff6a00' });
const tPanel = renderPanel(textP, textP.frames[0]);
let lit = 0; for (let i = 0; i < 520; i++) if (tPanel[i * 3] > 200) lit++;
const expectLit = layoutText('BOO', textP.font).cells.length;
check('"BOO" lights exactly its font pixels', lit === expectLit, `${lit} of ${expectLit} LEDs lit`);

// 7. Templates build, stay within limits.
for (const t of TEMPLATES) {
  const tp2 = t.build();
  const r = analyse(panelFrames(tp2));
  check(`Template "${t.name}"`, r.frames <= 100 && r.size <= 500 * 1024 && tp2.layers.length <= 10, `${r.frames} frames, ${(r.size / 1024).toFixed(1)} KB, ${tp2.layers.length} layers`);
}

// 8. Text-to-scene builder.
for (const prompt of ['orange pumpkin, stars, "BOO"', 'ghost rising, three bats, moon', 'witch flying across the moon with stars', 'lightning storm with rain', 'red beating heart, "LOVE" pulsing', 'snow falling slowly, "HAPPY HOLIDAYS"', 'skull with fire and green eyes', 'gingerbread man dancing', '3 spinning gifts', 'three ghosts flying', 'three witches', 'four pumpkins, "BOO"', '2 spiders', 'Christmas', 'Happy Diwali', 'New Year fireworks', 'Eid Mubarak', 'Easter', 'birthday "SAM"', 'Lunar New Year', 'Hanukkah', 'Holi', 'Halloween', 'christmas tree', 'santa sleigh with snow', 'wreath', '3 baubles', 'candy cane', 'jingle bells']) {
  const { scene, understood } = sceneFromText(prompt);
  const sp = renderScene(scene);
  const r = analyse(ledFrames(sp));
  check(`Scene "${prompt}"`, understood.length > 0 && r.frames <= 480 && r.size <= 200 * 1024 && sp.layers.length <= 10 && sp.frames[0].duration === 30, `${understood.join(', ')} · ${r.frames} frames, ${(r.size / 1024).toFixed(1)} KB`);
}
check('Scene builder doesn\'t spell out a description it can\'t draw', sceneFromText('unicorn galloping').unknown === true && !sceneFromText('unicorn galloping').scene);
const gb = sceneFromText('gingerbread man dancing').scene.elements;
check('Scene builder reads motion words for a subject', gb.length === 1 && gb[0].type === 'gingerbread' && gb[0].motion === 'dance', JSON.stringify(gb));
const three = sceneFromText('three purple bats').scene.elements[0];
check('Scene builder reads counts and colors', three.count === 3 && three.color === '#9b30ff', JSON.stringify(three));
const gh = sceneFromText('three ghosts flying').scene.elements.find((e) => e.type === 'ghost');
check('Scene builder reads "three ghosts flying"', gh && gh.count === 3 && gh.motion === 'cross', JSON.stringify(gh));
const wi = sceneFromText('three witches').scene;
const wiScene = renderScene(wi), wiL = wiScene.layers.find((l) => l.name === 'Witch').id;
const wiLit = (f) => { const c = wiScene.frames[f].cels[wiL]; let n = 0; if (c) for (let k = 3; k < c.length; k += 4) n += c[k] > 0; return n; };
check('"three witches" draws three witches', wi.elements[0].count === 3 && wiLit(5) > 0, `count ${wi.elements[0].count}, ${wiLit(5)} lit pixels`);
const xm = sceneFromText('Christmas').scene;
check('"Christmas" builds a tree, snow and a greeting', ['tree', 'snow', 'text'].every((t) => xm.elements.some((e) => e.type === t)), xm.elements.map((e) => e.type).join(', '));
const ct = sceneFromText('christmas tree', 'santa sleigh with snow', 'wreath', '3 baubles', 'candy cane', 'jingle bells').scene;
check('"christmas tree" gives the tree and greeting, no extra pieces', ct.elements.map((e) => e.type).join() === 'tree,text', ct.elements.map((e) => e.type).join(', '));
{
  const xp = renderScene(sceneFromText('Christmas').scene);
  const full = analyse(ledFrames(xp)).size;
  xp.output.maxColors = 16;
  const small = ledFrames(xp), smallSize = analyse(small).size;
  const used = new Set(); for (const f of small) for (let i = 0; i < f.rgb.length; i += 3) used.add((f.rgb[i] << 16) | (f.rgb[i + 1] << 8) | f.rgb[i + 2]);
  check('16-color export shrinks the GIF and keeps black exact', used.size <= 16 && used.has(0) && smallSize < full * 0.8, `${(full / 1024).toFixed(1)} KB → ${(smallSize / 1024).toFixed(1)} KB, ${used.size} colors`);
}
{
  const cp = chatPrompt('a dragon breathing fire');
  const reply = 'Here is your scene:\n```json\n{"name":"Dragon","frames":24,"frameMs":70,"background":{"top":"#000000","bottom":"#000000"},"elements":[{"type":"fire"},{"type":"text","text":"HI","color":"#ff6a00"}]}\n```\nEnjoy!';
  const sc = parseSceneReply(reply);
  let bad = ''; try { parseSceneReply('Sorry, I cannot help'); } catch (e) { bad = e.message; }
  check('Chat prompt and pasted reply round trip', cp.includes('a dragon breathing fire') && cp.includes('"elements"') && sc.name === 'Dragon' && renderScene(sc).frames.length === 24 && bad.length > 0, `prompt ${cp.length} chars; error "${bad.slice(0, 40)}…"`);
}
{
  const variants = {
    'curly quotes': '{\u201cname\u201d:\u201cX\u201d,\u201celements\u201d:[{\u201ctype\u201d:\u201cfire\u201d}]}',
    'comments and trailing commas': '{"name":"X", // the name\n "elements":[{"type":"fire",},], /* done */}',
    'bare keys and single quotes': "{name:'X', elements:[{type:'snow', color:'#ffffff'}]}",
    'prose with braces around it': 'Sure! I used {x,y} coordinates.\n```json\n{"name":"X","elements":[{"type":"stars"}]}\n```\nTweak {anything} you like.',
    'cut off mid-reply': '```json\n{"name":"X","frames":24,"elements":[{"type":"fire"},{"type":"text","text":"HI","col',
  };
  const fails = Object.entries(variants).filter(([, v]) => { try { return !parseSceneReply(v).elements.length; } catch (e) { return true; } }).map(([k]) => k);
  check('Pasted replies are repaired (quotes, comments, commas, bare keys, prose, cut off)', !fails.length, fails.join(', ') || `${Object.keys(variants).length} variants read`);
}
{
  const seen = new Set();
  for (let v = 0; v < 8; v++) {
    const sc = sceneFromText('Christmas', { version: v }).scene;
    seen.add(sc.elements.map((e) => e.type).join('+'));
    renderScene(sc);
  }
  check('"Christmas" has 8 different versions that all render', seen.size === 8, [...seen].join(' | '));
}
{
  const px = Uint8ClampedArray.from([30, 30, 34, 255, 230, 120, 40, 255]);
  curtainize(px);
  check('Curtain look pushes murky darks to near black and keeps bright colour', Math.max(px[0], px[1], px[2]) <= 12 && px[4] > 240 && px[6] < 40, `[${[...px.slice(0, 3)]}] [${[...px.slice(4, 7)]}]`);
}
{
  // Light grey gradient backdrop with an orange disc in the middle.
  const w = 60, h = 60, px = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const p = (y * w + x) * 4, inDisc = (x - 30) ** 2 + (y - 30) ** 2 < 144, g = 150 + x;
    px[p] = inDisc ? 255 : g; px[p + 1] = inDisc ? 120 : g; px[p + 2] = inDisc ? 0 : g; px[p + 3] = 255;
  }
  const out = removeBackground(px, w, h, 5);
  const at = (x, y) => [...out.slice((y * w + x) * 4, (y * w + x) * 4 + 3)];
  check('Background removal blacks out a gradient backdrop and keeps the subject', at(2, 2).join() === '0,0,0' && at(57, 50).join() === '0,0,0' && at(30, 30).join() === '255,120,0', `corner ${at(2, 2)}, centre ${at(30, 30)}`);
}
{
  // A thin white stick figure line on black, 400 px wide: it fades to almost nothing at 20 x 26.
  const w = 400, h = 520, px = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const p = (y * w + x) * 4; px[p + 3] = 255; if (Math.abs(x - 200) < 2) px[p] = px[p + 1] = px[p + 2] = 255; }
  const peak = (bold) => { const cel = toCels({ width: w, height: h, frames: [{ rgba: px }] }, { bold })[0].cel; const f = new Float32Array(WORK_W * WORK_H * 3); for (let p = 0, q = 0; p < cel.length; p += 4, q += 3) f[q] = cel[p]; const led = downscale(f); let m = 0; for (let p = 0; p < led.length; p += 3) m = Math.max(m, led[p]); return Math.round(m); };
  const plain = peak(0), bolder = peak(2);
  check('Bolder lines keeps a thin line visible on the curtain', bolder > plain * 2 && bolder > 120, `peak ${plain} → ${bolder}`);
}
const shapeScene = renderScene({ frames: 8, elements: [{ type: 'shape', shape: 'circle', r: 3, color: '#ff0000', keyframes: [{ t: 0, x: 4, y: 13 }, { t: 1, x: 16, y: 13 }] }] });
const xs2 = shapeScene.frames.map((f) => { const L = shapeScene.layers[1].id; return f.cels[L] ? centroid(f.cels[L])[0] : 0; });
check('AI shape keyframes move smoothly', xs2.every((x, i) => !i || x > xs2[i - 1]), xs2.map((x) => (x / 5).toFixed(1)).join(' → '));

// 9. Reading a 20 x 26 bead grid back off a phone screen recording (Govee app preview).
{
  const W = 300, H = 650, P = 11, GX = 40, GY = 120;
  const truth = (t) => { const a = new Uint8ClampedArray(520 * 3); for (let r = 0; r < 26; r++) for (let c = 0; c < 20; c++) { const v = Math.max(0, 255 - Math.hypot(c - (t * 2) % 20, r - (t * 3) % 26) * 50); a.set([v, v * 0.4, v > 40 ? 60 : 0], (r * 20 + c) * 3); } return a; };
  const shot = (t) => {
    const f = new Uint8ClampedArray(W * H * 4), tr = truth(t);
    for (let i = 3; i < f.length; i += 4) f[i] = 255;
    for (let y = 10; y < 30; y++) for (let x = 20; x < 280; x++) if ((x >> 2) % 2) f.set([255, 255, 255], (y * W + x) * 4); // status bar
    for (let r = 0; r < 26; r++) for (let c = 0; c < 20; c++) for (let y = -4; y <= 4; y++) for (let x = -4; x <= 4; x++) {
      if (x * x + y * y > 16) continue;
      f.set(tr.subarray((r * 20 + c) * 3, (r * 20 + c) * 3 + 3), (Math.round(GY + r * P + P / 2 + y) * W + Math.round(GX + c * P + P / 2 + x)) * 4);
    }
    return { rgba: f, delay: 50, tr };
  };
  const shots = []; for (let k = 0; k < 40; k++) shots.push(shot(Math.floor(k / 2) % 13));
  const g = detectGrid(shots, W, H);
  check('Grid capture finds the bead grid on the screen', Math.abs(g.x0 * W - GX) < 2 && Math.abs(g.x1 * W - (GX + 20 * P)) < 2 && Math.abs(g.y0 * H - GY) < 2 && Math.abs(g.y1 * H - (GY + 26 * P)) < 2,
    `x ${(g.x0 * W).toFixed(1)}–${(g.x1 * W).toFixed(1)}, y ${(g.y0 * H).toFixed(1)}–${(g.y1 * H).toFixed(1)}`);
  const read = shots.map((s) => ({ rgb: sampleGrid(s.rgba, W, H, g), delay: s.delay }));
  let err = 0; read.forEach((r, k) => { for (let i = 0; i < r.rgb.length; i++) err = Math.max(err, Math.abs(r.rgb[i] - shots[k].tr[i])); });
  check('Grid capture reads every bead exactly', err <= 1, `max error ${err}`);
  const loop = findLoop(read), merged = mergeRepeats(read.slice(0, loop));
  check('Grid capture finds the loop and merges repeated frames', loop === 26 && merged.length === 13 && merged.every((f) => f.delay === 100), `loop ${loop}, ${merged.length} frames`);
  const cel = gridToCel(merged[3].rgb), f = new Float32Array(WORK_W * WORK_H * 3);
  for (let p = 0, q = 0; p < cel.length; p += 4, q += 3) { f[q] = cel[p]; f[q + 1] = cel[p + 1]; f[q + 2] = cel[p + 2]; }
  const back = downscale(f); let e2 = 0; for (let i = 0; i < back.length; i++) e2 = Math.max(e2, Math.abs(back[i] - merged[3].rgb[i]));
  check('Captured beads survive the 5x canvas round trip', e2 < 1, `max error ${e2}`);
}

// 10. Video like the best community GIFs: zoom to a small subject on black so it fills the panel.
{
  const w = 360, h = 640, px = new Uint8ClampedArray(w * h * 4);
  for (let p = 3; p < px.length; p += 4) px[p] = 255;
  for (let y = 300; y < 360; y++) for (let x = 150; x < 200; x++) px.set([40, 220, 60], (y * w + x) * 4); // small green subject
  const box = subjectBox([{ rgba: px }], w, h);
  check('Zoom to subject crops around the subject in the panel shape', box && box.x <= 150 && box.x + box.w >= 200 && box.y <= 300 && box.y + box.h >= 360 && Math.abs(box.w / box.h - 20 / 26) < 0.03, JSON.stringify(box));
  const cel = toCels({ width: w, height: h, frames: [{ rgba: px, delay: 30 }] }, { zoom: true, blocky: true })[0].cel;
  const f = new Float32Array(WORK_W * WORK_H * 3); for (let p = 0, q = 0; p < cel.length; p += 4, q += 3) { const a = cel[p + 3] / 255; f[q] = cel[p] * a; f[q + 1] = cel[p + 1] * a; f[q + 2] = cel[p + 2] * a; }
  const led = downscale(f); let lit = 0; for (let i = 0; i < 520; i++) if (led[i * 3 + 1] > 100) lit++;
  check('Zoomed subject fills most of the panel', lit > 300, `${lit} of 520 beads lit (about 30 without zoom)`);
  const bgKept = removeBackground(px, w, h, 5);
  check('Background removal leaves clips already on black alone', bgKept[(330 * w + 175) * 4 + 1] === 220);
  const tips = (t) => describeTips(t).map((x) => x.tip).join(' | ');
  check('Description coach suggests movement and a backdrop for a still subject', /movement/i.test(tips('gingerbread man')) && /behind it/i.test(tips('gingerbread man')), tips('gingerbread man'));
  check('Description coach is happy with a moving subject and backdrop', /Looks good/.test(tips('gingerbread man dancing with twinkling stars')), tips('gingerbread man dancing with twinkling stars'));
  check('Description coach points unknown subjects to AI video', /AI video/.test(tips('unicorn')));
  const vp = videoPrompt('a dancing elf');
  check('Video prompt asks for black background and a steady, filling subject', /black background/i.test(vp) && /camera/i.test(vp) && /filling/i.test(vp) && vp.startsWith('a dancing elf.'), vp.slice(0, 60) + '…');
}

const out = document.getElementById('out');
for (const r of results) {
  const li = document.createElement('li');
  li.className = r.ok ? 'pass' : 'fail';
  li.textContent = `${r.ok ? '✓' : '✗'} ${r.name}${r.detail ? ` (${r.detail})` : ''}`;
  out.appendChild(li);
  console.log(li.textContent);
}
const failed = results.filter((r) => !r.ok).length;
document.getElementById('summary').textContent = failed ? `${failed} of ${results.length} checks failed` : `All ${results.length} checks passed`;
document.getElementById('summary').className = failed ? 'fail' : 'pass';
window.__results = results;
