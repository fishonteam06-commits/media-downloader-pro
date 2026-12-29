// Downloads on a Windows PC: this page hands any link to the Media Downloader Pro app running on the same PC, which
// fetches it and saves it in Downloads. The page only ever talks to this PC itself (127.0.0.1). The same app also
// converts videos for the Convert tab, many times faster than a browser can, and finds what is trending.
import { countryOptions, guessCountry, regionName, trendNote, videoCard } from './trend.js';
const PORTS = [8765, 18765];
const START = 'mediadownloader:start'; // Windows opens the app for this link once the app has run on the PC
const sleep = ms => new Promise(r => setTimeout(r, ms));

export function initPc({ $, toast, esc, icon, fmtBytes, store, note }) {
  const isPc = /Windows NT/.test(navigator.userAgent);
  const list = $('#pc-jobs'), setup = $('#pc-setup');
  let base = null, timer = null, waiting = 0, shown = '', jobs = [];

  // ---- finding the app
  async function ping(ms) {
    const stop = new AbortController(), t = setTimeout(() => stop.abort(), ms);
    try {
      return await Promise.any(PORTS.map(async p => {
        const b = `http://127.0.0.1:${p}/api/web/`, r = await fetch(b + 'ping', { signal: stop.signal, cache: 'no-store' });
        const d = r.ok && await r.json();
        if (d?.app !== 'media-downloader-pro') throw 0;
        store.set('pcLink', d.link ? 1 : 0);
        return b;
      }));
    } catch { return null; } finally { clearTimeout(t); }
  }
  // Chrome asks the person once whether this site may reach apps on their device
  async function allowed() {
    for (const name of ['loopback-network', 'local-network-access'])
      try { return (await navigator.permissions.query({ name })).state; } catch {} // name not known to this browser
    return 'granted';
  }
  async function find() {
    const ask = await allowed() === 'prompt';
    const hint = ask && setTimeout(() => note('Your browser is asking if this site may reach apps on this device. Choose <b>Allow</b>.'), 700);
    base = await ping(ask ? 60000 : 2500);
    clearTimeout(hint);
    if (base) { store.set('pc', 1); setup.classList.add('hidden'); waiting++; if (!$('#view-download').classList.contains('hidden')) trending(); }
    return base;
  }
  async function waitFor(ms) {
    const mine = ++waiting, end = Date.now() + ms;
    while (mine === waiting && Date.now() < end) { if (await find()) return true; await sleep(1200); }
    return !!base;
  }
  const openApp = () => Object.assign(document.createElement('a'), { href: START }).click();
  const TEXT = {
    closed: ['Open the app on this PC', 'Browsers do not let a website save videos from YouTube, Instagram or TikTok by itself. The Media Downloader Pro app on your PC does that part. The first time, double-click <b>Start Media Downloader</b> in its folder. After that, <b>Open the app</b> below is enough. Your links stay in the box.'],
    blocked: ['Continue in the app', 'This browser does not let the site reach the app. Open <b>Start Media Downloader</b> on this PC, then tap <b>Continue in the app</b>: your links are already filled in there. To allow this site instead, tap the icon left of the address bar, allow <b>apps on device</b> (local network) and reload.'],
  };
  function card(kind) {
    $('#pc-setup-title').innerHTML = TEXT[kind][0]; $('#pc-setup-text').innerHTML = TEXT[kind][1];
    $('#pc-direct').classList.toggle('hidden', kind !== 'blocked');
    $('#pc-open').classList.toggle('hidden', kind === 'blocked');
    setup.querySelector('.pc-wait').classList.toggle('hidden', kind === 'blocked');
    setup.classList.remove('hidden');
  }
  $('#pc-open').onclick = openApp;
  // Opening a page of the app needs no permission, so this works where the site itself is not let through
  $('#pc-direct').onclick = e => { e.currentTarget.href = `http://127.0.0.1:${PORTS[0]}/#links=${encodeURIComponent($('#links').value.trim())}`; };
  function askSetup() {
    card('closed');
    setup.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    waitFor(30 * 60e3).then(ok => { if (ok) { note('This PC is ready. Tap <b>Download</b>.'); refresh(); } });
  }
  async function connect() {
    if (await find()) return true;
    if (await allowed() === 'denied') { note(''); card('blocked'); return false; }
    if (store.get('pcLink', 0)) { // it has run here before: open it, and go on with what was tapped
      openApp();
      note('Opening the app on this PC… If your browser asks, choose <b>Open</b>. Your download starts as soon as it is open.');
      if (await waitFor(40e3)) { note(''); return true; }
    }
    note('');
    askSetup();
    return false;
  }

  // ---- talking to it
  async function api(path, body) {
    let r;
    try { r = await fetch(base + path, body ? { method: 'POST', headers: { 'X-MDP': '1', 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : { cache: 'no-store' }); }
    catch { base = null; throw new Error('The app on this PC was closed. Open it again, then tap Download.'); }
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(d.error || 'The app on this PC could not do that.');
    return d;
  }
  // Asked for by a tap on Download. Returns true when the app took the links.
  async function send(text, mode) {
    if (!base && !await connect()) return false;
    const q = mode ? { text, mode, quality: 'best' } : { text, mode: $('#pc-mode [aria-pressed=true]').dataset.mode, quality: $('#pc-quality').value, audio_format: $('#pc-sound').value };
    let d;
    try { d = await api('add', q); }
    catch (e) { if (base || !await connect()) { if (base) note(esc(e.message), true); return false; } d = await api('add', q); } // closed since the last time
    note(d.added ? '' : 'Already downloading. See the list below.');
    refresh();
    return true;
  }

  // ---- the list
  const LABEL = { queued: 'Waiting', starting: 'Starting', fetching: 'Reading the link', downloading: 'Downloading', processing: 'Finishing', verifying: 'Checking the file', cancelled: 'Stopped', error: 'Failed' };
  const time = s => s >= 3600 ? `${Math.floor(s / 3600)} h ${Math.round(s % 3600 / 60)} min` : s >= 60 ? `${Math.round(s / 60)} min` : `${Math.max(1, Math.round(s))} s`;
  // The downloader's own messages are technical; say what it means for the person
  const plain = e => /not a (ro)?bot/i.test(e) ? 'YouTube is checking for robots on your internet connection. It passes by itself: wait 10 minutes, then tap Try again.'
    : /log(ged)?[- ]?in|sign in|cookies|private|members.only/i.test(e) ? 'This site shows it only to people who are signed in, so it could not be downloaded.'
    : /404|not found|no longer|removed|unavailable|does not exist/i.test(e) ? 'It does not exist any more, or the link is not complete.'
    : /unsupported url|no video|no media|nothing to download/i.test(e) ? 'No video, music or file was found behind this link.'
    : /drm/i.test(e) ? 'This video is copy-protected (DRM) and cannot be saved.'
    : /getaddrinfo|timed out|timeout|connection|network/i.test(e) ? 'The connection failed. Check the internet and try again.'
    : e.replace(/^\[[^\]]*\]\s*(\S+:\s)?/, '').replace(/\s*\(caused by.*$/s, '').slice(0, 180);
  function row(j) {
    const final = ['done', 'error', 'cancelled'].includes(j.status), f = j.files[0], size = j.files.reduce((a, x) => a + x.size, 0);
    const meta = j.status === 'done' ? (f ? ['Saved', j.quality, fmtBytes(size), j.files.length > 1 ? `${j.files.length} files` : ''] : ['The file was moved or deleted'])
      : [LABEL[j.status] || j.status, j.status === 'downloading' && j.progress ? `${Math.floor(j.progress)}%` : '', j.speed ? fmtBytes(j.speed) + '/s' : '', j.eta ? time(j.eta) + ' left' : ''];
    const b = (a, ic, label, cls = '') => `<button class="btn sm ${cls}" data-pc="${a}" data-id="${esc(j.id)}">${icon(ic, 'i sm')}${label}</button>`;
    return `<li class="pc-row ${j.status}"><div class="pc-title">${esc(/^https?:/.test(j.title) ? j.title.replace(/^https?:\/\/(www\.)?/, '') : j.title)}</div>
      <div class="pc-meta">${meta.filter(Boolean).map(esc).join(' · ')}</div>
      ${final ? '' : `<span class="up-bar"><i style="transform:scaleX(${Math.min(1, (j.progress || 0) / 100)})"></i></span>`}
      ${j.status === 'error' ? `<div class="pc-err">${esc(plain(j.error))}</div>` : ''}
      <div class="pc-acts">${!final ? b('cancel', 'x', 'Stop', 'ghost') : j.status === 'done' ? (f ? (f.opens ? b('open', 'play', 'Open') : '') + b('folder', 'folder', 'Show in folder', 'ghost') : b('retry', 'retry', 'Download again')) : b('retry', 'retry', 'Try again')}</div></li>`;
  }
  function render() {
    const html = jobs.map(row).join('');
    if (html === shown) return;
    const at = document.activeElement?.dataset, had = list.contains(document.activeElement) && [at.pc, at.id];
    $('#pc-list').innerHTML = shown = html;
    if (had) $(`#pc-list [data-pc="${had[0]}"][data-id="${had[1]}"]`)?.focus(); // keep the keyboard where it was
    list.classList.toggle('hidden', !jobs.length);
    $('#pc-clear').hidden = !jobs.some(j => ['done', 'error', 'cancelled'].includes(j.status));
  }
  let turn = 0;
  async function refresh() {
    clearTimeout(timer);
    if (!base) return;
    const mine = ++turn;
    let d;
    try { d = await api('jobs'); } catch { return; }
    if (mine !== turn) return;
    const was = new Map(jobs.map(j => [j.id, j.status]));
    jobs = d.jobs;
    for (const j of jobs) if (j.status === 'done' && was.has(j.id) && was.get(j.id) !== 'done') toast('Saved in Downloads: ' + j.title.slice(0, 60));
    render();
    if (d.active) timer = setTimeout(refresh, document.hidden ? 3000 : 800);
  }
  list.onclick = async e => {
    const b = e.target.closest('[data-pc]');
    if (!b) return;
    b.disabled = true;
    try { await api('act', { action: b.dataset.pc, id: b.dataset.id }); } catch (x) { toast(x.message, true); }
    b.disabled = false;
    refresh();
  };
  $('#pc-mode').onclick = e => {
    const b = e.target.closest('[data-mode]');
    if (!b) return;
    for (const x of $('#pc-mode').children) x.setAttribute('aria-pressed', x === b);
    $('#pc-quality').classList.toggle('hidden', b.dataset.mode === 'audio');
    $('#pc-sound').classList.toggle('hidden', b.dataset.mode !== 'audio');
    store.set('pcMode', b.dataset.mode);
  };
  $('#pc-quality').value = store.get('pcQuality', 'best');
  $('#pc-quality').onchange = e => store.set('pcQuality', e.target.value);
  $('#pc-sound').value = store.get('pcSound', 'mp3');
  $('#pc-sound').onchange = e => store.set('pcSound', e.target.value);
  $(`#pc-mode [data-mode="${store.get('pcMode', 'video')}"]`)?.click();
  $('#pc-options').classList.toggle('hidden', !isPc);

  // ---- trending videos
  const tr = { cat: 'all', country: store.get('country', null) || guessCountry(), key: '' };
  $('#tr-country').innerHTML = countryOptions();
  $('#tr-country').value = tr.country;
  async function trending() {
    if (!base) return;
    $('#trend-card').classList.remove('hidden');
    const key = tr.country + tr.cat, where = regionName(tr.country), out = $('#tr-results');
    if (key === tr.key) return;
    tr.key = key;
    out.innerHTML = '';
    $('#tr-note').innerHTML = `<span class="spin"></span> Finding what is trending in ${esc(where)}…`;
    try {
      const r = await api('trending', { country: tr.country, name: where, cat: tr.cat });
      if (key !== tr.key) return;
      $('#tr-note').textContent = r.items.length ? trendNote(r, where) : 'Nothing found for this country.';
      out.innerHTML = r.items.map(videoCard).join('');
    } catch (e) { if (key === tr.key) { tr.key = ''; $('#tr-note').textContent = e.message; } }
  }
  $('#tr-country').onchange = e => { tr.country = e.target.value; store.set('country', tr.country); trending(); };
  $('#tr-cat').onclick = e => {
    const b = e.target.closest('[data-cat]');
    if (!b) return;
    tr.cat = b.dataset.cat;
    for (const x of $('#tr-cat').children) x.setAttribute('aria-pressed', x === b);
    trending();
  };
  $('#tr-results').onclick = async e => {
    const b = e.target.closest('[data-get]');
    if (!b) return;
    b.disabled = true;
    try { if (await send(b.dataset.url, b.dataset.get)) toast('Download started. See the list above.'); } catch (x) { toast(x.message, true); }
    b.disabled = false;
  };

  // ---- converting for the Convert tab
  let work = null; // the conversion running now
  const stopped = () => Object.assign(new Error('Stopped'), { cancelled: true });
  const lost = () => Object.assign(new Error('The app on this PC was closed.'), { offline: true });
  function upload(file, target, o, status, me) {
    const opts = { target, resolution: o.res || 'original', quality: o.q || 'balanced', fps: o.fps || 'original', audio_bitrate: o.ab || '320', start: o.start || '', end: o.end || '', mute: !!o.mute, fast: o.fast !== false };
    return new Promise((ok, bad) => {
      const x = me.xhr = new XMLHttpRequest();
      x.open('PUT', `${base}convert?name=${encodeURIComponent(file.name)}&options=${encodeURIComponent(JSON.stringify(opts))}`);
      x.setRequestHeader('X-MDP', '1');
      x.upload.onprogress = e => { if (e.lengthComputable) status(`Uploading… ${Math.round(e.loaded / e.total * 100)}%`, e.loaded / e.total * 100); };
      x.onload = () => { let d = {}; try { d = JSON.parse(x.responseText); } catch {} x.status < 300 ? ok(d.id) : bad(new Error(d.error || 'The app on this PC could not convert this file.')); };
      x.onerror = () => bad(lost()); x.onabort = () => bad(stopped());
      x.send(file);
    });
  }
  // The same answer as convertMedia in media.js. An error with .offline means: let the browser do it.
  async function convert(file, target, o, status) {
    const me = work = { stop: false };
    let id = null;
    try {
      status('Uploading…', 0);
      id = await upload(file, target, o, status, me);
      for (;;) {
        if (me.stop) throw stopped();
        const r = await fetch(`${base}job?id=${id}`, { cache: 'no-store' }).catch(() => { throw lost(); }), j = await r.json();
        if (!r.ok) throw new Error(j.error);
        if (j.status === 'done') break;
        if (j.status === 'error') throw new Error(j.error || 'This file could not be converted.');
        if (j.status === 'cancelled') throw stopped();
        const p = j.progress || 0;
        status(p > 0 ? `Converting on this PC… ${Math.round(p)}%${j.eta ? ` · ${time(j.eta)} left` : ''}` : 'Converting on this PC…', p);
        await sleep(250);
      }
      status('Almost ready…', 99);
      const r = await fetch(`${base}file?id=${id}`).catch(() => { throw lost(); });
      if (!r.ok) throw new Error('The converted file could not be read.');
      return { blob: await r.blob(), label: target.toUpperCase() };
    } catch (e) { if (e.offline) base = null; throw e; }
    finally {
      if (work === me) work = null;
      if (id && base) api('drop', { id }).catch(() => {}); // the page has it now: no second copy stays on the PC
    }
  }

  return {
    isPc, send, convert,
    stopConvert() { if (work) { work.stop = true; work.xhr?.abort(); } },
    // Is the app open right now? Never makes the browser ask anything.
    async open() { return isPc && (!!base || !!store.get('pc', 0) && await allowed() === 'granted') && !!await find(); },
    // After a tap: the browser may ask for permission here, and an app that is closed is opened
    async use() {
      if (await find()) return true;
      if (!store.get('pcLink', 0) || await allowed() === 'denied') return false;
      openApp();
      return waitFor(40e3);
    },
    get ready() { return !!base; },
    // Opening the tab: look for the app only when this page has used it before, so nobody gets a question out of nowhere
    async enter() { if (isPc && !base && store.get('pc', 0) && await allowed() !== 'prompt') await find(); refresh(); if (isPc) trending(); },
  };
}
