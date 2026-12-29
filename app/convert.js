// File upload and conversion for the web: previews, mixed kinds, a progress bar per file, cancel, save all.
import { DOC_TARGETS, docKind, convertDocs } from './docs.js';
import { convertMedia, load as warmMedia, resetMedia, stopConversion } from './media.js';

const IMG = ['jpg', 'jpeg', 'png', 'webp', 'bmp', 'gif', 'avif'];
const VID = 'mp4 mkv webm mov avi flv wmv m4v 3gp ts mts m2ts mpg mpeg ogv'.split(' '), AUD = 'mp3 m4a wav flac ogg oga opus aac wma aiff aif amr ac3'.split(' ');
const A_OUT = ['mp3', 'm4a', 'wav', 'flac', 'ogg', 'opus', 'aac'], PIC = ['jpg', 'png'];
const MT = { video: ['mp4', 'webm', 'mov', 'mkv', 'avi', 'gif', ...A_OUT, ...PIC], audio: A_OUT };
const NAMES = { video: 'Video', audio: 'Audio', image: 'Images', pdf: 'PDF', word: 'Word', sheet: 'Excel', text: 'Text', rich: 'Documents' };
const DOC_PRINT = ['word', 'sheet', 'text', 'rich'];
const extOf = n => /\./.test(n) ? n.split('.').pop().toLowerCase() : '';
export const kindOf = f => {
  const x = extOf(f.name);
  if (IMG.includes(x)) return 'image';
  if (VID.includes(x)) return 'video';
  if (AUD.includes(x)) return 'audio';
  const d = docKind(f.name);
  if (d) return d;
  // no usable extension (files shared from some apps): go by the type the system reports
  const m = /^(image|video|audio)\//.exec(f.type || '');
  return m && !/heic|heif|tiff|svg/.test(f.type) ? m[1] : 'unknown';
};
const isMedia = k => k === 'video' || k === 'audio';
const targetsFor = kind => kind === 'image'
  ? [{ id: 'pdf', label: 'PDF', group: 'Document' }, ...['jpg', 'png', 'webp'].map(t => ({ id: t, label: t.toUpperCase(), group: 'Image' }))]
  : isMedia(kind) ? MT[kind].map(t => ({ id: t, label: t.toUpperCase(), group: A_OUT.includes(t) ? 'Audio' : PIC.includes(t) ? 'Picture' : 'Video' }))
  : (DOC_TARGETS[kind] || []);
const clock = s => { s = Math.round(s); const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60; return (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + String(s % 60).padStart(2, '0'); };

export function initConvert({ $, $$, toast, esc, icon, fmtBytes, download, pc }) {
  const st = { files: [], kind: null, target: {}, busy: false, stop: false };
  let outs = [];
  const sel = (id, label, opts, val) => `<div class="field"><label for="${id}">${label}</label><select class="input" id="${id}">${opts.map(([v, l]) => `<option value="${v}" ${String(v) === String(val) ? 'selected' : ''}>${l}</option>`).join('')}</select></div>`;

  // ---- adding files
  function add(list) {
    if (st.busy) return toast('Wait for the current conversion, or stop it first.', true);
    let dup = 0, empty = 0;
    const fresh = [];
    for (const file of list) {
      if (!file.size) { empty++; continue; }
      if (st.files.some(f => f.file.name === file.name && f.file.size === file.size && f.file.lastModified === file.lastModified)) { dup++; continue; }
      const it = { key: Math.random().toString(36).slice(2), file, name: file.name || 'file', kind: kindOf(file), state: 'ready', info: '', thumb: '' };
      st.files.push(it); fresh.push(it);
    }
    if (empty) toast(empty === 1 ? 'That file is empty (0 bytes).' : `${empty} files are empty (0 bytes).`, true);
    else if (dup && !fresh.length) toast(dup === 1 ? 'That file is already in the list.' : 'Those files are already in the list.');
    if (!fresh.length) return;
    const known = fresh.find(f => f.kind !== 'unknown');
    if (known) st.kind = known.kind;
    render();
    peek(fresh);
    if (fresh.some(f => isMedia(f.kind))) helper();
    $('#conv-card').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
  // Who converts videos and sound: the app on this PC when it is open (many times faster), else this browser
  async function helper() {
    const app = pc(), open = app?.isPc && await app.open(), box = $('#conv-pc');
    if (!open) warmMedia().catch(() => {}); // the browser's converter is ready by the time Convert is tapped
    box.classList.toggle('hidden', !app?.isPc || !isMedia(st.kind));
    box.innerHTML = open ? `${icon('check')} Your PC converts this: fast, and nothing leaves it.`
      : 'Big video? The app on this PC converts it many times faster. <button class="btn sm" id="conv-pc-use">Use the app</button>';
    if (!open && $('#conv-pc-use')) $('#conv-pc-use').onclick = async e => {
      e.currentTarget.disabled = true;
      if (await app.use()) return helper();
      box.textContent = 'The app is not open. Double-click Start Media Downloader on this PC, then upload the file again.';
    };
    return open ? app : null;
  }
  // Small previews, one at a time so a big batch stays smooth
  async function peek(items) {
    for (const it of items) {
      if (!st.files.includes(it)) continue;
      try {
        if (it.kind === 'image') await peekImage(it);
        else if (isMedia(it.kind)) await peekMedia(it);
      } catch {}
      paint(it);
      if (it.state === 'bad') button(); // one file less to convert
    }
  }
  const shot = (src, w, h) => {
    const c = document.createElement('canvas'), k = Math.max(96 / w, 96 / h);
    c.width = c.height = 96;
    c.getContext('2d').drawImage(src, (96 - w * k) / 2, (96 - h * k) / 2, w * k, h * k);
    return c.toDataURL('image/jpeg', 0.75);
  };
  async function peekImage(it) {
    let b;
    try { b = await createImageBitmap(it.file); }
    catch { it.state = 'bad'; it.msg = 'This picture is damaged or cannot be opened'; return; }
    it.info = `${b.width}×${b.height}`; it.thumb = shot(b, b.width, b.height); b.close();
  }
  function peekMedia(it) {
    return new Promise(res => {
      const v = document.createElement('video'), url = URL.createObjectURL(it.file);
      const end = () => { clearTimeout(t); URL.revokeObjectURL(url); v.onerror = v.onseeked = v.onloadeddata = null; v.removeAttribute('src'); v.load(); res(); };
      const t = setTimeout(end, 5000);
      v.muted = true; v.playsInline = true; v.preload = it.kind === 'video' ? 'auto' : 'metadata';
      v.onerror = end;
      v.onloadedmetadata = () => {
        if (isFinite(v.duration)) { it.dur = v.duration; it.info = clock(v.duration); }
        if (it.kind === 'audio' || !v.videoWidth) return end();
        it.info += ` · ${v.videoWidth}×${v.videoHeight}`;
        v.currentTime = Math.min(1, (v.duration || 2) / 2);
      };
      v.onseeked = () => { try { it.thumb = shot(v, v.videoWidth, v.videoHeight); } catch {} end(); };
      v.src = url;
    });
  }

  // ---- the list
  const active = () => st.files.filter(f => f.kind === st.kind && f.state !== 'bad');
  function row(it) {
    const bad = it.kind === 'unknown', tag = ['image', 'video', 'audio'].includes(it.kind) ? it.kind : 'doc';
    const heic = /^hei[cf]$/.test(extOf(it.name));
    const sub = bad ? (heic ? 'HEIC photos cannot be opened by browsers. Save it as JPG on the phone first.' : 'This type of file is not supported')
      : it.state === 'bad' || it.state === 'failed' ? it.msg
      : it.state === 'work' ? it.msg || 'Working…'
      : [fmtBytes(it.file.size), it.info, it.state === 'done' ? 'Done' : it.state === 'stopped' ? 'Stopped' : ''].filter(Boolean).join(' · ');
    const err = bad || it.state === 'failed' || it.state === 'bad';
    const pic = it.thumb ? `<img class="up-thumb" src="${it.thumb}" alt="">` : `<span class="up-thumb ${tag}">${esc((extOf(it.name) || '?').slice(0, 4))}</span>`;
    const end = it.state === 'work' ? '<span class="spin"></span>' : it.state === 'done' ? `<span class="up-ok">${icon('check')}</span>` : '';
    return `${pic}<span class="up-main"><span class="n" title="${esc(it.name)}">${esc(it.name)}</span><span class="up-sub${err ? ' err' : ''}">${esc(sub)}</span>
      ${it.state === 'work' ? `<span class="up-bar"><i style="transform:scaleX(${Math.max(0.02, (it.pct || 0) / 100)})"></i></span>` : ''}</span>${end}
      ${st.busy ? '' : `<button class="icon-btn sm" data-rm="${it.key}" aria-label="Remove ${esc(it.name)}">${icon('x')}</button>`}`;
  }
  function paint(it) { const el = $(`#conv-files [data-key="${it.key}"]`); if (el) { el.className = 'file up-row' + (st.files.length > 1 && it.kind !== st.kind ? ' dim' : ''); el.innerHTML = row(it); } }
  function progress(it, msg, pct) { // only the moving parts, many times a second
    it.msg = msg; it.pct = pct;
    const el = $(`#conv-files [data-key="${it.key}"]`), bar = el?.querySelector('.up-bar i'), sub = el?.querySelector('.up-sub');
    if (!bar) return paint(it);
    bar.style.transform = `scaleX(${Math.max(0.02, (pct || 0) / 100)})`; sub.textContent = msg;
  }
  let optsFor = '';
  function render() {
    const n = st.files.length;
    $('#conv-card').classList.toggle('hidden', !n);
    $('#drop').classList.toggle('compact', !!n);
    const kinds = [...new Set(st.files.map(f => f.kind))].filter(k => k !== 'unknown');
    if (!kinds.includes(st.kind)) st.kind = kinds[0] || null;
    const total = st.files.reduce((a, f) => a + f.file.size, 0);
    $('#conv-count').textContent = `${n} file${n === 1 ? '' : 's'} · ${fmtBytes(total)}`;
    $('#conv-files').innerHTML = st.files.map(it => `<div class="file up-row${n > 1 && it.kind !== st.kind ? ' dim' : ''}" data-key="${it.key}">${row(it)}</div>`).join('');
    // files of several kinds: convert one kind at a time, chosen here
    $('#conv-kinds').innerHTML = kinds.length > 1 ? `<span class="label">Convert which files?</span><div class="chips">${kinds.map(k => `<button class="chip" data-k="${k}" aria-pressed="${k === st.kind}">${NAMES[k] || k} (${st.files.filter(f => f.kind === k).length})</button>`).join('')}</div>` : '';
    const targets = st.kind ? targetsFor(st.kind) : [];
    if (targets.length && !targets.some(t => t.id === st.target[st.kind])) st.target[st.kind] = targets[0].id;
    const t = st.target[st.kind], groups = {};
    for (const x of targets) (groups[x.group || 'Convert to'] ||= []).push(x);
    $('#targets').innerHTML = Object.entries(groups).map(([g, ts]) => `<div class="tgroup"><span class="label">${esc(g)}</span><div class="chips">${ts.map(x => `<button class="chip" data-t="${x.id}" aria-pressed="${x.id === t}">${esc(x.label)}</button>`).join('')}</div></div>`).join('');
    if (optsFor !== st.kind + t) { optsFor = st.kind + t; options(st.kind, t); } // keep what was chosen while files come and go
    button();
  }
  function button() {
    const n = active().length, t = st.target[st.kind], label = targetsFor(st.kind || '').find(x => x.id === t)?.label;
    $('#conv-btn').disabled = !n || !t || st.busy;
    $('#conv-btn').classList.toggle('hidden', st.busy);
    $('#conv-stop').classList.toggle('hidden', !st.busy || !isMedia(st.kind));
    $('#conv-note').classList.toggle('hidden', !st.busy || isMedia(st.kind));
    $('#conv-btn-text').textContent = label ? `Convert${n > 1 ? ` ${n} files` : ''} to ${label}` : 'Convert';
    ['#conv-add', '#conv-clear'].forEach(s => { $(s).disabled = st.busy; });
    $$('#targets button, #conv-kinds button, #conv-opts input, #conv-opts select').forEach(e => { e.disabled = st.busy; });
  }
  function options(kind, t) {
    const box = $('#conv-opts'), o = [];
    if (isMedia(kind)) {
      const pic = PIC.includes(t), isAud = A_OUT.includes(t) || !(pic || t === 'gif'), isVid = !A_OUT.includes(t);
      box.innerHTML = `<div style="display:grid;gap:12px"><div class="grid2">
        ${isVid ? sel('co-res', 'Resolution', [['original', 'Original'], ['1080', '1080p'], ['720', '720p'], ['480', '480p'], ['360', '360p'], ['240', '240p']], t === 'gif' ? '480' : 'original') : ''}
        ${isVid && !pic ? sel('co-q', 'Quality', [['high', 'High'], ['balanced', 'Balanced'], ['small', 'Smallest file']], 'balanced') : ''}
        ${isAud && !['wav', 'flac'].includes(t) ? sel('co-ab', 'Audio bitrate', [['320', '320 kbps'], ['256', '256 kbps'], ['192', '192 kbps'], ['128', '128 kbps'], ['96', '96 kbps']], '320') : ''}
        ${isVid && !pic ? sel('co-fps', 'Frame rate', [['original', 'Original'], ['60', '60'], ['30', '30'], ['24', '24'], ['15', '15'], ['12', '12']], t === 'gif' ? '12' : 'original') : ''}
        <div class="field"><label for="co-start">${pic ? 'Frame at' : 'Trim start'}</label><input class="input" id="co-start" placeholder="0:00" inputmode="text"></div>
        ${pic ? '' : `<div class="field"><label for="co-end">Trim end</label><input class="input" id="co-end" placeholder="end" inputmode="text"></div>`}</div>
        ${kind === 'video' && isVid && !pic && t !== 'gif' ? `<label class="switch"><span>Remove audio</span><input type="checkbox" id="co-mute"><span class="t"></span></label>` : ''}
        <label class="switch"><span>Fast mode (no quality loss when possible)</span><input type="checkbox" id="co-fast" checked><span class="t"></span></label></div>`;
      return;
    }
    if (kind) {
      if (t === 'pdf' && kind === 'image') o.push(sel('do-page', 'Page size', [['fit', 'Fit to image'], ['a4', 'A4'], ['letter', 'Letter']], 'a4'), sel('do-margin', 'Margin', [['0', 'None'], ['24', 'Small'], ['48', 'Large']], '24'), `<label class="switch" style="grid-column:1/-1"><span>Combine all images into one PDF</span><input type="checkbox" id="do-combine" checked><span class="t"></span></label>`);
      if (['jpg', 'png', 'webp'].includes(t) && kind === 'image') o.push(sel('do-max', 'Max size', [['0', 'Original'], ['3840', '3840 px'], ['2048', '2048 px'], ['1280', '1280 px'], ['800', '800 px']], '0'), sel('do-q', 'Quality', [['0.95', 'High'], ['0.85', 'Balanced'], ['0.7', 'Small']], '0.95'));
      if (PIC.includes(t) && kind === 'pdf') o.push(sel('do-scale', 'Resolution', [['1', '72 dpi (screen)'], ['2', '144 dpi (sharp)'], ['3', '216 dpi (print)']], '2'));
      if (t === 'compress') o.push(sel('do-scale', 'Resolution', [['1', 'Smallest (72 dpi)'], ['1.5', 'Balanced (108 dpi)'], ['2', 'Sharp (144 dpi)']], '1.5'), sel('do-q', 'Image quality', [['0.5', 'Low'], ['0.7', 'Medium'], ['0.85', 'High']], '0.7'));
      if (t === 'extract') o.push(`<div class="field" style="grid-column:1/-1"><label for="do-pages">Pages</label><input class="input" id="do-pages" placeholder="e.g. 1-3, 5, 8-10"><span class="help">Each range becomes its own PDF if you separate with “;”</span></div>`);
      if (t === 'pdf' && DOC_PRINT.includes(kind)) o.push(`<p class="help" style="grid-column:1/-1;margin:0">A print window opens: choose <b>Save as PDF</b>. One file at a time.</p>`);
    }
    box.innerHTML = o.length ? `<div class="grid2">${o.join('')}</div>` : '';
  }

  // ---- finished files
  function addOut(o) { outs.unshift({ ...o, url: URL.createObjectURL(o.blob) }); showOuts(); }
  function showOuts() {
    $('#conv-done').classList.toggle('hidden', !outs.length);
    $('#conv-zip').classList.toggle('hidden', outs.length < 2);
    $('#conv-outs').innerHTML = outs.map(o => `<div class="file up-row"><span class="up-thumb doc">${esc((extOf(o.name) || o.label || '').slice(0, 4))}</span><span class="up-main"><span class="n" title="${esc(o.name)}">${esc(o.name)}</span>
      <span class="up-sub">${fmtBytes(o.blob.size)}${o.copied ? ' · no quality loss' : ''}</span></span><a class="btn sm primary" href="${o.url}" download="${esc(o.name)}">${icon('download')}Save</a></div>`).join('');
  }
  $('#conv-out-clear').onclick = () => { outs.forEach(o => URL.revokeObjectURL(o.url)); outs = []; showOuts(); };
  $('#conv-zip').onclick = async e => {
    const b = e.currentTarget, html = b.innerHTML;
    b.disabled = true; b.innerHTML = '<span class="spin"></span>Packing…';
    try {
      if (!window.JSZip) await new Promise((r, j) => { const s = document.createElement('script'); s.src = 'vendor/jszip.min.js'; s.onload = r; s.onerror = () => j(new Error('Could not load the ZIP maker')); document.head.append(s); });
      const z = new window.JSZip(), used = new Set();
      for (const o of outs) { let n = o.name, i = 2; while (used.has(n)) n = o.name.replace(/(\.[^.]*)?$/, ` (${i++})$1`); used.add(n); z.file(n, o.blob); }
      download(await z.generateAsync({ type: 'blob', compression: 'STORE' }), 'converted files.zip');
    } catch (err) { toast(err.message || String(err), true); }
    finally { b.disabled = false; b.innerHTML = html; }
  };

  // ---- converting
  async function convert() {
    const items = active(), kind = st.kind, target = st.target[kind];
    if (st.busy || !items.length) return;
    const print = target === 'pdf' && DOC_PRINT.includes(kind);
    let win = null;
    if (print) {
      if (items.length > 1) return toast('On the web, make PDFs from documents one file at a time.', true);
      win = window.open('', '_blank');
      if (!win) return toast('Allow pop-ups for this site to make the PDF.', true);
    }
    st.busy = true; st.stop = false;
    items.forEach(it => { it.state = 'ready'; it.msg = ''; it.pct = 0; });
    let ok = 0;
    render();
    const done = o => { ok++; addOut(o); };
    try {
      if (isMedia(kind)) {
        const v = id => $('#' + id)?.value;
        const o = { res: v('co-res'), q: v('co-q'), ab: v('co-ab'), fps: v('co-fps'), start: v('co-start'), end: v('co-end'), mute: $('#co-mute')?.checked, fast: $('#co-fast')?.checked };
        let app = await helper();
        const one = async (it, say) => {
          if (app) {
            try {
              const r = await app.convert(it.file, target, o, say), ext = extOf(it.name) === target;
              const end = PIC.includes(target) ? ' (frame)' : o.start || o.end ? ' (clip)' : o.res && o.res !== 'original' ? ` (${o.res}p)` : ext ? ' (converted)' : '';
              return { ...r, name: `${it.name.replace(/\.[^.]+$/, '')}${end}.${target}` };
            } catch (e) { if (!e.offline) throw e; app = null; } // the app was closed meanwhile
          }
          return convertMedia(it.file, target, o, say);
        };
        for (const it of items) { // one bad file does not stop the others
          if (st.stop) { it.state = 'stopped'; paint(it); continue; }
          it.state = 'work'; paint(it);
          try { done(await one(it, (m, p) => progress(it, m, p))); it.state = 'done'; }
          catch (e) {
            if (e.cancelled) it.state = 'stopped';
            else { console.error(e); it.state = 'failed'; it.msg = e.message || String(e); if (e instanceof WebAssembly.RuntimeError || /out of bounds|memory|unreachable|startsWith|aborted/i.test(it.msg)) resetMedia(); } // a crash leaves the converter unusable
          }
          paint(it);
        }
      } else {
        const opts = Object.fromEntries($$('#conv-opts select, #conv-opts input').map(e => [e.id.replace('do-', ''), e.type === 'checkbox' ? e.checked : e.value]));
        const htmlToPdf = async html => {
          win.document.open();
          win.document.write(html.replace(/<\/body>/i, '<script>addEventListener("load",()=>setTimeout(()=>print(),400))<\/script></body>'));
          win.document.close();
          return null;
        };
        // images and single documents go one by one; jobs that join files (one PDF, merge) need them together
        const together = target === 'merge' || (kind === 'image' && target === 'pdf' && opts.combine !== false);
        for (const group of together ? [items] : items.map(i => [i])) {
          group.forEach((it, i) => { it.state = 'work'; it.pct = 40; it.msg = together ? (i ? 'Waiting…' : 'Joining files…') : 'Converting…'; paint(it); });
          try {
            const res = (await convertDocs(group.map(f => f.file), target, kind, opts, m => progress(group[0], m, 60), htmlToPdf)).filter(x => x.blob);
            res.reverse().forEach(done);
            group.forEach(it => { it.state = 'done'; });
          } catch (e) { console.error(e); if (print) win?.close(); group.forEach(it => { it.state = 'failed'; it.msg = e.message || String(e); }); }
          group.forEach(paint);
        }
        if (print && items[0].state === 'done') toast('In the print window choose “Save as PDF”.');
      }
    } finally {
      st.busy = false;
      render();
    }
    const failed = items.filter(i => i.state === 'failed').length;
    if (ok) toast(`${ok} file${ok === 1 ? '' : 's'} ready${failed ? `, ${failed} failed` : ''}. Tap Save below.`, false, 5000);
    else if (failed) toast(failed === 1 ? items.find(i => i.state === 'failed').msg : `${failed} files could not be converted`, true, 6000);
    if (ok) $('#conv-done').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  // ---- wiring
  const pick = () => $('#conv-input').click();
  $('#drop').onclick = pick; $('#conv-add').onclick = pick;
  $('#drop').onkeydown = e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(); } };
  $('#conv-input').onchange = e => { const l = [...e.target.files]; e.target.value = ''; if (l.length) add(l); };
  $('#targets').onclick = e => { const b = e.target.closest('[data-t]'); if (b && !st.busy) { st.target[st.kind] = b.dataset.t; render(); } };
  $('#conv-kinds').onclick = e => { const b = e.target.closest('[data-k]'); if (b && !st.busy) { st.kind = b.dataset.k; render(); } };
  $('#conv-files').onclick = e => { const b = e.target.closest('[data-rm]'); if (b && !st.busy) { st.files = st.files.filter(f => f.key !== b.dataset.rm); render(); } };
  $('#conv-clear').onclick = () => { st.files = []; render(); };
  $('#conv-btn').onclick = convert;
  $('#conv-stop').onclick = () => { st.stop = true; pc()?.stopConvert(); stopConversion(); };
  addEventListener('beforeunload', e => { if (st.busy) e.preventDefault(); });
  return { add };
}
