// Media Downloader Pro, web version: the tools that can run fully inside a browser (photo background,
// file conversion, song search, live rates). Links to social sites are handed to the Android app.
import { bgEditor } from './bgedit.js';
import { initRates } from './rates.js';
import { canRun, subjectMask, warm } from './subject.js';
import { initConvert, kindOf } from './convert.js';
import { initSong } from './song.js';
import { initLinks } from './links.js';

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const icon = (id, cls = 'i sm') => `<svg class="${cls}"><use href="#i-${id}"/></svg>`;
const store = { get: (k, d) => { try { return JSON.parse(localStorage.getItem('mdp.' + k)) ?? d; } catch { return d; } }, set: (k, v) => { try { localStorage.setItem('mdp.' + k, JSON.stringify(v)); } catch {} } };
const fmtBytes = b => b < 1024 ? b + ' B' : b < 1048576 ? (b / 1024).toFixed(0) + ' KB' : b < 1073741824 ? (b / 1048576).toFixed(1) + ' MB' : (b / 1073741824).toFixed(2) + ' GB';
function toast(msg, bad = false, ms = 3800) {
  const t = document.createElement('div');
  t.className = 'toast' + (bad ? ' bad' : '');
  t.innerHTML = `${icon(bad ? 'alert' : 'check')}<span>${esc(msg)}</span>`;
  const box = $('#toasts');
  while (box.children.length > 1) box.firstChild.remove(); // at most two at once, so they never cover the page
  box.append(t);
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
  try { localStorage.setItem('mdp.theme', t); } catch {} // storage can be blocked: the page must still work
  $('meta[name=theme-color]').setAttribute('content', t === 'dark' ? '#070A12' : '#F5F6FB');
  $('#theme-btn use').setAttribute('href', t === 'dark' ? '#i-sun' : '#i-moon');
}
$('#theme-btn').onclick = () => setTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark');
setTheme(document.documentElement.dataset.theme);
let song = null, links = null;
const VIEWS = ['photo', 'convert', 'song', 'rates', 'download'];
let view = '';
function show(v) {
  if (!VIEWS.includes(v)) v = 'photo';
  if (view === 'song' && v !== 'song') song?.leave(); // never leave the microphone on behind another tab
  view = v;
  $$('.view').forEach(s => s.classList.toggle('hidden', s.id !== 'view-' + v));
  $$('.nav button').forEach(b => b.dataset.view === v ? b.setAttribute('aria-current', 'page') : b.removeAttribute('aria-current'));
  if (location.hash !== '#' + v) history.replaceState(null, '', '#' + v);
  scrollTo(0, 0);
  if (v === 'download') links?.enter();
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
$('#bg-input').onchange = e => { const f = e.target.files[0]; e.target.value = ''; if (f) editPhoto(f); };
async function editPhoto(f) {
  if (!f.size) return toast('That file is empty (0 bytes).', true);
  try { (await createImageBitmap(f)).close(); }
  catch { return toast(/hei[cf]/i.test(f.type + f.name) ? 'Browsers cannot open HEIC photos. Save it as JPG on the phone first.' : 'This picture is damaged or not a supported type.', true, 6000); }
  try {
    bge ||= bgEditor({ toast, savedMsg: 'Saved to your downloads', native: findSubject, save: async o => download(o.blob, o.name) });
    await bge.open(f, f);
  } catch (err) { console.error(err); toast(err.message || String(err), true); }
}
addEventListener('keydown', e => { if (e.key === 'Escape') bge?.close(); });

// ---------------------------------------------------------------- the other tools
const ui = { $, $$, toast, esc, icon, store, fmtBytes, download, pc: () => links?.pc };
const conv = initConvert(ui);
song = initSong(ui);
links = initLinks(ui);

// ---------------------------------------------------------------- files dropped or pasted anywhere on the page
function take(files) {
  if (!files.length || !$('.bge')?.classList.contains('hidden') && $('.bge')) return; // the photo editor is open
  const k = files.length === 1 ? kindOf(files[0]) : '';
  if (view === 'photo' && k === 'image') { warm(); return editPhoto(files[0]); }
  if (view === 'song' && (k === 'audio' || k === 'video')) return song.fromFile(files[0]);
  show('convert');
  conv.add(files);
}
const hasFiles = e => [...(e.dataTransfer?.types || [])].includes('Files');
const dropText = { photo: 'Drop a photo to edit it', song: 'Drop a video or audio file to find its song' };
let depth = 0;
const over = on => { if (!on) depth = 0; $('#drop-all').classList.toggle('hidden', !on); $('#drop-all b').textContent = dropText[view] || 'Drop files to convert them'; };
addEventListener('dragenter', e => { if (hasFiles(e)) { e.preventDefault(); if (++depth === 1) over(true); } });
addEventListener('dragover', e => { if (hasFiles(e)) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; } });
addEventListener('dragleave', e => { if (hasFiles(e) && --depth <= 0) over(false); });
addEventListener('drop', e => { if (hasFiles(e)) { e.preventDefault(); over(false); take([...e.dataTransfer.files]); } });
addEventListener('paste', e => { const f = [...(e.clipboardData?.files || [])]; if (f.length) { e.preventDefault(); take(f); } });

addEventListener('hashchange', () => show(location.hash.slice(1)));
// back on this page, maybe after opening the app: look for it again
addEventListener('focus', () => { if (view === 'download' && !links?.pc.ready) links?.enter(); });
show(location.hash.slice(1));
