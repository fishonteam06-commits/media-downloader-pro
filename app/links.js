// The Download tab's link box. A browser may save a direct file link by itself. Links to sites such as Instagram or
// YouTube are downloaded by the app: on a PC through pc.js, on Android through the phone's own Share sheet.
import { initPc } from './pc.js';
// also links typed without https://, as long as they start with www. or a well-known site
const SITES = 'instagram\\.com|youtu\\.be|(?:m\\.)?youtube\\.com|(?:v[mt]\\.)?tiktok\\.com|(?:m\\.)?facebook\\.com|fb\\.watch|x\\.com|twitter\\.com|threads\\.(?:net|com)|snapchat\\.com|pin\\.it|pinterest\\.com|reddit\\.com|vimeo\\.com|soundcloud\\.com|dailymotion\\.com';
const URL_RE = new RegExp(`https?:\\/\\/[^\\s<>"'\`]+|(?<![\\w@./-])(?:www\\.[\\w-]+\\.|(?:${SITES})\\/)[^\\s<>"'\`]+`, 'gi');
// A closing bracket belongs to the link only when the link opened one, as in /wiki/Song_(film)
const trim = u => { for (;;) { const c = u.at(-1); if (/[.,;:!?'"\]}]/.test(c) || (c === ')' && u.split(')').length > u.split('(').length)) u = u.slice(0, -1); else return u; } };
const FILE_RE = /\.(mp4|m4v|webm|mkv|mov|avi|3gp|mp3|m4a|aac|wav|flac|ogg|opus|jpe?g|png|webp|gif|avif|pdf|docx?|xlsx?|pptx?|txt|csv|epub|odt|rtf|zip|rar|7z)$/i;
const urlsIn = t => [...new Set((t.match(URL_RE) || []).map(u => trim(/^https?:/i.test(u) ? u : 'https://' + u)))];

export function initLinks({ $, toast, esc, icon, fmtBytes, download, store }) {
  const box = $('#links'), android = /Android/i.test(navigator.userAgent), phone = android || /iPhone|iPad/i.test(navigator.userAgent);
  let busy = false;
  const isFile = u => { try { return FILE_RE.test(decodeURIComponent(new URL(u).pathname)); } catch { return false; } };
  const nameOf = u => { try { return decodeURIComponent(new URL(u).pathname.split('/').pop()) || 'file'; } catch { return 'file'; } };
  const host = u => { try { return new URL(u).hostname.replace(/^(www|m|vm|vt)\./, ''); } catch { return u; } };
  const note = (html, bad) => { $('#link-msg').innerHTML = html ? `<div class="banner ${bad ? 'warn' : ''}">${icon(bad ? 'alert' : 'check', 'i')}<span class="grow">${html}</span></div>` : ''; };
  const pc = initPc({ $, toast, esc, icon, fmtBytes, store, note });

  function changed() {
    const u = urlsIn(box.value);
    $('#link-count').textContent = u.length ? `${u.length} link${u.length > 1 ? 's' : ''}` : '';
    $('#link-clear').classList.toggle('hidden', !box.value);
    $('#link-go').disabled = !u.length || busy;
    const files = u.length > 0 && u.every(isFile);
    $('#link-go-text').textContent = !u.length || files || !android ? `Download${u.length > 1 ? ` ${u.length} links` : ''}` : 'Download with the app';
    note('');
  }
  box.addEventListener('input', changed);
  box.addEventListener('keydown', e => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) $('#link-go').click(); });
  $('#link-clear').onclick = () => { box.value = ''; changed(); box.focus(); };
  $('#link-paste').onclick = async () => {
    let t = '';
    try { t = await navigator.clipboard.readText(); } catch { toast('Long-press the box and choose Paste.', true); return box.focus(); }
    if (!urlsIn(t).length) return toast('No link copied. In the app or site, tap Share, then Copy link.', true);
    box.value = (box.value.trim() ? box.value.trim() + '\n' : '') + t.trim();
    changed();
  };

  // A direct file: fetched here with progress when its site allows it, else opened for the browser to save
  async function saveFile(u) {
    const bar = $('#link-bar'), name = nameOf(u);
    bar.classList.remove('hidden');
    let started = false;
    try {
      const res = await fetch(u, { credentials: 'omit', referrerPolicy: 'no-referrer' });
      if (!res.ok) throw Object.assign(new Error(res.status === 404 ? 'That file no longer exists (404).' : `The site answered with an error (${res.status}).`), { known: true });
      const type = res.headers.get('content-type') || '';
      if (/text\/html/.test(type)) throw Object.assign(new Error('That link opens a page, not a file.'), { known: true });
      const total = +res.headers.get('content-length') || 0, rd = res.body.getReader(), parts = [];
      let got = 0;
      started = true;
      for (;;) {
        const { done, value } = await rd.read();
        if (done) break;
        parts.push(value); got += value.length;
        const p = total ? Math.min(1, got / total) : 0.5;
        bar.firstElementChild.style.transform = `scaleX(${p})`;
        $('#link-go-text').textContent = total ? `${Math.round(p * 100)}% of ${fmtBytes(total)}` : fmtBytes(got);
      }
      download(new Blob(parts, { type }), name);
      return { ok: true };
    } catch (e) {
      return e.known ? { error: e.message } : started ? { error: 'The connection was lost. Try again.' } : !navigator.onLine ? { error: 'You are offline. Connect to the internet and try again.' } : { blocked: true };
    } finally { bar.classList.add('hidden'); bar.firstElementChild.style.transform = 'scaleX(0)'; }
  }

  $('#link-go').onclick = async () => {
    const all = urlsIn(box.value), files = all.filter(isFile), sites = all.filter(u => !isFile(u));
    if (!all.length || busy) return;
    note('');
    if (pc.isPc && (sites.length || pc.ready)) { // the app on this PC takes every kind of link
      busy = true; $('#link-go').disabled = true;
      const was = box.value, label = $('#link-go-text').textContent;
      $('#link-go-text').textContent = 'Sending to your PC…';
      let ok = false;
      try { ok = await pc.send(all.join('\n')); } catch (e) { note(esc(e.message), true); }
      busy = false; $('#link-go-text').textContent = label;
      if (ok && box.value === was) box.value = '';
      const msg = $('#link-msg').innerHTML;
      changed(); $('#link-msg').innerHTML = msg;
      return;
    }
    if (sites.length) { // first, while the tap still counts: the Share sheet needs it
      if (android && navigator.share) {
        try { await navigator.share({ text: sites.join('\n') }); note('Sent. If you chose <b>Media Downloader</b>, the download has started: see the notification.'); }
        catch (e) { if (e.name !== 'AbortError') note('The Share sheet could not open. Copy the link, then tap the app\'s floating button.', true); else note('In the list, choose <b>Media Downloader</b>. Not in the list? Install the app with the button below, then try again.', true); }
      } else {
        const where = esc([...new Set(sites.map(host))].slice(0, 3).join(', '));
        note(android ? `Copy the link and open it in the app. This browser cannot send it.`
          : `Websites cannot save videos from <b>${where}</b>, so this needs the Windows or Android app. Open this page on a Windows PC or an Android phone and paste the link there. ${phone ? 'There is no iPhone version.' : 'Links that end in a file name (.mp4, .mp3, .pdf…) download right here.'}`, true);
      }
      if (!files.length) return;
    }
    busy = true; $('#link-go').disabled = true;
    const was = box.value, label = $('#link-go-text').textContent, bad = [], blocked = [];
    let ok = 0;
    for (const u of files) { const r = await saveFile(u); if (r.ok) ok++; else if (r.blocked) blocked.push(u); else bad.push(`${esc(nameOf(u))}: ${esc(r.error)}`); }
    busy = false; $('#link-go-text').textContent = label;
    if (box.value !== was) changed(); else $('#link-go').disabled = false; // edited meanwhile
    if (ok) toast(ok === 1 ? 'Saved to your downloads' : `${ok} files saved to your downloads`);
    if (blocked.length) bad.push(`This site does not let other pages fetch the file. Open it and save it from there: ${blocked.map(u => `<a href="${esc(u)}" target="_blank" rel="noopener noreferrer">${esc(nameOf(u))}</a>`).join(', ')}`);
    if (bad.length) note(bad.join('<br>'), true);
  };
  changed();
  return { enter: pc.enter };
}
