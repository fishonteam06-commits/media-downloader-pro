// "What's this song?" for the web: listens through the microphone (or a browser tab's own sound on a PC),
// or takes a file. It searches early while still listening, so a clear song is found in about 8 seconds.
import { clipWav, openAudio } from './media.js';

const FIRST = 8, LAST = 18; // seconds: the first search, and the last one if that found nothing
const ERR = { 900: 'This AudD key is not valid. Check it below.', 901: 'The free song searches for today are used up. Add a free AudD key below, or try tomorrow.', 902: 'This AudD key has no searches left.' };
// Passes raw sound from the audio thread to the page
const TAP = `registerProcessor('tap', class extends AudioWorkletProcessor { process(i) { const c = i[0]; if (c && c[0]) { const o = new Float32Array(c[0].length); for (const ch of c) for (let k = 0; k < o.length; k++) o[k] += ch[k] / c.length; this.port.postMessage(o, [o.buffer]); } return true; } });`;

export function initSong({ $, toast, esc, icon, store }) {
  let live = null, busy = false, visit = 0; // visit changes when the Song tab is left
  const idle = ['Tap to listen', 'Play the song near your device. Most songs are found in about 10 seconds.'];
  const say = (b, sub) => { $('#song-state').textContent = b; $('#song-sub').textContent = sub; };
  const lock = on => { busy = on; ['#song-file', '#song-tab'].forEach(s => { $(s).disabled = on; }); $('#song-rec').disabled = on && !live; };

  // ---- search service
  $('#audd-token').value = store.get('auddToken', '');
  $('#audd-token').onchange = e => { store.set('auddToken', e.target.value.trim()); toast('Saved on this device'); };
  async function audd(wav, signal) {
    const fd = new FormData();
    fd.append('file', wav, 'clip.wav');
    fd.append('return', 'apple_music,spotify');
    const tok = store.get('auddToken', '');
    if (tok) fd.append('api_token', tok);
    let res;
    try { res = await (await fetch('https://api.audd.io/', { method: 'POST', body: fd, signal })).json(); }
    catch (e) { if (e.name === 'AbortError') throw e; throw new Error(navigator.onLine ? 'Could not reach the song search service. Try again in a moment.' : 'You are offline. Connect to the internet and try again.'); }
    if (res.status !== 'success') { const c = res.error?.error_code; throw new Error(ERR[c] || res.error?.error_message || 'Song search failed'); }
    const r = res.result;
    if (!r) return null;
    const sp = r.spotify || {}, am = r.apple_music || {};
    return {
      title: r.title || '', artist: r.artist || '', album: r.album || '', date: r.release_date || '', link: r.song_link || '',
      art: (sp.album?.images?.[0]?.url || am.artwork?.url || '').replace('{w}', '600').replace('{h}', '600'),
      spotify: sp.external_urls?.spotify || '', preview: am.previews?.[0]?.url || sp.preview_url || '',
    };
  }

  // ---- result and recent songs
  const player = new Audio();
  let playing = null;
  const stopPreview = () => { player.pause(); if (playing) { playing.innerHTML = `${icon('play')}Preview`; playing = null; } };
  player.onended = stopPreview;
  const web = u => /^https:\/\//.test(u || '') ? esc(u) : '';
  const meta = s => [s.artist, s.album, (s.date || '').slice(0, 4)].filter(Boolean).map(esc).join(' · ');
  function card(s, small) {
    const q = encodeURIComponent(`${s.artist} ${s.title}`);
    return `<div class="song-res${small ? ' small' : ''}">${web(s.art) ? `<img src="${web(s.art)}" alt="" referrerpolicy="no-referrer" loading="lazy">` : `<span class="song-noart">${icon('music', 'i')}</span>`}<div class="grow" style="min-width:0">
      <b>${esc(s.title)}</b><div class="muted small">${meta(s)}</div>
      <div class="song-act">${web(s.preview) ? `<button class="btn sm${small ? ' ghost' : ' primary'}" data-play="${web(s.preview)}">${icon('play')}Preview</button>` : ''}
      <a class="btn sm ${small ? 'ghost' : ''}" href="https://www.youtube.com/results?search_query=${q}" target="_blank" rel="noopener">${icon('search')}YouTube</a>
      ${!small && web(s.spotify) ? `<a class="btn sm" href="${web(s.spotify)}" target="_blank" rel="noopener">${icon('music')}Spotify</a>` : ''}
      ${!small && web(s.link) ? `<a class="btn sm" href="${web(s.link)}" target="_blank" rel="noopener">${icon('link')}All links</a>` : ''}
      ${small ? '' : `<button class="btn sm ghost" data-copy="${esc(`${s.artist} - ${s.title}`)}">Copy name</button>`}</div></div></div>`;
  }
  function showSong(s) {
    stopPreview();
    $('#song-result').innerHTML = card(s);
    const old = store.get('songs', []).filter(x => x.title !== s.title || x.artist !== s.artist);
    store.set('songs', [s, ...old].slice(0, 12));
    recent();
    navigator.vibrate?.(60);
  }
  const showNone = why => { $('#song-result').innerHTML = `<div class="banner warn">${icon('alert', 'i')}<span class="grow">${esc(why)}</span></div>`; };
  function recent() {
    const list = store.get('songs', []);
    $('#song-recent-card').classList.toggle('hidden', !list.length);
    $('#song-recent').innerHTML = list.map(s => card(s, true)).join('');
  }
  $('#song-recent-clear').onclick = () => { stopPreview(); store.set('songs', []); recent(); };
  $('#view-song').addEventListener('click', async e => {
    const p = e.target.closest('[data-play]'), c = e.target.closest('[data-copy]');
    if (c) { try { await navigator.clipboard.writeText(c.dataset.copy); toast('Copied'); } catch { toast('Could not copy', true); } }
    if (!p) return;
    if (playing === p) return stopPreview();
    stopPreview();
    player.src = p.dataset.play;
    playing = p; p.innerHTML = `${icon('stop')}Stop`;
    player.play().catch(() => { if (playing === p) { stopPreview(); toast('The preview could not play', true); } });
  });
  recent();

  // ---- live listening
  const wave = $('#song-wave'), hist = new Array(48).fill(0);
  function draw() {
    const r = wave.getBoundingClientRect(), d = Math.min(2, devicePixelRatio || 1), g = wave.getContext('2d');
    if (!r.width) return;
    if (wave.width !== Math.round(r.width * d)) { wave.width = Math.round(r.width * d); wave.height = Math.round(r.height * d); }
    g.clearRect(0, 0, wave.width, wave.height);
    const w = wave.width / hist.length, grad = g.createLinearGradient(0, 0, wave.width, 0);
    grad.addColorStop(0, '#6366f1'); grad.addColorStop(1, '#a855f7'); g.fillStyle = grad;
    hist.forEach((v, i) => { const h = Math.max(3 * d, v * wave.height); g.beginPath(); g.roundRect(i * w + w * .2, (wave.height - h) / 2, w * .6, h, w * .3); g.fill(); });
  }
  const micError = e => ({
    NotAllowedError: 'The microphone is blocked. Tap the lock icon in the address bar, allow the microphone, then try again.',
    NotFoundError: 'No microphone was found on this device. You can pick a file instead.',
    NotReadableError: 'Another app is using the microphone. Close it and try again.',
  }[e.name] || 'The microphone could not start. Try again.');

  async function openStream(tab) {
    if (!tab) {
      if (!navigator.mediaDevices?.getUserMedia) throw new Error('This browser cannot use the microphone. Pick a file instead.');
      try { return await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } }); }
      catch (e) { throw new Error(micError(e)); }
    }
    let s;
    try { s = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false }, systemAudio: 'include' }); }
    catch { return null; } // closed the picker
    if (!s.getAudioTracks().length) { s.getTracks().forEach(t => t.stop()); throw new Error('No sound was shared. Choose the tab that is playing and turn on “Also share tab audio”.'); }
    return s;
  }
  async function listen(tab) {
    if (live) return live.stop();
    if (busy) return;
    stopPreview();
    $('#song-result').innerHTML = '';
    lock(true);
    let stream = null, ctx = null, me = null;
    const abort = new AbortController(), here = visit;
    stopSearch = () => abort.abort();
    try {
      say('Starting…', tab ? 'Choose the tab that is playing' : 'Allow the microphone if your browser asks');
      stream = await openStream(tab);
      if (!stream || here !== visit) return; // left the tab while the browser was asking: do not start listening
      ctx = new AudioContext();
      const sr = ctx.sampleRate, mod = URL.createObjectURL(new Blob([TAP], { type: 'text/javascript' }));
      await ctx.resume();
      await ctx.audioWorklet.addModule(mod);
      URL.revokeObjectURL(mod);
      if (here !== visit) return;
      const chunks = [];
      let count = 0, level = 0, peak = 0;
      const tap = new AudioWorkletNode(ctx, 'tap', { numberOfOutputs: 0 });
      tap.port.onmessage = ({ data }) => { chunks.push(data); count += data.length; let m = 0; for (let i = 0; i < data.length; i += 4) m = Math.max(m, Math.abs(data[i])); level = Math.max(level, m); peak = Math.max(peak, m); };
      ctx.createMediaStreamSource(tab ? new MediaStream(stream.getAudioTracks()) : stream).connect(tap);
      const sound = () => { const all = new Float32Array(count); let i = 0; for (const c of chunks) { all.set(c, i); i += c.length; } return all; };

      let finish;
      const ended = new Promise(r => { finish = r; });
      me = live = { stop: () => finish('stop'), cancel: () => { abort.abort(); finish('cancel'); } };
      $('#song-rec').disabled = false;
      $('#song-rec').classList.add('on');
      $('#song-rec').setAttribute('aria-label', 'Stop listening');
      wave.classList.remove('hidden');
      hist.fill(0);
      stream.getAudioTracks()[0].onended = () => finish('stop');

      let found = null, early = null, fail = null;
      const meter = setInterval(() => {
        const s = count / sr, v = Math.min(1, Math.sqrt(level) * 1.15);
        level = 0; hist.push(v); hist.shift(); draw();
        $('#song-rec').style.setProperty('--lvl', v);
        const quiet = s > 2.5 && peak < 0.004;
        say(early && !quiet ? 'Searching while listening…' : `Listening… ${Math.max(0, Math.ceil(LAST - s))}`,
          quiet ? (tab ? 'No sound from that tab yet. Press play in it.' : 'Very quiet. Turn the music up or move closer.') : 'Keep the song playing. Tap the button to search now.');
        if (!early && s >= FIRST && !quiet) // search with what is there already; keep listening meanwhile
          early = clipWav(sound(), sr).then(w => audd(w, abort.signal)).then(r => { if (r) { found = r; finish('found'); } }).catch(e => { fail = e; if (e.name !== 'AbortError') finish('error'); });
        if (s >= LAST) finish('full');
      }, 90);
      const why = await ended;
      clearInterval(meter);
      const all = sound(), secs = count / sr;
      stream.getTracks().forEach(t => t.stop());
      live = null; $('#song-rec').disabled = true;
      if (why === 'cancel') return;
      if (why === 'error') throw fail;
      if (!found) {
        if (peak < 0.004) return showNone(tab ? 'That tab had no sound. Press play in it, then try again.' : 'No sound was heard. Check that the microphone is not muted, and play the song louder.');
        if (secs < 3) return showNone('Too short. Let it listen for at least 4 seconds.');
        say('Searching…', 'Matching against millions of songs');
        await early;
        if (fail) throw fail;
        // the first search heard the first part; this one uses everything, unless almost nothing is new
        if (!found && (!early || secs > FIRST + 3)) found = await audd(await clipWav(all, sr), abort.signal);
      }
      if (found) showSong(found);
      else showNone('No match. Try the chorus, play it louder, or move away from voices and noise.');
    } catch (e) {
      if (e?.name !== 'AbortError') { console.error(e); showNone(e?.message || String(e)); }
    } finally {
      stream?.getTracks().forEach(t => t.stop());
      ctx?.close().catch(() => {});
      if (live === me) live = null;
      $('#song-rec').classList.remove('on');
      $('#song-rec').style.removeProperty('--lvl');
      $('#song-rec').setAttribute('aria-label', 'Listen to the song playing');
      wave.classList.add('hidden');
      lock(false); $('#song-rec').disabled = false;
      say(...idle);
    }
  }
  let stopSearch = () => {};
  $('#song-rec').onclick = () => listen(false);
  $('#song-tab').onclick = () => listen(true);
  // sharing a tab's sound works on desktop browsers only
  $('#song-tab').hidden = !navigator.mediaDevices?.getDisplayMedia || matchMedia('(pointer: coarse)').matches;

  // ---- from a file
  async function fromFile(f) {
    if (busy || live) return toast('Wait for the current search to finish.', true);
    stopPreview();
    $('#song-result').innerHTML = '';
    lock(true); $('#song-rec').disabled = true;
    let a = null;
    try {
      if (!f.size) throw new Error('This file is empty.');
      say('Reading the file…', f.name);
      a = await openAudio(f, m => say('Reading the file…', m));
      say('Searching…', f.name);
      let song = await audd(await a.clip(a.lead));
      if (!song && a.duration > 45) { say('Searching the middle…', 'The start is often talk or an intro'); song = await audd(await a.clip(a.duration / 2 - 10)); }
      if (song) showSong(song); else showNone('No match in this file. If the song plays later in it, trim that part in Convert and try again.');
    } catch (e) { console.error(e); showNone(e.cancelled ? 'Stopped.' : e.message || String(e)); }
    finally { await a?.close(); lock(false); $('#song-rec').disabled = false; say(...idle); }
  }
  $('#song-file').onclick = () => $('#song-input').click();
  $('#song-input').onchange = e => { const f = e.target.files[0]; e.target.value = ''; if (f) fromFile(f); };
  return { fromFile, leave() { visit++; live?.cancel(); stopSearch(); stopPreview(); } };
}
