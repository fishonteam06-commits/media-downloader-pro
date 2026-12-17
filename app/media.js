// Video and audio conversion in the browser with ffmpeg (WebAssembly build, loaded once from the CDN).
// The same rules as the app's engine: copy streams when nothing needs re-encoding (instant), else encode.
const CORE = 'https://cdn.jsdelivr.net/npm/@ffmpeg/core@0.12.10/dist/umd/';
const WORKER = `let core;
const done = (id, data, tr) => postMessage({ type: 'done', id, data }, tr || []);
self.onmessage = async ({ data: m }) => {
  try {
    if (m.type === 'load') {
      importScripts(m.core + 'ffmpeg-core.js');
      core = await self.createFFmpegCore({ mainScriptUrlOrBlob: m.core + 'ffmpeg-core.js#' + btoa(JSON.stringify({ wasmURL: m.core + 'ffmpeg-core.wasm' })) });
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
function load(status) {
  return loadP ||= (async () => {
    status?.('Getting the converter (one time, about 10 MB)…');
    w = new Worker(URL.createObjectURL(new Blob([WORKER], { type: 'text/javascript' })));
    w.onmessage = ({ data: m }) => {
      if (m.type === 'log') return onLog?.(m.msg);
      const p = waits.get(m.id); if (!p) return;
      waits.delete(m.id);
      m.type === 'error' ? p.rej(new Error(m.msg)) : p.res(m.data);
    };
    await call('load', { core: CORE });
  })().catch(e => { loadP = null; w?.terminate(); w = null; throw new Error('The converter could not load. Check the internet and try again.'); });
}

const secs = t => { const m = /(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(t || ''); return m ? +m[1] * 3600 + +m[2] * 60 + +m[3] : null; };
export function parseTime(v) {
  v = String(v || '').trim();
  if (!v) return null;
  const p = v.split(':').map(Number);
  if (p.some(isNaN)) throw new Error(`“${v}” is not a time. Use 1:30 or 90.`);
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
  const isImage = /Input #0, (image2|png_pipe|jpeg_pipe|webp_pipe|bmp_pipe)/.test(log);
  return {
    duration: secs(/Duration: (\d+:\d+:[\d.]+)/.exec(log)?.[1]),
    video: vm && !/attached pic/.test(vm[0]) ? { codec: vm[1], width: +vm[2], height: +vm[3], fps: fps ? +fps[1] : null } : null,
    audio: am ? { codec: am[1] } : null, isImage,
  };
}

const AUDIO = ['mp3', 'm4a', 'wav', 'flac', 'ogg', 'opus', 'aac'];
const MIME = { mp4: 'video/mp4', mkv: 'video/x-matroska', webm: 'video/webm', mov: 'video/quicktime', avi: 'video/x-msvideo', gif: 'image/gif',
  mp3: 'audio/mpeg', m4a: 'audio/mp4', wav: 'audio/wav', flac: 'audio/flac', ogg: 'audio/ogg', opus: 'audio/ogg', aac: 'audio/aac', jpg: 'image/jpeg', png: 'image/png' };

// o: {res, q, ab, fps, start, end, mute, fast}; status(msg, pct)
export async function convertMedia(file, target, o, status) {
  await load(msg => status(msg, 0));
  status('Reading file…', 0);
  const inp = await call('mount', { file });
  const outPath = '/out.' + target;
  try {
    const info = await probe(inp), v = info.video, a = info.audio;
    if (!v && !a) throw new Error('Not a media file, or it is corrupt');
    if (AUDIO.includes(target) && !a) throw new Error('This file has no audio track to convert');
    if (['gif', 'jpg', 'png'].includes(target) && !v) throw new Error('This file has no picture or video');
    const start = parseTime(o.start), end = parseTime(o.end), dur = info.duration;
    if (start && dur && start >= dur) throw new Error('Start time is after the end of the file');
    if (end != null && start != null && end <= start) throw new Error('End time must be after start time');
    const outDur = dur ? (end ? Math.min(end, dur) : dur) - (start || 0) : null;
    const trimming = !!(start || end);
    const res = o.res || 'original', fps = o.fps || 'original', q = o.q || 'balanced', ab = o.ab || '192', mute = !!o.mute;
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
      const f = vf.length ? ['-vf', vf.join(',')] : [];
      if (kind === 'webm') return [...f, '-c:v', 'libvpx-vp9', '-crf', { high: '30', balanced: '35', small: '40' }[q], '-b:v', '0', '-deadline', 'realtime', '-cpu-used', '8', '-row-mt', '1', '-pix_fmt', 'yuv420p'];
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
      const b = ['-b:a', ab + 'k'];
      return { mp4: ['-c:a', 'aac', ...b], mov: ['-c:a', 'aac', ...b], mkv: ['-c:a', 'aac', ...b], m4a: ['-c:a', 'aac', ...b], aac: ['-c:a', 'aac', ...b],
        webm: ['-c:a', 'libopus', ...b], opus: ['-c:a', 'libopus', ...b], avi: ['-c:a', 'libmp3lame', ...b], mp3: ['-c:a', 'libmp3lame', ...b],
        ogg: ['-c:a', 'libvorbis', ...b], wav: ['-c:a', 'pcm_s16le'], flac: ['-c:a', 'flac'] }[kind];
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
    await call('unmount', { paths: [outPath, '/w_' + file.name] }).catch(() => {});
  }
}

// A short WAV clip (mono) of a media file, for song search: from the browser's decoder, else ffmpeg.
export async function audioClip(file, start, len = 20) {
  try {
    if (file.size > 400e6) throw new Error('big');
    const ctx = new OfflineAudioContext(1, 1, 44100);
    const buf = await ctx.decodeAudioData(await file.arrayBuffer());
    return { wav: wavFrom(buf, start, len), duration: buf.duration };
  } catch {
    await load();
    const inp = await call('mount', { file });
    try {
      const info = await probe(inp);
      if (!info.audio) throw new Error('No sound found in this file');
      const ret = await call('exec', { args: ['-hide_banner', '-y', '-ss', String(start), '-t', String(len), '-i', inp, '-vn', '-ac', '1', '-ar', '44100', '-c:a', 'pcm_s16le', '/clip.wav'] });
      if (ret !== 0) throw new Error('No sound found in this file');
      return { wav: new Blob([await call('read', { path: '/clip.wav' })], { type: 'audio/wav' }), duration: info.duration };
    } finally { await call('unmount', { paths: ['/clip.wav'] }).catch(() => {}); }
  }
}
// AudioBuffer -> 16-bit mono WAV, loudness evened out (a faint phone recording becomes clear)
export function wavFrom(buf, start = 0, len = 20) {
  const sr = buf.sampleRate, from = Math.max(0, Math.floor(start * sr)), to = Math.min(buf.length, from + Math.floor(len * sr));
  const n = Math.max(0, to - from), mono = new Float32Array(n);
  for (let c = 0; c < buf.numberOfChannels; c++) { const d = buf.getChannelData(c); for (let i = 0; i < n; i++) mono[i] += d[from + i] / buf.numberOfChannels; }
  let peak = 0; for (let i = 0; i < n; i++) peak = Math.max(peak, Math.abs(mono[i]));
  const gain = peak > 0.001 ? Math.min(20, 0.95 / peak) : 1;
  const out = new DataView(new ArrayBuffer(44 + n * 2));
  const s = (o, t) => [...t].forEach((ch, i) => out.setUint8(o + i, ch.charCodeAt(0)));
  s(0, 'RIFF'); out.setUint32(4, 36 + n * 2, true); s(8, 'WAVE'); s(12, 'fmt '); out.setUint32(16, 16, true); out.setUint16(20, 1, true); out.setUint16(22, 1, true);
  out.setUint32(24, sr, true); out.setUint32(28, sr * 2, true); out.setUint16(32, 2, true); out.setUint16(34, 16, true); s(36, 'data'); out.setUint32(40, n * 2, true);
  for (let i = 0; i < n; i++) out.setInt16(44 + i * 2, Math.max(-1, Math.min(1, mono[i] * gain)) * 32767, true);
  return new Blob([out], { type: 'audio/wav' });
}
