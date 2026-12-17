// Photo background studio. Finds the subject (on the phone: Google's on-device subject finder; anywhere: the
// plain-colour remover), lets the user fix edges with a brush, then puts a colour, gradient, blurred copy or
// another photo behind it. Everything happens on the device; the result is saved like any other file.
const MAX = 2048;
const COLORS = ['#ffffff', '#000000', '#f3f4f6', '#fde68a', '#fecaca', '#bbf7d0', '#bae6fd', '#ddd6fe', '#ef4444', '#f97316', '#22c55e', '#3b82f6', '#8b5cf6', '#ec4899'];
const GRADS = [['#5B6CFF', '#B44CF0'], ['#ff9a9e', '#fad0c4'], ['#43e97b', '#38f9d7'], ['#fa709a', '#fee140'], ['#30cfd0', '#330867'],
  ['#f6d365', '#fda085'], ['#0f2027', '#2c5364'], ['#e0eafc', '#cfdef3'], ['#a18cd1', '#fbc2eb'], ['#ffecd2', '#fcb69f']];
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const canvas = (w, h) => Object.assign(document.createElement('canvas'), { width: w, height: h });
const toBlob = (c, type, q) => new Promise((res, rej) => c.toBlob(b => b ? res(b) : rej(new Error('Could not create the image')), type, q));

async function loadBitmap(file) {
  const bmp = await createImageBitmap(file).catch(() => null);
  if (bmp) return bmp;
  const url = URL.createObjectURL(file);
  try {
    const img = new Image(); img.src = url; await img.decode(); return img;
  } catch { throw new Error('This photo could not be opened'); } finally { setTimeout(() => URL.revokeObjectURL(url), 1000); }
}
const loadUrl = async url => { const img = new Image(); img.src = url; await img.decode(); return img; };

// Mean over a (2r+1)^2 window, clipped at the borders: two running-sum passes, O(pixels) for any radius.
function boxMean(src, w, h, r, tmp, out) {
  for (let y = 0; y < h; y++) {
    const o = y * w;
    let acc = 0;
    for (let x = 0; x <= Math.min(r, w - 1); x++) acc += src[o + x];
    for (let x = 0; x < w; x++) {
      tmp[o + x] = acc / (Math.min(x + r, w - 1) - Math.max(x - r, 0) + 1);
      if (x + r + 1 < w) acc += src[o + x + r + 1];
      if (x - r >= 0) acc -= src[o + x - r];
    }
  }
  for (let x = 0; x < w; x++) {
    let acc = 0;
    for (let y = 0; y <= Math.min(r, h - 1); y++) acc += tmp[y * w + x];
    for (let y = 0; y < h; y++) {
      out[y * w + x] = acc / (Math.min(y + r, h - 1) - Math.max(y - r, 0) + 1);
      if (y + r + 1 < h) acc += tmp[(y + r + 1) * w + x];
      if (y - r >= 0) acc -= tmp[(y - r) * w + x];
    }
  }
  return out;
}

/**
 * Snaps the mask's edge to the photo's real edges (hair, fur, fingers) with a fast guided filter: the filter
 * runs on a copy of at most 1024 px, its coefficients are scaled up and applied to the full photo.
 * Where the mask is sure (inside the subject, far background) nothing changes.
 */
function refineMask(srcCanvas, maskCanvas) {
  const W = srcCanvas.width, H = srcCanvas.height;
  const k = Math.min(1, 1024 / Math.max(W, H)), w = Math.max(1, Math.round(W * k)), h = Math.max(1, Math.round(H * k)), n = w * h;
  const small = (c, alpha) => {
    const t = canvas(w, h).getContext('2d', { willReadFrequently: true });
    t.imageSmoothingQuality = 'high'; t.drawImage(c, 0, 0, w, h);
    const d = t.getImageData(0, 0, w, h).data, a = new Float32Array(n);
    for (let i = 0; i < n; i++) a[i] = alpha ? d[i * 4 + 3] / 255 : (d[i * 4] * 0.299 + d[i * 4 + 1] * 0.587 + d[i * 4 + 2] * 0.114) / 255;
    return a;
  };
  const I = small(srcCanvas, false), P = small(maskCanvas, true);
  const r = Math.max(2, Math.round(Math.max(w, h) / 160)), eps = 0.0015;
  const tmp = new Float32Array(n), mI = new Float32Array(n), mP = new Float32Array(n), A = new Float32Array(n), B = new Float32Array(n);
  boxMean(I, w, h, r, tmp, mI); boxMean(P, w, h, r, tmp, mP);
  for (let i = 0; i < n; i++) { A[i] = I[i] * I[i]; B[i] = I[i] * P[i]; }
  const mII = boxMean(A, w, h, r, tmp, new Float32Array(n)), mIP = boxMean(B, w, h, r, tmp, new Float32Array(n));
  for (let i = 0; i < n; i++) {
    const a = (mIP[i] - mI[i] * mP[i]) / (mII[i] - mI[i] * mI[i] + eps);
    A[i] = a; B[i] = mP[i] - a * mI[i];
  }
  const mA = boxMean(A, w, h, r, tmp, mII), mB = boxMean(B, w, h, r, tmp, mIP);
  // also how unsure the original mask is around each pixel: only that band is replaced
  const band = boxMean(P.map(v => v * (1 - v) * 4), w, h, r, tmp, mI);
  const sd = srcCanvas.getContext('2d').getImageData(0, 0, W, H).data;
  const mctx = maskCanvas.getContext('2d');
  const md = mctx.getImageData(0, 0, W, H);
  const o = md.data;
  for (let y = 0; y < H; y++) {
    const sy = Math.min(h - 1, Math.max(0, (y + 0.5) * k - 0.5)), y0 = Math.floor(sy), y1 = Math.min(h - 1, y0 + 1), fy = sy - y0;
    for (let x = 0; x < W; x++) {
      const sx = Math.min(w - 1, Math.max(0, (x + 0.5) * k - 0.5)), x0 = Math.floor(sx), x1 = Math.min(w - 1, x0 + 1), fx = sx - x0;
      const lerp = arr => (arr[y0 * w + x0] * (1 - fx) + arr[y0 * w + x1] * fx) * (1 - fy) + (arr[y1 * w + x0] * (1 - fx) + arr[y1 * w + x1] * fx) * fy;
      const u = Math.min(1, lerp(band) * 3);
      if (u < 0.02) continue;
      const i = (y * W + x) * 4;
      const lum = (sd[i] * 0.299 + sd[i + 1] * 0.587 + sd[i + 2] * 0.114) / 255;
      const p0 = o[i + 3] / 255;
      let q = lerp(mA) * lum + lerp(mB);
      q = Math.min(1, Math.max(0, (q - 0.03) / 0.94));
      q = Math.min(p0 + 0.4, Math.max(p0 - 0.4, q));  // sharpen the edge, never punch holes or add blobs
      o[i + 3] = Math.round((p0 * (1 - u) + q * u) * 255);
    }
  }
  mctx.putImageData(md, 0, 0);
}

export function bgEditor({ toast, save, native, savedMsg = 'Saved to Pictures — see Library' }) {
  let el, view, vx, W = 0, H = 0, src, mask, mk, cut, cx, name = 'photo', key = null, dirty = false, frame = 0;
  const undo = [];
  const st = { bg: { type: 'none' }, tab: 'bg', tool: 'erase', size: 36, feather: 1, scale: 1, dx: 0, dy: 0, shadow: false, pointer: null };

  function build() {
    el = document.createElement('div');
    el.className = 'bge hidden';
    el.setAttribute('role', 'dialog'); el.setAttribute('aria-modal', 'true'); el.setAttribute('aria-label', 'Photo background');
    const sw = (attrs, inner, label) => `<button class="bge-sw" ${attrs} aria-label="${esc(label)}" title="${esc(label)}">${inner}</button>`;
    el.innerHTML = `
      <header class="bge-top">
        <button class="icon-btn" data-a="close" aria-label="Close"><svg class="i"><use href="#i-x"/></svg></button>
        <b class="grow">Photo background</b>
        <button class="icon-btn" data-a="undo" aria-label="Undo" disabled><svg class="i"><use href="#i-undo"/></svg></button>
        <button class="btn sm primary" data-a="save"><svg class="i sm"><use href="#i-download"/></svg><span>Save</span></button>
      </header>
      <div class="bge-stage"><canvas class="bge-view"></canvas>
        <button class="btn sm bge-fit hidden" data-a="fit">Fit</button>
        <div class="bge-busy hidden"><span class="spin"></span><span class="bge-msg"></span></div></div>
      <div class="bge-bottom">
        <div class="seg bge-tabs" role="tablist">
          <button role="tab" data-tab="bg" class="active">Background</button>
          <button role="tab" data-tab="brush">Fix edges</button>
          <button role="tab" data-tab="subject">Subject</button>
        </div>
        <div class="bge-panel" data-panel="bg">
          <div class="bge-swatches">
            ${sw('data-bg="none"', '<i class="checker"></i>', 'Transparent')}
            ${sw('data-bg="blur"', '<i class="blurred"></i>', 'Blurred photo')}
            ${sw('data-bg="original"', '<i class="orig"></i>', 'Original background')}
            ${sw('data-bg="photo"', '<svg class="i sm"><use href="#i-image"/></svg>', 'Another photo')}
            <label class="bge-sw custom" title="Any colour" aria-label="Any colour"><input type="color" value="#7466ff"><i></i></label>
            ${COLORS.map(c => sw(`data-bg="color" data-c="${c}"`, `<i style="background:${c}"></i>`, 'Colour ' + c)).join('')}
            ${GRADS.map(([a, b]) => sw(`data-bg="grad" data-c="${a},${b}"`, `<i style="background:linear-gradient(135deg,${a},${b})"></i>`, 'Gradient')).join('')}
          </div>
          <p class="help bge-hint">Saved as PNG when the background is transparent, otherwise as JPG.</p>
        </div>
        <div class="bge-panel hidden" data-panel="brush">
          <div class="row" style="gap:8px">
            <div class="seg" style="flex:1"><button data-tool="erase" class="active">Erase</button><button data-tool="restore">Restore</button></div>
          </div>
          <label class="bge-range"><span>Brush</span><input type="range" min="6" max="120" value="36" data-k="size"></label>
          <label class="bge-range"><span>Soft edge</span><input type="range" min="0" max="8" value="1" data-k="feather"></label>
          <div class="bge-actions">
            <button class="btn sm ghost" data-a="auto">Find subject again</button>
            <button class="btn sm ghost" data-a="plain">Remove plain colour</button>
            <button class="btn sm ghost" data-a="reset">Keep everything</button>
          </div>
          <p class="help bge-hint">Paint over the photo; the faded part is what was removed. Pinch with two fingers to zoom in for fine edges.</p>
        </div>
        <div class="bge-panel hidden" data-panel="subject">
          <label class="bge-range"><span>Size</span><input type="range" min="20" max="200" value="100" data-k="scale"></label>
          <div class="bge-actions">
            <label class="switch" style="flex:1"><span>Shadow</span><input type="checkbox" data-k="shadow"><span class="t"></span></label>
            <button class="btn sm ghost" data-a="center">Center</button>
          </div>
          <p class="help bge-hint">Drag the subject to move it.</p>
        </div>
      </div>
      <input type="file" accept="image/*" hidden class="bge-photo">`;
    document.body.append(el);
    view = el.querySelector('.bge-view'); vx = view.getContext('2d');
    el.addEventListener('click', onClick);
    el.querySelector('input[type=color]').addEventListener('input', e => setBg({ type: 'color', c: e.target.value }));
    el.querySelector('.bge-photo').addEventListener('change', async e => {
      const f = e.target.files[0]; e.target.value = '';
      if (!f) return;
      try { setBg({ type: 'photo', img: await loadBitmap(f) }); } catch (err) { toast(err.message, true); }
    });
    el.querySelectorAll('input[type=range]').forEach(r => r.addEventListener('input', () => {
      const k = r.dataset.k, v = +r.value;
      if (k === 'scale') st.scale = v / 100; else st[k] = v;
      if (k === 'feather') rebuildCut();
      draw();
    }));
    el.querySelector('[data-k=shadow]').addEventListener('change', e => { st.shadow = e.target.checked; draw(); });
    view.addEventListener('pointerdown', down);
    view.addEventListener('pointermove', move);
    ['pointerup', 'pointercancel'].forEach(t => view.addEventListener(t, up));
    view.addEventListener('pointerleave', e => { if (e.pointerType === 'mouse' && !drag) { st.pointer = null; draw(); } });
    view.addEventListener('wheel', wheel, { passive: false });
  }

  // ---- pictures
  function rebuildCut() {
    cx.globalCompositeOperation = 'copy';
    cx.drawImage(src, 0, 0);
    cx.globalCompositeOperation = 'destination-in';
    cx.filter = st.feather ? `blur(${(st.feather * Math.max(W, H) / 1400).toFixed(2)}px)` : 'none';
    cx.drawImage(mask, 0, 0);
    cx.filter = 'none';
    cx.globalCompositeOperation = 'source-over';
  }
  function cover(ctx, img, w, h, grow = 1) {
    const iw = img.width, ih = img.height, k = Math.max(w / iw, h / ih) * grow;
    ctx.drawImage(img, (w - iw * k) / 2, (h - ih * k) / 2, iw * k, ih * k);
  }
  function subjectBox(w, h) {
    const sw = w * st.scale, sh = h * st.scale;
    return [(w - sw) / 2 + st.dx * w, (h - sh) / 2 + st.dy * h, sw, sh];
  }
  function paint(ctx, w, h) {
    ctx.clearRect(0, 0, w, h);
    const b = st.bg;
    if (b.type === 'color') { ctx.fillStyle = b.c; ctx.fillRect(0, 0, w, h); }
    else if (b.type === 'grad') {
      const [c1, c2] = b.c.split(','), g = ctx.createLinearGradient(0, 0, w, h);
      g.addColorStop(0, c1); g.addColorStop(1, c2); ctx.fillStyle = g; ctx.fillRect(0, 0, w, h);
    } else if (b.type === 'blur') {
      ctx.filter = `blur(${Math.round(Math.max(w, h) / 70)}px)`; cover(ctx, src, w, h, 1.08); ctx.filter = 'none';
    } else if (b.type === 'original') ctx.drawImage(src, 0, 0, w, h);
    else if (b.type === 'photo' && b.img) cover(ctx, b.img, w, h);
    const [x, y, sw, sh] = subjectBox(w, h);
    if (st.shadow) {
      ctx.save();
      ctx.shadowColor = 'rgba(0,0,0,.45)'; ctx.shadowBlur = Math.max(w, h) / 45; ctx.shadowOffsetY = Math.max(w, h) / 160;
      ctx.drawImage(cut, x, y, sw, sh);
      ctx.restore();
    } else ctx.drawImage(cut, x, y, sw, sh);
  }
  function draw() {
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      if (st.tab === 'brush') {  // the whole photo, faded where it was removed, so it can be painted back
        vx.clearRect(0, 0, W, H);
        vx.globalAlpha = 0.28; vx.drawImage(src, 0, 0); vx.globalAlpha = 1;
        vx.drawImage(cut, 0, 0);
        const p = st.pointer;
        if (p) {
          const r = brushPx() / 2;
          vx.lineWidth = Math.max(2, W / 500);
          vx.strokeStyle = 'rgba(255,255,255,.95)'; vx.beginPath(); vx.arc(p.x, p.y, r, 0, Math.PI * 2); vx.stroke();
          vx.strokeStyle = 'rgba(0,0,0,.6)'; vx.beginPath(); vx.arc(p.x, p.y, r + vx.lineWidth, 0, Math.PI * 2); vx.stroke();
        }
      } else paint(vx, W, H);
    });
  }

  // ---- background choice
  function setBg(bg) {
    st.bg = bg;
    el.querySelectorAll('.bge-sw').forEach(s => s.classList.toggle('active',
      s.dataset.bg === bg.type && (s.dataset.c || '') === (bg.type === 'color' || bg.type === 'grad' ? bg.c : '') ||
      (bg.type === 'color' && s.classList.contains('custom') && !COLORS.includes(bg.c))));
    if (bg.type === 'color' && !COLORS.includes(bg.c)) el.querySelector('.custom i').style.background = bg.c;
    if (st.tab === 'brush') tab('bg');
    dirty = true;
    draw();
  }

  // ---- mask tools
  const snapshot = () => {
    const c = canvas(W, H); c.getContext('2d').drawImage(mask, 0, 0);
    undo.push(c); if (undo.length > 8) undo.shift();
    el.querySelector('[data-a=undo]').disabled = false;
  };
  /** Plain or smoothly shaded backgrounds (product shots, logos, studio photos, scans): grows from the photo's edges
   *  through pixels that change only a little from their neighbour (so it follows a gradient) and stay near the
   *  background's colour, and stops at the subject's edge, where the colour jumps. */
  function plainRemove() {
    const t = canvas(W, H).getContext('2d', { willReadFrequently: true });
    t.filter = `blur(${Math.max(0.6, Math.max(W, H) / 1800).toFixed(2)}px)`;  // smooths JPEG noise
    t.drawImage(src, 0, 0);
    const d = t.getImageData(0, 0, W, H).data;
    const edge = [];
    for (let x = 0; x < W; x += 2) edge.push(x, (H - 1) * W + x);
    for (let y = 0; y < H; y += 2) edge.push(y * W, y * W + W - 1);
    const key = i => (d[i * 4] >> 4) << 8 | (d[i * 4 + 1] >> 4) << 4 | d[i * 4 + 2] >> 4;
    const counts = new Map();
    for (const i of edge) counts.set(key(i), (counts.get(key(i)) || 0) + 1);
    const top = [...counts.entries()].sort((x, y) => y[1] - x[1])[0][0];
    let r = 0, g = 0, b = 0, n = 0;
    for (const i of edge) if (key(i) === top) { r += d[i * 4]; g += d[i * 4 + 1]; b += d[i * 4 + 2]; n++; }
    r /= n; g /= n; b /= n;
    const far2 = 110 * 110, step2 = 11 * 11;
    const fromBg = i => (d[i * 4] - r) ** 2 + (d[i * 4 + 1] - g) ** 2 + (d[i * 4 + 2] - b) ** 2;
    const step = (i, j) => (d[i * 4] - d[j * 4]) ** 2 + (d[i * 4 + 1] - d[j * 4 + 1]) ** 2 + (d[i * 4 + 2] - d[j * 4 + 2]) ** 2;
    const bgPx = new Uint8Array(W * H), q = new Int32Array(W * H);
    let qh = 0, qt = 0;
    const seed = i => { if (!bgPx[i] && fromBg(i) < far2 * 0.35) { bgPx[i] = 1; q[qt++] = i; } };
    for (let x = 0; x < W; x++) { seed(x); seed((H - 1) * W + x); }
    for (let y = 0; y < H; y++) { seed(y * W); seed(y * W + W - 1); }
    const push = (j, i) => { if (!bgPx[j] && step(i, j) < step2 && fromBg(j) < far2) { bgPx[j] = 1; q[qt++] = j; } };
    while (qh < qt) {
      const i = q[qh++], x = i % W;
      if (x > 0) push(i - 1, i);
      if (x < W - 1) push(i + 1, i);
      if (i >= W) push(i - W, i);
      if (i < W * (H - 1)) push(i + W, i);
    }
    const out = mk.createImageData(W, H), o = out.data;
    for (let i = 0; i < W * H; i++) {
      if (bgPx[i]) continue;
      // edge pixels get partial see-through by how far their colour is from the background next to them (anti-aliasing)
      const x = i % W;
      let near = 1e9;
      if (x > 0 && bgPx[i - 1]) near = Math.min(near, step(i, i - 1));
      if (x < W - 1 && bgPx[i + 1]) near = Math.min(near, step(i, i + 1));
      if (i >= W && bgPx[i - W]) near = Math.min(near, step(i, i - W));
      if (i < W * (H - 1) && bgPx[i + W]) near = Math.min(near, step(i, i + W));
      o[i * 4 + 3] = near === 1e9 ? 255 : Math.round(255 * Math.min(1, Math.max(0.15, (Math.sqrt(near) - 11) / 40)));
    }
    mk.putImageData(out, 0, 0);
    rebuildCut(); draw();
    return qt / (W * H);
  }
  async function auto(first) {
    busy(native ? 'Finding the subject…' : 'Removing the background…');
    try {
      if (!native) throw Object.assign(new Error(''), { quiet: true });
      const r = JSON.parse(await native(key));
      busy('Sharpening the edges…');
      await new Promise(res => setTimeout(res, 30));
      mk.globalCompositeOperation = 'copy'; mk.imageSmoothingQuality = 'high';
      mk.drawImage(await loadUrl(r.mask), 0, 0, W, H);
      mk.globalCompositeOperation = 'source-over';
      try { refineMask(src, mask); } catch (e) { console.warn(e); }
      rebuildCut(); draw();
      if (first) toast(r.kind === 'people' ? 'Background removed (people finder). Pinch to zoom and fix edges.' : 'Background removed. Pinch to zoom and fix any edge.');
    } catch (e) {
      const share = plainRemove();
      if (!e.quiet) toast(e.message || String(e), true, 6000);
      else if (share < 0.03) toast('No plain background found. Use Fix edges to paint it away.', true, 6000);
    } finally { busy(''); }
  }

  // ---- pointer: paint the mask (Fix edges) or drag the subject (other tabs)
  const pos = e => { const r = view.getBoundingClientRect(); return { x: (e.clientX - r.left) * W / r.width, y: (e.clientY - r.top) * H / r.height, k: W / r.width }; };
  const brushPx = () => st.size * (W / view.getBoundingClientRect().width);
  let drag = null;
  const fingers = new Map(), zoom = { z: 1, x: 0, y: 0 };
  function applyZoom() {
    zoom.z = Math.min(8, Math.max(1, zoom.z));
    if (zoom.z === 1) zoom.x = zoom.y = 0;
    view.style.transform = zoom.z === 1 ? '' : `translate(${zoom.x}px, ${zoom.y}px) scale(${zoom.z})`;
    el.querySelector('.bge-fit').classList.toggle('hidden', zoom.z === 1);
  }
  const pinch = () => { const [a, b] = [...fingers.values()]; return { d: Math.hypot(a.x - b.x, a.y - b.y) || 1, x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }; };
  function down(e) {
    view.setPointerCapture(e.pointerId);
    fingers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (fingers.size === 2) {  // second finger: zoom instead, and take back the dot the first finger made
      if (drag?.brush && undo.length) { const c = undo.pop(); mk.globalCompositeOperation = 'copy'; mk.drawImage(c, 0, 0); mk.globalCompositeOperation = 'source-over'; rebuildCut(); el.querySelector('[data-a=undo]').disabled = !undo.length; }
      const g = pinch();
      drag = { pinch: true, d0: g.d, x0: g.x, y0: g.y, z0: zoom.z, px: zoom.x, py: zoom.y };
      st.pointer = null; draw();
      return;
    }
    if (fingers.size > 2 || drag?.pinch) return;
    const p = pos(e);
    if (st.tab === 'brush') { snapshot(); drag = { brush: true, last: p }; stroke(p, p); }
    else drag = { x: p.x, y: p.y, dx: st.dx, dy: st.dy };
    dirty = true;
  }
  function move(e) {
    if (fingers.has(e.pointerId)) fingers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (drag?.pinch) {
      if (fingers.size >= 2) {
        const g = pinch(), z = Math.min(8, Math.max(1, drag.z0 * g.d / drag.d0)), r = view.parentElement.getBoundingClientRect();
        const cx = drag.x0 - (r.left + r.width / 2), cy = drag.y0 - (r.top + r.height / 2);  // keep the spot under the fingers in place
        zoom.z = z; zoom.x = drag.px + (g.x - drag.x0) + (cx - drag.px) * (1 - z / drag.z0); zoom.y = drag.py + (g.y - drag.y0) + (cy - drag.py) * (1 - z / drag.z0);
        applyZoom();
      }
      return;
    }
    const p = pos(e);
    if (st.tab === 'brush') { st.pointer = p; if (drag?.brush) { stroke(drag.last, p); drag.last = p; } draw(); return; }
    if (!drag) return;
    st.dx = drag.dx + (p.x - drag.x) / W; st.dy = drag.dy + (p.y - drag.y) / H;
    draw();
  }
  function up(e) {
    fingers.delete(e.pointerId);
    if (drag?.pinch && fingers.size) return;  // wait for every finger to lift
    drag = null;
    if (st.tab === 'brush') { st.pointer = null; draw(); }
  }
  function wheel(e) {
    e.preventDefault();
    const r = view.parentElement.getBoundingClientRect(), z0 = zoom.z, z = Math.min(8, Math.max(1, z0 * Math.exp(-e.deltaY * 0.0015)));
    const cx = e.clientX - (r.left + r.width / 2), cy = e.clientY - (r.top + r.height / 2);
    zoom.x += (cx - zoom.x) * (1 - z / z0); zoom.y += (cy - zoom.y) * (1 - z / z0); zoom.z = z;
    applyZoom();
  }
  function stroke(a, b) {
    mk.globalCompositeOperation = st.tool === 'erase' ? 'destination-out' : 'source-over';
    mk.strokeStyle = '#000'; mk.lineCap = mk.lineJoin = 'round'; mk.lineWidth = brushPx();
    mk.beginPath(); mk.moveTo(a.x, a.y); mk.lineTo(b.x + 0.01, b.y); mk.stroke();
    mk.globalCompositeOperation = 'source-over';
    rebuildCut();
  }

  // ---- buttons
  function tab(t) {
    st.tab = t;
    el.querySelectorAll('[data-tab]').forEach(b => { b.classList.toggle('active', b.dataset.tab === t); b.setAttribute('aria-selected', b.dataset.tab === t); });
    el.querySelectorAll('[data-panel]').forEach(p => p.classList.toggle('hidden', p.dataset.panel !== t));
    view.classList.toggle('painting', t === 'brush');
    draw();
  }
  async function onClick(e) {
    const t = e.target.closest('[data-tab],[data-tool],[data-bg],[data-a]');
    if (!t || t.disabled) return;
    if (t.dataset.tab) return tab(t.dataset.tab);
    if (t.dataset.tool) { st.tool = t.dataset.tool; el.querySelectorAll('[data-tool]').forEach(b => b.classList.toggle('active', b === t)); return; }
    if (t.dataset.bg) {
      if (t.dataset.bg === 'photo') return el.querySelector('.bge-photo').click();
      return setBg({ type: t.dataset.bg, c: t.dataset.c });
    }
    const a = t.dataset.a;
    if (a === 'close') return close();
    if (a === 'undo') {
      const c = undo.pop(); if (!c) return;
      mk.globalCompositeOperation = 'copy'; mk.drawImage(c, 0, 0); mk.globalCompositeOperation = 'source-over';
      el.querySelector('[data-a=undo]').disabled = !undo.length;
      rebuildCut(); draw();
    }
    if (a === 'auto') { snapshot(); auto(false); }
    if (a === 'plain') { snapshot(); if (plainRemove() < 0.03) toast('No plain background found around the edges', true); }
    if (a === 'reset') { snapshot(); mk.globalCompositeOperation = 'copy'; mk.fillStyle = '#000'; mk.fillRect(0, 0, W, H); mk.globalCompositeOperation = 'source-over'; rebuildCut(); draw(); }
    if (a === 'center') { st.dx = st.dy = 0; draw(); }
    if (a === 'fit') { zoom.z = 1; applyZoom(); }
    if (a === 'save') await saveIt(t);
  }
  async function saveIt(btn) {
    btn.disabled = true;
    try {
      const png = st.bg.type === 'none';
      const out = canvas(W, H);
      paint(out.getContext('2d'), W, H);
      const blob = await toBlob(out, png ? 'image/png' : 'image/jpeg', 0.93);
      await save({ name: `${name} (${png ? 'no background' : 'new background'}).${png ? 'png' : 'jpg'}`, blob, label: png ? 'PNG' : 'JPG', folder: 'Pictures' });
      dirty = false;
      toast(savedMsg);
    } catch (e) { toast(e.message || String(e), true); }
    finally { btn.disabled = false; }
  }
  function busy(msg) {
    el.querySelector('.bge-busy').classList.toggle('hidden', !msg);
    el.querySelector('.bge-msg').textContent = msg;
  }
  function close() {
    if (el.classList.contains('hidden')) return false;
    if (dirty && !confirm('Close without saving?')) return true;
    el.classList.add('hidden');
    document.documentElement.classList.remove('bge-open');
    return true;
  }

  return {
    status: msg => el && !el.querySelector('.bge-busy').classList.contains('hidden') && (el.querySelector('.bge-msg').textContent = msg),
    close,
    async open(file, nativeKey) {
      if (!el) build();
      key = nativeKey; name = (file.name || 'photo').replace(/\.[^.]+$/, '').slice(0, 80) || 'photo';
      const img = await loadBitmap(file);
      const k = Math.min(1, MAX / Math.max(img.width, img.height));
      W = Math.max(1, Math.round(img.width * k)); H = Math.max(1, Math.round(img.height * k));
      src = canvas(W, H); src.getContext('2d').drawImage(img, 0, 0, W, H);
      mask = canvas(W, H); mk = mask.getContext('2d'); mk.fillRect(0, 0, W, H);
      cut = canvas(W, H); cx = cut.getContext('2d');
      view.width = W; view.height = H;
      undo.length = 0; el.querySelector('[data-a=undo]').disabled = true;
      fingers.clear(); zoom.z = 1; applyZoom();
      Object.assign(st, { scale: 1, dx: 0, dy: 0, shadow: false, pointer: null });
      el.querySelector('[data-k=scale]').value = 100; el.querySelector('[data-k=shadow]').checked = false;
      rebuildCut();
      tab('bg'); setBg({ type: 'none' }); dirty = false;
      el.classList.remove('hidden');
      document.documentElement.classList.add('bge-open');
      await auto(true);
    },
  };
}
