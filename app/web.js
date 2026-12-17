// Media Downloader Pro, web version: the tools that can run fully inside a browser (photo background,
// document and image conversion, live rates). Downloading from social sites needs the Android app.
import { bgEditor } from './bgedit.js';
import { DOC_TARGETS, docKind, convertDocs } from './docs.js';
import { initRates } from './rates.js';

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
const VIEWS = ['photo', 'convert', 'rates', 'download'];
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
$('#bg-open').onclick = () => $('#bg-input').click();
$('#bg-input').onchange = async e => {
  const f = e.target.files[0];
  e.target.value = '';
  if (!f) return;
  try {
    bge ||= bgEditor({ toast, savedMsg: 'Saved to your downloads', native: peopleMask, save: async o => download(o.blob, o.name) });
    await bge.open(f, f);
  } catch (err) { console.error(err); toast(err.message || String(err), true); }
};
addEventListener('keydown', e => { if (e.key === 'Escape') bge?.close(); });

// ---------------------------------------------------------------- convert (documents and images)
const IMG = ['jpg', 'jpeg', 'png', 'webp', 'bmp', 'gif', 'avif'];
const MEDIA = 'mp4 mkv webm mov avi flv wmv m4v 3gp ts mpg mpeg mp3 m4a wav flac ogg oga opus aac wma amr'.split(' ');
const kindOf = n => IMG.includes(extOf(n)) ? 'image' : MEDIA.includes(extOf(n)) ? 'media' : docKind(n) || 'unknown';
const targetsFor = kind => kind === 'image'
  ? [{ id: 'pdf', label: 'PDF', group: 'Document' }, ...['jpg', 'png', 'webp'].map(t => ({ id: t, label: t.toUpperCase(), group: 'Image' }))]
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
  $('#conv-files').innerHTML = st.files.map(it => `<div class="file"><span class="tag ${it.kind === 'image' ? 'image' : it.kind === 'media' ? 'video' : 'doc'}">${esc(extOf(it.name) || '?')}</span>
    <span class="n" title="${esc(it.name)}">${esc(it.name)}</span><span class="faint small">${fmtBytes(it.size)}</span>
    <button class="icon-btn sm" data-rm="${it.key}" aria-label="Remove ${esc(it.name)}">${icon('x')}</button></div>`).join('');
  const kinds = [...new Set(st.files.map(f => f.kind))];
  const tbox = $('#targets');
  let targets = kinds.length === 1 ? targetsFor(kinds[0]) : [];
  if (!n) tbox.innerHTML = '';
  else if (kinds.includes('media')) tbox.innerHTML = `<div class="banner warn">${icon('alert', 'i')}<span class="grow">Video and audio files convert in the Android app. <a href="#download">Get the app</a></span></div>`;
  else if (!targets.length) tbox.innerHTML = `<div class="banner warn">${icon('alert', 'i')}<span class="grow">${kinds.includes('unknown') ? 'Some files are not a supported type.' : 'These files are of different kinds. Convert one kind at a time.'}</span></div>`;
  else {
    if (!targets.some(t => t.id === st.target)) st.target = targets[0].id;
    const groups = {};
    for (const t of targets) (groups[t.group || 'Convert to'] ||= []).push(t);
    tbox.innerHTML = Object.entries(groups).map(([g, ts]) => `<div class="tgroup"><span class="label">${esc(g)}</span><div class="chips">${ts.map(t => `<button class="chip" data-t="${t.id}" aria-pressed="${t.id === st.target}">${esc(t.label)}</button>`).join('')}</div></div>`).join('');
  }
  const ready = n && targets.length && !kinds.includes('media');
  $('#conv-btn').disabled = !ready;
  renderOpts(ready ? kinds[0] : null);
}
function renderOpts(kind) {
  const box = $('#conv-opts'), t = st.target, o = [];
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
  const label = btn.innerHTML;
  btn.disabled = true;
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
    if (outs.length) {
      $('#conv-done').classList.remove('hidden');
      const urls = outs.map(o => URL.createObjectURL(o.blob));
      $('#conv-outs').innerHTML = outs.map((o, i) => `<div class="file"><span class="tag doc">${esc(o.label || extOf(o.name))}</span><span class="n" title="${esc(o.name)}">${esc(o.name)}</span>
        <span class="faint small">${fmtBytes(o.blob.size)}</span><a class="btn sm primary" href="${urls[i]}" download="${esc(o.name)}">${icon('download')}Save</a></div>`).join('');
      if (outs.length === 1) download(outs[0].blob, outs[0].name);
      toast(outs.length === 1 ? 'Done — saved to your downloads' : `Done: ${outs.length} files — tap Save on each`);
      $('#conv-done').scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  } catch (e) { console.error(e); win?.close(); toast(e.message || String(e), true, 6000); }
  finally { btn.innerHTML = label; btn.disabled = false; render(); }
};

addEventListener('hashchange', () => show(location.hash.slice(1)));
show(location.hash.slice(1));
