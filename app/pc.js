// Downloads on a Windows PC: this page hands any link to the Media Downloader Pro app running on the same PC, which
// fetches it and saves it in Downloads. The page only ever talks to this PC itself (127.0.0.1).
const PORTS = [8765, 18765];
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
        if (!r.ok || (await r.json()).app !== 'media-downloader-pro') throw 0;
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
    if (base) { store.set('pc', 1); setup.classList.add('hidden'); waiting++; }
    return base;
  }
  async function waitFor(ms) {
    const mine = ++waiting, end = Date.now() + ms;
    while (mine === waiting && Date.now() < end) { if (await find()) return true; await sleep(1200); }
    return !!base;
  }
  function askSetup() {
    setup.classList.remove('hidden');
    setup.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    waitFor(30 * 60e3).then(ok => { if (ok) { note('This PC is ready. Tap <b>Download</b>.'); refresh(); } });
  }
  async function connect() {
    if (await find()) return true;
    note(await allowed() === 'denied' ? 'Your browser blocks this site from reaching apps on this device. Tap the icon left of the address bar, allow <b>apps on device</b> (local network), then reload the page.' : '', true);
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
  async function send(text) {
    if (!base && !await connect()) return false;
    const q = { text, mode: $('#pc-mode [aria-pressed=true]').dataset.mode, quality: $('#pc-quality').value };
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
  const plain = e => /log(ged)?[- ]?in|sign in|cookies|private|members.only/i.test(e) ? 'This site shows it only to people who are signed in, so it could not be downloaded.'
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
    $('#pc-quality').disabled = b.dataset.mode === 'audio';
    store.set('pcMode', b.dataset.mode);
  };
  $('#pc-quality').value = store.get('pcQuality', 'best');
  $('#pc-quality').onchange = e => store.set('pcQuality', e.target.value);
  $(`#pc-mode [data-mode="${store.get('pcMode', 'video')}"]`)?.click();
  $('#pc-options').classList.toggle('hidden', !isPc);

  return {
    isPc, send,
    get ready() { return !!base; },
    // Opening the tab: look for the app only when this page has used it before, so nobody gets a question out of nowhere
    async enter() { if (isPc && !base && store.get('pc', 0) && await allowed() !== 'prompt') await find(); refresh(); },
  };
}
