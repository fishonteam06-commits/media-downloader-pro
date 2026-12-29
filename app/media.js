// Video and audio conversion in the browser with ffmpeg (WebAssembly build, loaded once from the CDN).
// The same rules as the app's engine: copy streams when nothing needs re-encoding (instant), else encode.
const CORE = 'https://cdn.jsdelivr.net/npm/@ffmpeg/core@0.12.10/dist/umd/';
const WORKER = `let core;
const done = (id, data, tr) => postMessage({ type: 'done', id, data }, tr || []);
self.onmessage = async ({ data: m }) => {
  try {
    if (m.type === 'load') {
      importScripts(m.core + 'ffmpeg-core.js');
      core = await self.createFFmpegCore({ mainScriptUrlOrBlob: m.core + 'ffmpeg-core.js#' + btoa(JSON.stringify({ wasmURL: m.wasm })) });
      core.setLogger(d => postMessage({ type: 'log', msg: d.message }));
      return done(m.id);
    }
    if (m.type === 'mount') {
      try { core.FS.mkdir('/in'); } catch {}
      try { core.FS.mount(core.FS.filesystems.WORKERFS, { files: [m.file] }, '/in'); return done(m.id, '/in/' + m.file.name); }
      catch { core.FS.writeFile('/w_' + m.file.name, new Uint8Array(await m.file.arrayBuffer())); return done(m.id, '/w_' + m.file.name); }
    }
    if (m.type === 'unmount') { try { core.FS.unmount('/in'); } catch {} for (const p of m.paths || []) { try { core.FS.unlink(p); } catch {} } return done(m.id); }
    if (m.type === 'exec') { core.setTimeout(-1); core.exec(...m.args); const r = core.ret; core.reset(); return done(m.id, r); }
    if (m.type === 'read') { const d = core.FS.readFile(m.path); try { core.FS.unlink(m.path); } catch {} return done(m.id, d, [d.buffer]); }
  } catch (e) { postMessage({ type: 'error', id: m.id, msg: String(e && e.message || e) }); }
};`;

let w = null, loadP = null, seq = 0;
const waits = new Map();
let onLog = null;
function call(type, extra = {}) {
  const id = ++seq;
  return new Promise((res, rej) => { waits.set(id, { res, rej }); w.postMessage({ type, id, ...extra }); });
}
// One shared download, with a progress count for whoever is waiting; the browser caches the file for next time
let wasmP = null, wasmNote = '';
const watchers = new Set();
const tell = t => { wasmNote = t; watchers.forEach(f => f(t)); };
function getWasm() {
  return wasmP ||= (async () => {
    const res = await fetch(CORE + 'ffmpeg-core.wasm');
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const rd = res.body.getReader(), parts = [];
    let got = 0, shown = -1;
    for (;;) {
      const { done, value } = await rd.read();
      if (done) break;
      parts.push(value); got += value.length;
      const pct = Math.min(99, Math.round(got / 32.3e4)); // about 32 MB once unpacked (7 MB to download)
      if (pct !== shown) tell(`Getting the converter (7 MB, one time)… ${shown = pct}%`);
    }
    tell('');
    return URL.createObjectURL(new Blob(parts, { type: 'application/wasm' }));
  })().catch(e => { wasmP = null; tell(''); throw e; });
}
const cancelled = why => Object.assign(new Error(why), { cancelled: true });
let gen = 0, stopLoad = null; // gen changes on every reset, so a load that was stopped cannot come back to life
export async function load(status) {
  if (status) { watchers.add(status); status(wasmNote || 'Getting the converter…'); }
  try { await (loadP ||= start(gen)); }
  finally { watchers.delete(status); }
}
async function start(mine) {
  try {
    const wasm = await Promise.race([getWasm(), new Promise((_, rej) => { stopLoad = rej; })]);
    const me = w = new Worker(URL.createObjectURL(new Blob([WORKER], { type: 'text/javascript' })));
    w.onmessage = ({ data: m }) => {
      if (me !== w) return;
      if (m.type === 'log') return onLog?.(m.msg);
      const p = waits.get(m.id); if (!p) return;
      waits.delete(m.id);
      m.type === 'error' ? p.rej(new Error(m.msg)) : p.res(m.data);
    };
    await call('load', { core: CORE, wasm });
  } catch (e) {
    if (mine === gen) { loadP = null; w?.terminate(); w = null; }
    throw e.cancelled ? e : new Error('The converter could not load. Check the internet and try again.');
  }
}
// Stops the running job at once and frees its memory. The next job starts a fresh converter.
export function resetMedia(why = 'Stopped') {
  const e = cancelled(why);
  gen++;
  w?.terminate(); w = null; loadP = null; onLog = null;
  stopLoad?.(e); stopLoad = null;
  for (const p of waits.values()) p.rej(e);
  waits.clear();
}

const secs = t => { const m = /(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(t || ''); return m ? +m[1] * 3600 + +m[2] * 60 + +m[3] : null; };
export function parseTime(v) {
  v = String(v || '').trim();
  if (!v) return null;
  const p = v.split(':').map(Number);
  if (p.some(x => !(x >= 0 && x < Infinity))) throw new Error(`“${v}” is not a time. Use 1:30 or 90.`);
  return p.reduce((a, b) => a * 60 + b, 0);
}
async function probe(path) {
  const lines = [];
  onLog = l => lines.push(l);
  await call('exec', { args: ['-hide_banner', '-i', path] });
  onLog = null;
  const log = lines.join('\n');
  const vm = /Stream #0:\d+[^:]*: Video: (\w+)[^\n]*?, (\d{2,5})x(\d{2,5})[^\n]*/.exec(log);
  const am = /Stream #0:\d+[^:]*: Audio: (\w+)/.exec(log);
  const fps = vm && /([\d.]+) fps/.exec(vm[0]);
  // a video held upright on a phone is stored sideways with a "turn me" note: ffmpeg turns it, so the size is swapped
  const after = vm ? log.slice(vm.index + vm[0].length) : '', turn = /rotation of (-?[\d.]+)/.exec(after.split(/Stream #0:\d+/)[0]);
  const side = turn && Math.abs(Math.round(+turn[1])) % 180 === 90;
  const isImage = /Input #0, (image2|png_pipe|jpeg_pipe|webp_pipe|bmp_pipe)/.test(log);
  return {
    duration: secs(/Duration: (\d+:\d+:[\d.]+)/.exec(log)?.[1]),
    video: vm && !/attached pic/.test(vm[0]) ? { codec: vm[1], width: +vm[side ? 3 : 2], height: +vm[side ? 2 : 3], fps: fps ? +fps[1] : null } : null,
    audio: am ? { codec: am[1] } : null, isImage,
  };
}

const AUDIO = ['mp3', 'm4a', 'wav', 'flac', 'ogg', 'opus', 'aac'];
const MIME = { mp4: 'video/mp4', mkv: 'video/x-matroska', webm: 'video/webm', mov: 'video/quicktime', avi: 'video/x-msvideo', gif: 'image/gif',
  mp3: 'audio/mpeg', m4a: 'audio/mp4', wav: 'audio/wav', flac: 'audio/flac', ogg: 'audio/ogg', opus: 'audio/ogg', aac: 'audio/aac', jpg: 'image/jpeg', png: 'image/png' };

// The converter does one job at a time: a song search in a file and a conversion must not use it together
let turnP = Promise.resolve(), owner = '', stopWait = null;
function takeTurn(who) {
  let next;
  const before = turnP;
  turnP = new Promise(r => { next = r; });
  return before.then(() => { owner = who; return () => { owner = ''; next(); }; });
}
// Convert's Stop button: ends the conversion, or its wait, and leaves a song search in a file alone
export function stopConversion() {
  stopWait?.(cancelled('Stopped'));
  if (owner !== 'song') resetMedia();
}

// o: {res, q, ab, fps, start, end, mute, fast}; status(msg, pct)
export async function convertMedia(file, target, o, status) {
  const turn = takeTurn('convert');
  if (owner) status('Waiting for the song search…', 0);
  let free;
  try { free = await Promise.race([turn, new Promise((_, rej) => { stopWait = rej; })]); }
  catch (e) { turn.then(f => f()); throw e; } // stopped while waiting: pass the turn on
  finally { stopWait = null; }
  try { return await convertNow(file, target, o, status); } finally { free(); }
}
async function convertNow(file, target, o, status) {
  await load(msg => status(msg, 0));
  const mine = w;
  status('Reading file…', 0);
  const inp = await call('mount', { file });
  const outPath = '/out.' + target;
  try {
    const info = await probe(inp), v = info.video, a = info.audio;
    if (!v && !a) throw new Error('Not a media file, or it is corrupt');
    if (AUDIO.includes(target) && !a) throw new Error('This file has no audio track to convert');
    if (['gif', 'jpg', 'png'].includes(target) && !v) throw new Error('This file has no picture or video');
    const start = parseTime(o.start), end = parseTime(o.end) || null, dur = info.duration;
    if (start && dur && start >= dur) throw new Error('Start time is after the end of the file');
    if (end != null && start != null && end <= start) throw new Error('End time must be after start time');
    const outDur = dur ? (end ? Math.min(end, dur) : dur) - (start || 0) : null;
    const trimming = !!(start || end);
    const res = o.res || 'original', fps = o.fps || 'original', q = o.q || 'balanced', ab = o.ab || '320', mute = !!o.mute;
    const args = ['-hide_banner', '-nostdin', '-y'];
    if (start) args.push('-ss', start.toFixed(3));
    args.push('-i', inp);
    if (end) args.push('-t', (end - (start || 0)).toFixed(3));
    const vf = [];
    if (fps !== 'original' && v) vf.push(`fps=${fps}`);
    if (res !== 'original' && v && Math.min(v.width, v.height) > +res) {
      const T = +res - (+res % 2);
      vf.push(v.width >= v.height ? `scale=-2:${T}:flags=bicubic` : `scale=${T}:-2:flags=bicubic`);
    }
    const canCopy = o.fast !== false && !trimming && !vf.length;
    const vc = v?.codec || '', ac = a?.codec || '';
    let copied = false;
    const videoArgs = kind => {
      if (canCopy && v && ((['mp4', 'mov'].includes(kind) && ['h264', 'hevc', 'av1', 'mpeg4'].includes(vc)) || kind === 'mkv' || (kind === 'webm' && ['vp8', 'vp9', 'av1'].includes(vc)))) {
        copied = true;
        return ['-c:v', 'copy', ...(vc === 'hevc' && ['mp4', 'mov'].includes(kind) ? ['-tag:v', 'hvc1'] : [])];
      }
      // these encoders need an even width and height (screen recordings and crops are often odd)
      const odd = (v.width % 2 || v.height % 2) && !vf.some(x => x.startsWith('scale='));
      const f = vf.length || odd ? ['-vf', [...vf, ...(odd ? ['crop=trunc(iw/2)*2:trunc(ih/2)*2'] : [])].join(',')] : [];
      if (kind === 'webm') { // VP8: the VP9 encoder crashes in the WebAssembly build
        const k = res !== 'original' ? Math.min(1, +res / Math.min(v.width, v.height)) : 1, rate = fps !== 'original' ? +fps : Math.min(60, v.fps || 30);
        const kbps = Math.round(Math.min(20000, Math.max(300, v.width * v.height * k * k * rate * { high: 0.16, balanced: 0.1, small: 0.055 }[q] / 1000)));
        return [...f, '-c:v', 'libvpx', '-crf', { high: '8', balanced: '12', small: '20' }[q], '-b:v', kbps + 'k', '-deadline', 'realtime', '-cpu-used', '8', '-pix_fmt', 'yuv420p'];
      }
      if (kind === 'avi') return [...f, '-c:v', 'mpeg4', '-q:v', { high: '2', balanced: '4', small: '7' }[q]];
      return [...f, '-c:v', 'libx264', '-preset', q === 'high' ? 'veryfast' : 'ultrafast', '-crf', { high: '20', balanced: '23', small: '28' }[q], '-pix_fmt', 'yuv420p'];
    };
    const audioArgs = kind => {
      if (canCopy && a && ((['mp4', 'mov', 'm4a'].includes(kind) && ['aac', 'alac'].includes(ac)) || (['mp4', 'mov'].includes(kind) && ['mp3', 'ac3', 'eac3'].includes(ac)) ||
        kind === 'mkv' || (kind === 'webm' && ['opus', 'vorbis'].includes(ac)) || (kind === 'mp3' && ac === 'mp3') || (kind === 'opus' && ac === 'opus') ||
        (kind === 'ogg' && ['vorbis', 'opus', 'flac'].includes(ac)) || (kind === 'flac' && ac === 'flac') || (kind === 'aac' && ac === 'aac'))) {
        copied = true;
        return ['-c:a', 'copy'];
      }
      // one-channel sound cannot take the highest rates: Opus stops at 256, and Vorbis is given a quality instead
      const b = ['-b:a', ab + 'k'], op = ['-b:a', Math.min(+ab, 256) + 'k'];
      return { mp4: ['-c:a', 'aac', ...b], mov: ['-c:a', 'aac', ...b], mkv: ['-c:a', 'aac', ...b], m4a: ['-c:a', 'aac', ...b], aac: ['-c:a', 'aac', ...b],
        webm: ['-c:a', 'libopus', ...op], opus: ['-c:a', 'libopus', ...op], avi: ['-c:a', 'libmp3lame', ...b], mp3: ['-c:a', 'libmp3lame', ...b],
        ogg: ['-c:a', 'libvorbis', '-q:a', { 320: '9', 256: '8', 192: '6', 128: '4', 96: '2' }[ab] || '0'], wav: ['-c:a', 'pcm_s16le'], flac: ['-c:a', 'flac'] }[kind];
    };
    if (['mp4', 'mkv', 'webm', 'mov', 'avi'].includes(target)) {
      if (v) args.push('-map', '0:v:0', ...videoArgs(target));
      if (a && !mute) args.push('-map', '0:a:0', ...audioArgs(target));
      else if (!v) throw new Error('Nothing to convert (muted file without video)');
      if (['mp4', 'mov'].includes(target)) args.push('-movflags', '+faststart');
      args.push('-map_metadata', '0', '-sn', '-dn');
    } else if (target === 'gif') {
      const gfps = fps !== 'original' ? fps : '12', T = res !== 'original' ? +res : 480;
      const scale = Math.min(v.width, v.height) > T ? (v.width >= v.height ? `scale=-2:${T - T % 2}` : `scale=${T - T % 2}:-2`) : 'scale=trunc(iw/2)*2:trunc(ih/2)*2';
      args.push('-filter_complex', `[0:v:0]fps=${gfps},${scale}:flags=lanczos,split[a][b];[a]palettegen=stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=5`, '-loop', '0', '-an');
    } else if (AUDIO.includes(target)) {
      args.push('-map', '0:a:0', '-vn', '-sn', '-dn', ...audioArgs(target), '-map_metadata', '0');
      if (target === 'aac') args.push('-f', 'adts');
    } else {
      args.push('-map', '0:v:0', '-frames:v', '1', '-an', ...(vf.length ? ['-vf', vf.join(',')] : []), ...(target === 'jpg' ? ['-q:v', '2', '-c:v', 'mjpeg', '-f', 'image2'] : []));
    }
    args.push(outPath);
    const t0 = performance.now();
    status(copied ? 'Copying (no quality loss)…' : 'Converting…', 1);
    onLog = l => {
      const t = secs(/time=(\d+:\d+:[\d.]+)/.exec(l)?.[1]);
      if (t == null || !outDur) return;
      const p = Math.min(0.99, t / outDur), el = (performance.now() - t0) / 1000;
      const left = p > 0.03 ? Math.round(el / p - el) : null;
      status(`Converting… ${Math.round(p * 100)}%${left != null ? ` · ${left >= 60 ? Math.round(left / 60) + ' min' : left + ' s'} left` : ''}`, p * 100);
    };
    const ret = await call('exec', { args });
    onLog = null;
    if (ret !== 0) throw new Error('This file could not be converted to ' + target.toUpperCase() + '. Try another format or turn off Fast mode.');
    const data = await call('read', { path: outPath });
    if (!data?.length) throw new Error('The converted file is empty. Try another format.');
    const base = file.name.replace(/\.[^.]+$/, '');
    const same = file.name.toLowerCase().endsWith('.' + target);
    const suffix = ['jpg', 'png'].includes(target) ? ' (frame)' : trimming ? ' (clip)' : res !== 'original' && v ? ` (${res}p)` : same ? ' (converted)' : '';
    return { blob: new Blob([data], { type: MIME[target] || 'application/octet-stream' }), name: `${base}${suffix}.${target}`, label: target.toUpperCase(), copied };
  } finally {
    onLog = null;
    if (w && w === mine) await call('unmount', { paths: [outPath, '/w_' + file.name] }).catch(() => {});
  }
}

// ---- sound for song search
// How long a media file is, from the browser's own reader (null when it cannot tell)
export function mediaLength(file) {
  return new Promise(res => {
    const v = document.createElement('video'), url = URL.createObjectURL(file);
    const end = d => { clearTimeout(t); URL.revokeObjectURL(url); v.removeAttribute('src'); res(d); };
    const t = setTimeout(() => end(null), 4000);
    v.preload = 'metadata'; v.muted = true;
    v.onloadedmetadata = () => end(isFinite(v.duration) ? v.duration : null);
    v.onerror = () => end(null);
    v.src = url;
  });
}
// Opens a file once and cuts clips from it: {duration, clip(start, seconds) -> WAV, close()}.
// Short files use the browser's decoder. Long or unusual ones use ffmpeg, which reads only the part it needs.
export async function openAudio(file, status) {
  const len = await mediaLength(file);
  if (len != null && len < 900 && file.size < 150e6) {
    try {
      const buf = await new OfflineAudioContext(1, 1, 44100).decodeAudioData(await file.arrayBuffer());
      const mono = mixDown(buf), lead = firstSound(mono, buf.sampleRate);
      return { duration: buf.duration, lead, clip: async (s, n = 20) => clipWav(mono.subarray(Math.floor(s * buf.sampleRate), Math.floor((s + n) * buf.sampleRate)), buf.sampleRate), close() {} };
    } catch {} // a format the browser cannot decode
  }
  status?.('Waiting for the converter…');
  const free = await takeTurn('song');
  let inp, mine;
  try { await load(status); mine = w; inp = await call('mount', { file }); } catch (e) { free(); throw e; }
  const close = async () => { if (w && w === mine) await call('unmount', { paths: ['/clip.wav', '/w_' + file.name] }).catch(() => {}); free(); };
  try {
    const info = await probe(inp);
    if (!info.audio) throw new Error('This file has no sound');
    return {
      duration: info.duration || 0, lead: 0, close,
      async clip(start, n = 20) {
        const r = await call('exec', { args: ['-hide_banner', '-y', '-ss', start.toFixed(2), '-t', String(n), '-i', inp, '-vn', '-ac', '1', '-ar', '44100', '-c:a', 'pcm_s16le', '/clip.wav'] });
        if (r !== 0) throw new Error('The sound in this file could not be read');
        const d = await call('read', { path: '/clip.wav' });
        const buf = await new OfflineAudioContext(1, 1, 44100).decodeAudioData(d.buffer);
        return clipWav(mixDown(buf), buf.sampleRate);
      },
    };
  } catch (e) { await close(); throw e; }
}
function mixDown(buf) {
  if (buf.numberOfChannels === 1) return buf.getChannelData(0);
  const out = new Float32Array(buf.length), k = 1 / buf.numberOfChannels;
  for (let c = 0; c < buf.numberOfChannels; c++) { const d = buf.getChannelData(c); for (let i = 0; i < out.length; i++) out[i] += d[i] * k; }
  return out;
}
function firstSound(x, sr) { // seconds of silence at the start
  const step = Math.floor(sr / 10);
  for (let i = 0; i + step < x.length; i += step) { let e = 0; for (let j = i; j < i + step; j += 8) e += x[j] * x[j]; if (Math.sqrt(e / (step / 8)) > 0.006) return i / sr; }
  return 0;
}
// Samples -> 16-bit mono WAV, cleaned for the matcher: rumble removed, a faint recording made loud and clear.
// Loudness follows the 99.5th percentile, so one click or clap does not keep the music quiet.
export async function clipWav(samples, sr, rate = 32000) {
  if (samples.length < sr) throw new Error('Too short. A few more seconds of sound are needed.');
  const oc = new OfflineAudioContext(1, Math.ceil(samples.length * rate / sr), rate), b = oc.createBuffer(1, samples.length, sr);
  b.copyToChannel(samples instanceof Float32Array ? samples : Float32Array.from(samples), 0);
  const src = oc.createBufferSource(), hp = oc.createBiquadFilter();
  src.buffer = b; hp.type = 'highpass'; hp.frequency.value = 45;
  src.connect(hp).connect(oc.destination); src.start();
  const x = (await oc.startRendering()).getChannelData(0), n = x.length;
  const lv = new Float32Array(Math.ceil(n / 16));
  for (let i = 0, j = 0; i < n; i += 16) lv[j++] = Math.abs(x[i]);
  lv.sort();
  const top = lv[Math.floor(lv.length * 0.995)] || 0, gain = top > 1e-4 ? Math.min(40, 0.8 / top) : 1;
  const out = new DataView(new ArrayBuffer(44 + n * 2)), txt = (o, t) => [...t].forEach((ch, i) => out.setUint8(o + i, ch.charCodeAt(0)));
  txt(0, 'RIFF'); out.setUint32(4, 36 + n * 2, true); txt(8, 'WAVEfmt '); out.setUint32(16, 16, true); out.setUint16(20, 1, true); out.setUint16(22, 1, true);
  out.setUint32(24, rate, true); out.setUint32(28, rate * 2, true); out.setUint16(32, 2, true); out.setUint16(34, 16, true); txt(36, 'data'); out.setUint32(40, n * 2, true);
  for (let i = 0; i < n; i++) out.setInt16(44 + i * 2, Math.max(-1, Math.min(1, x[i] * gain)) * 32767, true);
  return new Blob([out], { type: 'audio/wav' });
}
