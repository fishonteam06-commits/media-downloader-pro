// Media Downloader Pro, web version: the tools that can run fully inside a browser (photo background,
// document and image conversion, live rates). Downloading from social sites needs the Android app.
import { bgEditor } from './bgedit.js';
import { DOC_TARGETS, docKind, convertDocs } from './docs.js';
import { initRates } from './rates.js';
import { canRun, subjectMask, warm } from './subject.js';
import { convertMedia, audioClip, wavFrom } from './media.js';

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const icon = (id, cls = 'i sm') => `<svg class="${cls}"><use href="#i-${id}"/></svg>`;
const store = { get: (k, d) => { try { return JSON.parse(localStorage.getItem('mdp.' + k)) ?? d; } catch { return d; } }, set: (k, v) => { try { localStorage.setItem('mdp.' + k, JSON.stringify(v)); } catch {} } };
const fmtBytes = b => b < 1024 ? b + ' B' : b < 1048576 ? (b / 1024).toFixed(0) + ' KB' : (b / 1048576).toFixed(1) + ' MB';
const extOf = n => (String(n).split('.').pop() || '').toLowerCase();
function toast(msg, bad = false, ms = 3800) {
  const t = document.createElement('div');
  t.className = 'toast' + (bad ? ' bad' : '');
  t.innerHTML = `${icon(bad ? 'alert' : 'check')}<span>${esc(msg)}</span>`;
  $('#toasts').append(t);
  setTimeout(() => t.remove(), ms);
}
function download(blob, name) {
  const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: name });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
}

// ---------------------------------------------------------------- theme and views
function setTheme(t) {
  document.documentElement.dataset.theme = t;
  localStorage.setItem('mdp.theme', t);
  $('meta[name=theme-color]').setAttribute('content', t === 'dark' ? '#070A12' : '#F5F6FB');
  $('#theme-btn use').setAttribute('href', t === 'dark' ? '#i-sun' : '#i-moon');
}
$('#theme-btn').onclick = () => setTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark');
setTheme(document.documentElement.dataset.theme);
const VIEWS = ['photo', 'convert', 'song', 'rates', 'download'];
function show(v) {
  if (!VIEWS.includes(v)) v = 'photo';
  $$('.view').forEach(s => s.classList.toggle('hidden', s.id !== 'view-' + v));
  $$('.nav button').forEach(b => b.dataset.view === v ? b.setAttribute('aria-current', 'page') : b.removeAttribute('aria-current'));
  if (location.hash !== '#' + v) history.replaceState(null, '', '#' + v);
  scrollTo(0, 0);
}
$$('.nav button').forEach(b => b.onclick = () => show(b.dataset.view));

// ---------------------------------------------------------------- live rates (straight from the public APIs)
async function loadRates() {
  const cache = store.get('ratesCache', null)?.data;
  const get = u => fetch(u, { cache: 'no-store' }).then(r => r.ok ? r.json() : Promise.reject(new Error('HTTP ' + r.status)));
  const [fx, g, s] = await Promise.allSettled([get('https://open.er-api.com/v6/latest/USD'), get('https://api.gold-api.com/price/XAU'), get('https://api.gold-api.com/price/XAG')]);
  const ok = r => r.status === 'fulfilled' ? r.value : null;
  const d = {
    fx: ok(fx)?.rates || cache?.fx || {}, fx_time: ok(fx)?.time_last_update_unix ?? cache?.fx_time,
    gold: +ok(g)?.price || cache?.gold, silver: +ok(s)?.price || cache?.silver, metal_time: ok(g)?.updatedAt ?? cache?.metal_time,
  };
  if (!Object.keys(d.fx).length && !d.gold) throw new Error('Could not load rates. Check the internet connection and try again.');
  store.set('ratesCache', { at: Date.now(), data: d });
  return d;
}
initRates({ $, store, toast, esc, view: $('#view-rates'), load: loadRates });

// ---------------------------------------------------------------- photo background
// People finder: Google's MediaPipe selfie model, loaded from the CDN the first time it is needed.
const MP = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14';
const MODEL = 'https://storage.googleapis.com/mediapipe-models/image_segmenter/selfie_segmenter/float16/latest/selfie_segmenter.tflite';
let segP = null, bge = null;
function segmenter() {
  return segP ||= (async () => {
    const { FilesetResolver, ImageSegmenter } = await import(`${MP}/vision_bundle.mjs`);
    const files = await FilesetResolver.forVisionTasks(`${MP}/wasm`);
    const make = delegate => ImageSegmenter.createFromOptions(files, {
      baseOptions: { modelAssetPath: MODEL, delegate }, runningMode: 'IMAGE', outputCategoryMask: false, outputConfidenceMasks: true });
    return await make('GPU').catch(() => make('CPU'));
  })().catch(e => { segP = null; throw e; });
}
async function peopleMask(file) {
  if (!segP) bge?.status('Getting the people finder (one time)…');
  let seg;
  try { seg = await segmenter(); } catch { throw new Error('The people finder could not load (check the internet), so the plain-colour remover was used.'); }
  bge?.status('Finding people…');
  const bmp = await createImageBitmap(file);
  const k = Math.min(1, 1536 / Math.max(bmp.width, bmp.height));
  const w = Math.max(1, Math.round(bmp.width * k)), h = Math.max(1, Math.round(bmp.height * k));
  const c = Object.assign(document.createElement('canvas'), { width: w, height: h });
  c.getContext('2d').drawImage(bmp, 0, 0, w, h);
  const res = seg.segment(c);
  const m = res.confidenceMasks[res.confidenceMasks.length - 1];
  const f = m.getAsFloat32Array(), mw = m.width, mh = m.height;
  const out = Object.assign(document.createElement('canvas'), { width: mw, height: mh });
  const octx = out.getContext('2d'), img = octx.createImageData(mw, mh);
  let subject = 0;
  for (let i = 0; i < mw * mh; i++) { const a = Math.round(f[i] * 255); img.data[i * 4 + 3] = a; if (a > 127) subject++; }
  res.close?.();
  if (subject < mw * mh / 60) throw new Error('No person found in this photo, so the plain-colour remover was used. Fix edges by hand if needed.');
  octx.putImageData(img, 0, 0);
  return JSON.stringify({ mask: out.toDataURL('image/png'), w: mw, h: mh, kind: 'people' });
}
async function findSubject(file) {
  if (await canRun()) {
    try { return await subjectMask(file, msg => bge?.status(msg)); }
    catch (e) { if (/No clear subject/.test(e.message)) throw e; console.warn('accurate model failed', e); }
  }
  return peopleMask(file);
}
$('#bg-open').onclick = () => { $('#bg-input').click(); warm(); };
$('#bg-input').onchange = async e => {
  const f = e.target.files[0];
  e.target.value = '';
  if (!f) return;
  try {
    bge ||= bgEditor({ toast, savedMsg: 'Saved to your downloads', native: findSubject, save: async o => download(o.blob, o.name) });
    await bge.open(f, f);
  } catch (err) { console.error(err); toast(err.message || String(err), true); }
};
addEventListener('keydown', e => { if (e.key === 'Escape') bge?.close(); });

// ---------------------------------------------------------------- convert (documents and images)
const IMG = ['jpg', 'jpeg', 'png', 'webp', 'bmp', 'gif', 'avif'];
const VID = 'mp4 mkv webm mov avi flv wmv m4v 3gp ts mts m2ts mpg mpeg ogv'.split(' '), AUD = 'mp3 m4a wav flac ogg oga opus aac wma aiff aif amr ac3'.split(' ');
const MT = { video: ['mp4', 'webm', 'mov', 'mkv', 'avi', 'gif', 'mp3', 'm4a', 'wav', 'flac', 'ogg', 'opus', 'aac', 'jpg', 'png'], audio: ['mp3', 'm4a', 'wav', 'flac', 'ogg', 'opus', 'aac'] };
const kindOf = n => IMG.includes(extOf(n)) ? 'image' : VID.includes(extOf(n)) ? 'video' : AUD.includes(extOf(n)) ? 'audio' : docKind(n) || 'unknown';
const isMedia = k => k === 'video' || k === 'audio';
const targetsFor = kind => kind === 'image'
  ? [{ id: 'pdf', label: 'PDF', group: 'Document' }, ...['jpg', 'png', 'webp'].map(t => ({ id: t, label: t.toUpperCase(), group: 'Image' }))]
  : isMedia(kind) ? MT[kind].map(t => ({ id: t, label: t.toUpperCase(), group: ['mp3', 'm4a', 'wav', 'flac', 'ogg', 'opus', 'aac'].includes(t) ? 'Audio' : ['jpg', 'png'].includes(t) ? 'Picture' : 'Video' }))
  : (DOC_TARGETS[kind] || []);
const st = { files: [], target: null };
const sel = (id, label, opts, val) => `<div class="field"><label for="${id}">${label}</label><select class="input" id="${id}">${opts.map(([v, l]) => `<option value="${v}" ${String(v) === String(val) ? 'selected' : ''}>${l}</option>`).join('')}</select></div>`;

function addFiles(list) {
  for (const file of list) st.files.push({ key: Math.random().toString(36).slice(2), file, name: file.name, size: file.size, kind: kindOf(file.name) });
  render();
}
function render() {
  const n = st.files.length;
  $('#conv-card').classList.toggle('hidden', !n);
  $('#conv-count').textContent = `${n} file${n === 1 ? '' : 's'}`;
  $('#conv-files').innerHTML = st.files.map(it => `<div class="file"><span class="tag ${['image', 'video', 'audio'].includes(it.kind) ? it.kind : 'doc'}">${esc(extOf(it.name) || '?')}</span>
    <span class="n" title="${esc(it.name)}">${esc(it.name)}</span><span class="faint small">${fmtBytes(it.size)}</span>
    <button class="icon-btn sm" data-rm="${it.key}" aria-label="Remove ${esc(it.name)}">${icon('x')}</button></div>`).join('');
  const kinds = [...new Set(st.files.map(f => f.kind))];
  const tbox = $('#targets');
  let targets = kinds.length === 1 ? targetsFor(kinds[0]) : [];
  if (!n) tbox.innerHTML = '';
  else if (!targets.length) tbox.innerHTML = `<div class="banner warn">${icon('alert', 'i')}<span class="grow">${kinds.includes('unknown') ? 'Some files are not a supported type.' : 'These files are of different kinds. Convert one kind at a time.'}</span></div>`;
  else {
    if (!targets.some(t => t.id === st.target)) st.target = targets[0].id;
    const groups = {};
    for (const t of targets) (groups[t.group || 'Convert to'] ||= []).push(t);
    tbox.innerHTML = Object.entries(groups).map(([g, ts]) => `<div class="tgroup"><span class="label">${esc(g)}</span><div class="chips">${ts.map(t => `<button class="chip" data-t="${t.id}" aria-pressed="${t.id === st.target}">${esc(t.label)}</button>`).join('')}</div></div>`).join('');
  }
  const ready = n && targets.length;
  $('#conv-btn').disabled = !ready;
  renderOpts(ready ? kinds[0] : null);
}
function renderOpts(kind) {
  const box = $('#conv-opts'), t = st.target, o = [];
  if (isMedia(kind)) {
    const isVid = ['mp4', 'mkv', 'webm', 'mov', 'avi', 'gif', 'jpg', 'png'].includes(t), isAud = !['gif', 'jpg', 'png'].includes(t), pic = ['jpg', 'png'].includes(t);
    box.innerHTML = `<div style="display:grid;gap:12px"><div class="grid2">
      ${isVid ? sel('co-res', 'Resolution', [['original', 'Original'], ['1080', '1080p'], ['720', '720p'], ['480', '480p'], ['360', '360p'], ['240', '240p']], t === 'gif' ? '480' : 'original') : ''}
      ${isVid && !pic ? sel('co-q', 'Quality', [['high', 'High'], ['balanced', 'Balanced'], ['small', 'Smallest file']], 'balanced') : ''}
      ${isAud ? sel('co-ab', 'Audio bitrate', [['320', '320 kbps'], ['256', '256 kbps'], ['192', '192 kbps'], ['128', '128 kbps'], ['96', '96 kbps']], '192') : ''}
      ${isVid && !pic ? sel('co-fps', 'Frame rate', [['original', 'Original'], ['60', '60'], ['30', '30'], ['24', '24'], ['15', '15'], ['12', '12']], t === 'gif' ? '12' : 'original') : ''}
      <div class="field"><label for="co-start">${pic ? 'Frame at' : 'Trim start'}</label><input class="input" id="co-start" placeholder="0:00" inputmode="numeric"></div>
      ${pic ? '' : `<div class="field"><label for="co-end">Trim end</label><input class="input" id="co-end" placeholder="end" inputmode="numeric"></div>`}</div>
      ${kind === 'video' && isVid && !['gif', 'jpg', 'png'].includes(t) ? `<label class="switch"><span>Remove audio</span><input type="checkbox" id="co-mute"><span class="t"></span></label>` : ''}
      <label class="switch"><span>Fast mode (no quality loss when possible)</span><input type="checkbox" id="co-fast" checked><span class="t"></span></label></div>`;
    return;
  }
  if (kind) {
    if (t === 'pdf' && kind === 'image') o.push(sel('do-page', 'Page size', [['fit', 'Fit to image'], ['a4', 'A4'], ['letter', 'Letter']], 'a4'), sel('do-margin', 'Margin', [['0', 'None'], ['24', 'Small'], ['48', 'Large']], '24'), `<label class="switch" style="grid-column:1/-1"><span>Combine all images into one PDF</span><input type="checkbox" id="do-combine" checked><span class="t"></span></label>`);
    if (['jpg', 'png', 'webp'].includes(t) && kind === 'image') o.push(sel('do-max', 'Max size', [['0', 'Original'], ['3840', '3840 px'], ['2048', '2048 px'], ['1280', '1280 px'], ['800', '800 px']], '0'), sel('do-q', 'Quality', [['0.95', 'High'], ['0.85', 'Balanced'], ['0.7', 'Small']], '0.9'));
    if (['jpg', 'png'].includes(t) && kind === 'pdf') o.push(sel('do-scale', 'Resolution', [['1', '72 dpi (screen)'], ['2', '144 dpi (sharp)'], ['3', '216 dpi (print)']], '2'));
    if (t === 'compress') o.push(sel('do-scale', 'Resolution', [['1', 'Smallest (72 dpi)'], ['1.5', 'Balanced (108 dpi)'], ['2', 'Sharp (144 dpi)']], '1.5'), sel('do-q', 'Image quality', [['0.5', 'Low'], ['0.7', 'Medium'], ['0.85', 'High']], '0.7'));
    if (t === 'extract') o.push(`<div class="field" style="grid-column:1/-1"><label for="do-pages">Pages</label><input class="input" id="do-pages" placeholder="e.g. 1-3, 5, 8-10"><span class="help">Each range becomes its own PDF if you separate with “;”</span></div>`);
    if (t === 'pdf' && ['word', 'sheet', 'text', 'rich'].includes(kind)) o.push(`<p class="help" style="grid-column:1/-1;margin:0">A print window opens: choose <b>Save as PDF</b>. One file at a time.</p>`);
  }
  box.innerHTML = o.length ? `<div class="grid2">${o.join('')}</div>` : '';
}
function showOuts(outs) {
  $('#conv-done').classList.remove('hidden');
  const urls = outs.map(o => URL.createObjectURL(o.blob));
  $('#conv-outs').innerHTML = outs.map((o, i) => `<div class="file"><span class="tag doc">${esc(o.label || extOf(o.name))}</span><span class="n" title="${esc(o.name)}">${esc(o.name)}</span>
    <span class="faint small">${fmtBytes(o.blob.size)}</span><a class="btn sm primary" href="${urls[i]}" download="${esc(o.name)}">${icon('download')}Save</a></div>`).join('');
  if (outs.length === 1) download(outs[0].blob, outs[0].name);
  toast(outs.length === 1 ? 'Done — saved to your downloads' : `Done: ${outs.length} files — tap Save on each`);
  $('#conv-done').scrollIntoView({ behavior: 'smooth', block: 'start' });
}
$('#targets').onclick = e => { const b = e.target.closest('[data-t]'); if (b) { st.target = b.dataset.t; render(); } };
$('#conv-files').onclick = e => { const b = e.target.closest('[data-rm]'); if (b) { st.files = st.files.filter(f => f.key !== b.dataset.rm); render(); } };
$('#conv-clear').onclick = () => { st.files = []; render(); };
$('#drop').onclick = () => $('#conv-input').click();
$('#drop').onkeydown = e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); $('#conv-input').click(); } };
$('#conv-input').onchange = e => { addFiles([...e.target.files]); e.target.value = ''; };
['dragenter', 'dragover'].forEach(t => $('#drop').addEventListener(t, e => { e.preventDefault(); $('#drop').classList.add('over'); }));
['dragleave', 'drop'].forEach(t => $('#drop').addEventListener(t, e => { e.preventDefault(); $('#drop').classList.remove('over'); }));
$('#drop').addEventListener('drop', e => addFiles([...e.dataTransfer.files]));
$('#conv-btn').onclick = async () => {
  const btn = $('#conv-btn'), kind = st.files[0]?.kind, target = st.target;
  const print = target === 'pdf' && ['word', 'sheet', 'text', 'rich'].includes(kind);
  let win = null;
  if (print) {
    if (st.files.length > 1) return toast('On the web, make PDFs from documents one file at a time.', true);
    win = window.open('', '_blank');
    if (!win) return toast('Allow pop-ups for this site to make the PDF.', true);
  }
  const label = btn.innerHTML, bar = $('#conv-bar');
  btn.disabled = true;
  if (isMedia(kind)) {
    const v = id => $('#' + id)?.value, o = { res: v('co-res'), q: v('co-q'), ab: v('co-ab'), fps: v('co-fps'), start: v('co-start'), end: v('co-end'), mute: $('#co-mute')?.checked, fast: $('#co-fast')?.checked };
    const outs = [];
    bar.classList.remove('hidden');
    try {
      for (const [i, f] of st.files.entries()) {
        const pre = st.files.length > 1 ? `${i + 1}/${st.files.length} · ` : '';
        outs.push(await convertMedia(f.file, target, o, (msg, pct) => { btn.innerHTML = `<span class="spin"></span>${esc(pre + msg)}`; bar.firstElementChild.style.width = Math.max(2, pct) + '%'; }));
      }
    } catch (e) { console.error(e); toast(e.message || String(e), true, 6000); }
    finally { bar.classList.add('hidden'); btn.innerHTML = label; btn.disabled = false; }
    if (outs.length) showOuts(outs);
    return;
  }
  try {
    const opts = Object.fromEntries($$('#conv-opts select, #conv-opts input').map(e => [e.id.replace('do-', ''), e.type === 'checkbox' ? e.checked : e.value]));
    const htmlToPdf = async html => {
      win.document.open();
      win.document.write(html.replace(/<\/body>/i, '<script>addEventListener("load",()=>setTimeout(()=>print(),400))<\/script></body>'));
      win.document.close();
      return null;
    };
    const outs = (await convertDocs(st.files.map(f => f.file), target, kind, opts, msg => { btn.innerHTML = `<span class="spin"></span>${esc(msg)}`; }, htmlToPdf)).filter(o => o.blob);
    if (print) toast('In the print window choose “Save as PDF”.');
    if (outs.length) showOuts(outs);
  } catch (e) { console.error(e); win?.close(); toast(e.message || String(e), true, 6000); }
  finally { btn.innerHTML = label; btn.disabled = false; render(); }
};

// ---------------------------------------------------------------- song search (AudD)
const AUDD_ERR = { 900: 'This AudD key is not valid.', 901: 'The free song searches for today are used up. Add a free AudD key below, or try tomorrow.', 902: 'This AudD key has no searches left.' };
$('#audd-token').value = store.get('auddToken', '');
$('#audd-token').onchange = e => { store.set('auddToken', e.target.value.trim()); toast('Saved'); };
async function audd(wav) {
  const fd = new FormData();
  fd.append('file', wav, 'clip.wav');
  fd.append('return', 'apple_music,spotify');
  const tok = store.get('auddToken', '');
  if (tok) fd.append('api_token', tok);
  let res;
  try { res = await (await fetch('https://api.audd.io/', { method: 'POST', body: fd })).json(); }
  catch { throw new Error('Could not reach the song search service. Check the internet and try again.'); }
  if (res.status !== 'success') { const c = res.error?.error_code; throw new Error(AUDD_ERR[c] || res.error?.error_message || 'Song search failed'); }
  const r = res.result;
  if (!r) return null;
  const sp = r.spotify || {}, am = r.apple_music || {}, imgs = sp.album?.images || [];
  return { title: r.title || '', artist: r.artist || '', album: r.album || '', date: r.release_date || '', link: r.song_link || '',
    art: (imgs[0]?.url || am.artwork?.url || '').replace('{w}', '600').replace('{h}', '600') };
}
const songState = (b, sub) => { $('#song-state').textContent = b; $('#song-sub').textContent = sub; };
const songBtns = on => ['#song-rec', '#song-file'].forEach(s => $(s).disabled = !on);
function showSong(s) {
  if (!s) { $('#song-result').innerHTML = `<div class="banner warn">${icon('alert', 'i')}<span class="grow">No match. Play the song louder or closer, or try a part with singing.</span></div>`; return; }
  const q = encodeURIComponent(`${s.artist} ${s.title}`), apk = $('#get-app').href;
  $('#song-result').innerHTML = `<div class="song-res">${s.art ? `<img src="${esc(s.art)}" alt="" referrerpolicy="no-referrer">` : ''}<div class="grow" style="min-width:0">
    <b>${esc(s.title)}</b><div class="muted small">${esc(s.artist)}${s.album ? ' · ' + esc(s.album) : ''}${s.date ? ' · ' + esc(s.date.slice(0, 4)) : ''}</div>
    <div class="song-act"><a class="btn sm primary" href="https://www.youtube.com/results?search_query=${q}" target="_blank" rel="noopener">${icon('play')}Play on YouTube</a>
    ${s.link ? `<a class="btn sm" href="${esc(s.link)}" target="_blank" rel="noopener">${icon('music')}Listen online</a>` : ''}
    <a class="btn sm ghost" href="${esc(apk)}">${icon('download')}Get the MP3 in the app</a></div></div></div>`;
}
let recStop = null;
$('#song-rec').onclick = async () => {
  if (recStop) return recStop();
  $('#song-result').innerHTML = '';
  let stream;
  try { stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } }); }
  catch { return toast('Allow the microphone for this site to listen.', true, 6000); }
  const chunks = [], rec = new MediaRecorder(stream);
  const ac = new AudioContext(), an = ac.createAnalyser(), lv = new Uint8Array(an.fftSize);
  ac.createMediaStreamSource(stream).connect(an);
  const meter = setInterval(() => { an.getByteTimeDomainData(lv); let p = 0; for (const x of lv) p = Math.max(p, Math.abs(x - 128)); $('#song-rec').style.setProperty('--lvl', Math.min(1, p / 64)); }, 150);
  rec.ondataavailable = e => e.data.size && chunks.push(e.data);
  const stopped = new Promise(r => rec.onstop = r);
  rec.start();
  $('#song-rec').classList.add('on');
  $('#song-file').disabled = true;
  let left = 12;
  songState('Listening… 12', 'Keep the song playing. Tap to stop early.');
  const tick = setInterval(() => { left--; if (left > 0) songState('Listening… ' + left, 'Keep the song playing. Tap to stop early.'); else recStop(); }, 1000);
  recStop = () => { clearInterval(tick); recStop = null; if (rec.state !== 'inactive') rec.stop(); };
  await stopped;
  clearInterval(meter); stream.getTracks().forEach(t => t.stop()); ac.close();
  $('#song-rec').classList.remove('on'); $('#song-rec').style.removeProperty('--lvl');
  songBtns(false);
  songState('Searching…', 'Matching against millions of songs');
  try {
    const buf = await new AudioContext().decodeAudioData(await new Blob(chunks, { type: rec.mimeType }).arrayBuffer());
    if (buf.duration < 3) throw new Error('Too short. Let it listen a few seconds longer.');
    showSong(await audd(wavFrom(buf, 0, 20)));
  } catch (e) { toast(e.message || String(e), true, 7000); }
  finally { songBtns(true); songState('Tap to listen', 'Play the song near your device. It takes about 12 seconds.'); }
};
$('#song-file').onclick = () => $('#song-input').click();
$('#song-input').onchange = async e => {
  const f = e.target.files[0];
  e.target.value = '';
  if (!f) return;
  $('#song-result').innerHTML = '';
  songBtns(false);
  try {
    songState('Reading the file…', f.name);
    const first = await audioClip(f, 0);
    songState('Searching…', 'Matching against millions of songs');
    let song = await audd(first.wav);
    if (!song && first.duration > 45) { songState('Searching the middle…', 'Intros are often talk'); song = await audd((await audioClip(f, first.duration / 2 - 10)).wav); }
    showSong(song);
  } catch (err) { console.error(err); toast(err.message || String(err), true, 7000); }
  finally { songBtns(true); songState('Tap to listen', 'Play the song near your device. It takes about 12 seconds.'); }
};

addEventListener('hashchange', () => show(location.hash.slice(1)));
show(location.hash.slice(1));
