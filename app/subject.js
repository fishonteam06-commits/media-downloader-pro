// High-accuracy cut-out for the web version: BiRefNet-lite (MIT licence), the 512 px browser export, run with ONNX Runtime Web.
// (The 1024 px exports run out of memory in browsers.)
// It finds any main subject (people, pets, products, logos, plants) and gives a soft mask with fine edges.
// WebGPU is used when the browser has it; the model downloads once and stays in the browser's cache.
const ORT = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.31.1/dist/';
const HF = 'https://huggingface.co/studioludens/birefnet-lite-512/resolve/main/onnx/';
const SIZE = 512, MEAN = [0.485, 0.456, 0.406], STD = [0.229, 0.224, 0.225];
const CACHE = 'mdp-models-v2';

let gpuInfo = null, sessionP = null;
export async function gpu() {
  if (gpuInfo) return gpuInfo;
  try {
    const a = navigator.gpu && await navigator.gpu.requestAdapter();
    gpuInfo = { ok: !!a, f16: !!a?.features?.has('shader-f16') };
  } catch { gpuInfo = { ok: false, f16: false }; }
  return gpuInfo;
}
// Phones without WebGPU would wait minutes on the CPU: they use the quick people finder instead.
export async function canRun() {
  const g = await gpu();
  return g.ok || !matchMedia('(pointer: coarse)').matches;
}
async function fetchModel(url, mb, status) {
  let cache = null;
  try { caches.delete('mdp-models-v1'); } catch {}
  try { cache = await caches.open(CACHE); const hit = await cache.match(url); if (hit) return new Uint8Array(await hit.arrayBuffer()); } catch {}
  const res = await fetch(url);
  if (!res.ok) throw new Error('HTTP ' + res.status);
  const total = +res.headers.get('content-length') || mb * 1e6;
  const reader = res.body.getReader(), parts = [];
  let got = 0, last = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value); got += value.length;
    const pct = Math.min(99, Math.floor(got * 100 / total));
    if (pct !== last) { last = pct; status(`Getting the accurate model (${mb} MB, one time)… ${pct}%`); }
  }
  const blob = new Blob(parts);
  try { await cache?.put(url, new Response(blob, { headers: { 'content-type': 'application/octet-stream' } })); } catch {}
  return new Uint8Array(await blob.arrayBuffer());
}
// WebGPU runs each step as one shader, and phones allow only 8 buffers per shader. BiRefNet has Split steps with
// 32 outputs and Concat steps with up to 1024 inputs, so they are rewritten into small trees of the same ops
// (the result is identical). This edits the ONNX protobuf directly; weights are copied untouched.
export function patchForGpu(b, K = 6) {
  const rd = p => { let x = 0, s = 0, v; do { v = b[p.i++]; x += (v & 0x7f) * 2 ** s; s += 7; } while (v & 0x80); return x; };
  function* fields(start, end) {
    const p = { i: start };
    while (p.i < end) {
      const at = p.i, tag = rd(p), f = Math.floor(tag / 8), wt = tag & 7;
      if (wt === 0) { const v = rd(p); yield { f, at, end: p.i, v }; }
      else if (wt === 2) { const L = rd(p), st = p.i; p.i += L; yield { f, at, s: st, end: p.i }; }
      else if (wt === 1 || wt === 5) { p.i += wt === 1 ? 8 : 4; yield { f, at, end: p.i }; }
      else throw new Error('Unexpected model format');
    }
  }
  const td = new TextDecoder(), te = new TextEncoder(), str = x => td.decode(b.subarray(x.s, x.end));
  const varint = n => { const o = []; while (n > 127) { o.push((n % 128) | 128); n = Math.floor(n / 128); } o.push(n); return o; };
  const cat = parts => { const len = parts.reduce((a, x) => a + x.length, 0), o = new Uint8Array(len); let i = 0; for (const x of parts) { o.set(x, i); i += x.length; } return o; };
  const enc = (f, d) => { d = typeof d === 'string' ? te.encode(d) : d; return cat([varint(f * 8 + 2), varint(d.length), d]); };
  let uid = 0;
  const node = (op, ins, outs, attrs) => enc(1, cat([...ins.map(x => enc(1, x)), ...outs.map(x => enc(2, x)), enc(3, 'mdp_n' + (++uid)), enc(4, op), ...attrs.map(a => enc(5, a))]));
  const init = (name, vals) => {
    const raw = new Uint8Array(vals.length * 8), dv = new DataView(raw.buffer);
    vals.forEach((v, i) => dv.setBigInt64(i * 8, BigInt(v), true));
    return enc(5, cat([[0x08, ...varint(vals.length)], [0x10, 7], enc(8, name), enc(9, raw)]));
  };
  const ints = t => { // TensorProto range -> int64 values
    let dt = 0, raw = null, vals = [];
    for (const x of fields(t.s, t.end)) {
      if (x.f === 2) dt = x.v;
      else if (x.f === 9) raw = b.subarray(x.s, x.end);
      else if (x.f === 7) { if (x.s == null) vals.push(x.v); else { const p = { i: x.s }; while (p.i < x.end) vals.push(rd(p)); } }
    }
    if (dt !== 7) return null;
    if (raw) { const dv = new DataView(raw.buffer, raw.byteOffset, raw.byteLength); vals = []; for (let k = 0; k < raw.byteLength; k += 8) vals.push(Number(dv.getBigInt64(k, true))); }
    return vals;
  };
  const top = [...fields(0, b.length)], graph = top.find(x => x.f === 7);
  if (!graph) return b;
  const entries = [...fields(graph.s, graph.end)], tensors = new Map();
  for (const e of entries) {
    if (e.f === 5) { for (const y of fields(e.s, e.end)) if (y.f === 8) tensors.set(str(y), e); continue; }
    if (e.f !== 1) continue;
    const n = { ins: [], outs: [], op: '', attrs: [] };
    for (const y of fields(e.s, e.end)) {
      if (y.f === 1) n.ins.push(str(y)); else if (y.f === 2) n.outs.push(str(y)); else if (y.f === 4) n.op = str(y);
      else if (y.f === 5) n.attrs.push(y);
    }
    e.n = n;
    if (n.op === 'Constant') for (const a of n.attrs) { let name = '', t = null; for (const z of fields(a.s, a.end)) { if (z.f === 1) name = str(z); if (z.f === 5) t = z; } if (name === 'value' && t) tensors.set(n.outs[0], t); }
  }
  const extra = [], attrBytes = n => n.attrs.map(a => b.subarray(a.s, a.end));
  function concatTree(n) {
    const res = []; let ins = n.ins;
    while (ins.length > K) {
      const next = [];
      for (let i = 0; i < ins.length; i += K) {
        const chunk = ins.slice(i, i + K);
        if (chunk.length === 1) { next.push(chunk[0]); continue; }
        const nm = 'mdp_c' + (++uid); res.push(node('Concat', chunk, [nm], attrBytes(n))); next.push(nm);
      }
      ins = next;
    }
    res.push(node('Concat', ins, n.outs, attrBytes(n)));
    return res;
  }
  function splitTree(n, input, outs, sizes, res) {
    if (outs.length <= K) { const nm = 'mdp_k' + (++uid); extra.push(init(nm, sizes)); res.push(node('Split', [input, nm], outs, attrBytes(n))); return; }
    const per = Math.ceil(outs.length / K), gNames = [], gSizes = [], later = [];
    for (let i = 0; i < outs.length; i += per) {
      const o = outs.slice(i, i + per), sz = sizes.slice(i, i + per);
      if (o.length === 1) { gNames.push(o[0]); gSizes.push(sz[0]); continue; }
      const nm = 'mdp_g' + (++uid); gNames.push(nm); gSizes.push(sz.reduce((a, c) => a + c, 0)); later.push([nm, o, sz]);
    }
    splitTree(n, input, gNames, gSizes, res);
    for (const [nm, o, sz] of later) splitTree(n, nm, o, sz, res);
  }
  let changed = 0;
  const body = [];
  for (const e of entries) {
    const n = e.n;
    if (n?.op === 'Concat' && n.ins.length > K) { body.push(...concatTree(n)); changed++; continue; }
    if (n?.op === 'Split' && n.outs.length > K) {
      const t = tensors.get(n.ins[1] || ''), sizes = t && ints(t);
      if (sizes && sizes.length === n.outs.length) { const res = []; splitTree(n, n.ins[0], n.outs, sizes, res); body.push(...res); changed++; continue; }
    }
    body.push(b.subarray(e.at, e.end));
  }
  if (!changed) return b;
  body.push(...extra);
  const glen = body.reduce((a, x) => a + x.length, 0);
  return cat(top.flatMap(x => x.f === 7 ? [new Uint8Array([...varint(7 * 8 + 2), ...varint(glen)]), ...body] : [b.subarray(x.at, x.end)]));
}

let cur = () => {};
const say = m => cur(m);
function session() {
  return sessionP ||= (async () => {
    const g = await gpu();
    const fp16 = g.ok && g.f16;
    const bytes = await fetchModel(HF + (fp16 ? 'model_fp16.onnx' : 'model.onnx'), fp16 ? 98 : 192, say);
    say('Starting the model…');
    const ort = await import(ORT + 'ort.webgpu.min.mjs');
    ort.env.wasm.wasmPaths = ORT;
    ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 2) : 1;
    const make = ep => ort.InferenceSession.create(ep === 'webgpu' ? patchForGpu(bytes) : bytes, { executionProviders: [ep], graphOptimizationLevel: 'all' });
    const cpu = () => { if (matchMedia('(pointer: coarse)').matches) throw new Error('This browser cannot run the accurate model'); say('Starting the model…'); return make('wasm'); };
    let s, ep = g.ok ? 'webgpu' : 'wasm';
    try { s = await make(ep); } catch (e) { if (ep !== 'webgpu') throw e; console.warn('webgpu failed, using the CPU', e); ep = 'wasm'; s = await cpu(); }
    return { ort, s, ep, cpu };
  })().catch(e => { sessionP = null; throw e; });
}
const f16 = (() => { // float32 -> float16 bits, for models whose input is half precision
  const f = new Float32Array(1), u = new Uint32Array(f.buffer);
  return v => { f[0] = v; const x = u[0], s = (x >>> 16) & 0x8000, e = ((x >>> 23) & 0xff) - 112, m = x & 0x7fffff;
    if (e <= 0) return s; if (e >= 31) return s | 0x7c00; return s | (e << 10) | (m >>> 13); };
})();
const h2f = h => { const s = h & 0x8000 ? -1 : 1, e = (h >> 10) & 0x1f, m = h & 0x3ff; return e === 0 ? s * m * 2 ** -24 : e === 31 ? s * Infinity : s * (1 + m / 1024) * 2 ** (e - 15); };

// Start getting the model while the person picks a photo
export function warm() { canRun().then(ok => ok && session()).catch(() => {}); }

// file -> JSON string {mask: dataURL (alpha = subject), w, h, kind}
export async function subjectMask(file, status = () => {}) {
  cur = status;
  const { ort, s, ep } = await session();
  const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
  const c = new OffscreenCanvas(SIZE, SIZE), g = c.getContext('2d', { willReadFrequently: true });
  g.imageSmoothingQuality = 'high';
  g.drawImage(bmp, 0, 0, SIZE, SIZE);
  const px = g.getImageData(0, 0, SIZE, SIZE).data, n = SIZE * SIZE;
  const input = new Float32Array(3 * n);
  for (let i = 0; i < n; i++) for (let ch = 0; ch < 3; ch++) input[ch * n + i] = (px[i * 4 + ch] / 255 - MEAN[ch]) / STD[ch];
  const name = s.inputNames[0];
  const meta = s.inputMetadata?.find?.(m => m.name === name) || s.inputMetadata?.[0];
  const tensor = meta?.type === 'float16'
    ? new ort.Tensor('float16', Uint16Array.from(input, f16), [1, 3, SIZE, SIZE])
    : new ort.Tensor('float32', input, [1, 3, SIZE, SIZE]);
  await new Promise(r => setTimeout(r, 20)); // let the status paint before the heavy work
  let out;
  const t0 = Date.now(), base = ep === 'webgpu' ? 'Finding the subject…' : 'Finding the subject (up to a minute on this device)…';
  const tick = setInterval(() => status(`${base} ${Math.round((Date.now() - t0) / 1000)} s`), 1000);
  try { out = await s.run({ [name]: tensor }); }
  catch (e) {
    if (ep !== 'webgpu') throw e;
    console.warn('webgpu run failed', e);
    const st = await session();
    st.s = await st.cpu(); st.ep = 'wasm';
    out = await st.s.run({ [name]: new ort.Tensor('float32', input, [1, 3, SIZE, SIZE]) });
  } finally { clearInterval(tick); }
  const t = out.output_image || out[s.outputNames[s.outputNames.length - 1]];
  const d = t.data, half = t.type === 'float16';
  const m = new OffscreenCanvas(SIZE, SIZE), mg = m.getContext('2d'), img = mg.createImageData(SIZE, SIZE);
  let subject = 0;
  for (let i = 0; i < n; i++) {
    const v = half ? h2f(d[i]) : d[i];
    const a = Math.round(255 / (1 + Math.exp(-v)));
    img.data[i * 4 + 3] = a;
    if (a > 127) subject++;
  }
  for (const k in out) out[k].dispose?.();
  if (subject < n / 400) throw new Error('No clear subject found in this photo, so the plain-colour remover was used. Fix edges by hand if needed.');
  mg.putImageData(img, 0, 0);
  const blob = await m.convertToBlob({ type: 'image/png' });
  const url = await new Promise(r => { const fr = new FileReader(); fr.onload = () => r(fr.result); fr.readAsDataURL(blob); });
  return JSON.stringify({ mask: url, w: SIZE, h: SIZE, kind: 'subject' });
}
