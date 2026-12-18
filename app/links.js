// The Download tab's link box. A browser may save a direct file link by itself. Links to sites such as
// Instagram or YouTube go to the Android app through the phone's own Share sheet, which downloads them.
const URL_RE = /https?:\/\/[^\s<>"'`]+/gi;
const FILE_RE = /\.(mp4|m4v|webm|mkv|mov|avi|3gp|mp3|m4a|aac|wav|flac|ogg|opus|jpe?g|png|webp|gif|avif|pdf|docx?|xlsx?|pptx?|txt|csv|epub|odt|rtf|zip|rar|7z)$/i;
const urlsIn = t => [...new Set((t.match(URL_RE) || []).map(u => u.replace(/[.,;)\]}]+$/, '')))];

export function initLinks({ $, toast, esc, icon, fmtBytes, download }) {
  const box = $('#links'), android = /Android/i.test(navigator.userAgent), phone = android || /iPhone|iPad/i.test(navigator.userAgent);
  let busy = false;
  const isFile = u => { try { return FILE_RE.test(decodeURIComponent(new URL(u).pathname)); } catch { return false; } };
  const nameOf = u => { try { return decodeURIComponent(new URL(u).pathname.split('/').pop()) || 'file'; } catch { return 'file'; } };
  const host = u => { try { return new URL(u).hostname.replace(/^(www|m|vm|vt)\./, ''); } catch { return u; } };
  const note = (html, bad) => { $('#link-msg').innerHTML = html ? `<div class="banner ${bad ? 'warn' : ''}">${icon(bad ? 'alert' : 'check', 'i')}<span class="grow">${html}</span></div>` : ''; };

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
    try {
      const res = await fetch(u, { credentials: 'omit', referrerPolicy: 'no-referrer' });
      if (!res.ok) throw Object.assign(new Error(res.status === 404 ? 'That file no longer exists (404).' : `The site answered with an error (${res.status}).`), { known: true });
      const type = res.headers.get('content-type') || '';
      if (/text\/html/.test(type)) throw Object.assign(new Error('That link opens a page, not a file.'), { known: true });
      const total = +res.headers.get('content-length') || 0, rd = res.body.getReader(), parts = [];
      let got = 0;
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
      return e.known ? { error: e.message } : { blocked: true };
    } finally { bar.classList.add('hidden'); bar.firstElementChild.style.transform = 'scaleX(0)'; }
  }

  $('#link-go').onclick = async () => {
    const all = urlsIn(box.value), files = all.filter(isFile), sites = all.filter(u => !isFile(u));
    if (!all.length || busy) return;
    note('');
    if (sites.length) { // first, while the tap still counts: the Share sheet needs it
      if (android && navigator.share) {
        try { await navigator.share({ text: sites.join('\n') }); note('Sent. If you chose <b>Media Downloader</b>, the download has started: see the notification.'); }
        catch (e) { if (e.name !== 'AbortError') note('The Share sheet could not open. Copy the link, then tap the app\'s floating button.', true); else note('In the list, choose <b>Media Downloader</b>. Not in the list? Install the app with the button below, then try again.', true); }
      } else {
        const where = esc([...new Set(sites.map(host))].slice(0, 3).join(', '));
        note(android ? `Copy the link and open it in the app. This browser cannot send it.`
          : `Websites cannot save videos from <b>${where}</b>, so this needs the Android app. Open this page on an Android phone and paste the link there. ${phone ? 'There is no iPhone version.' : 'Links that end in a file name (.mp4, .mp3, .pdf…) download right here.'}`, true);
      }
      if (!files.length) return;
    }
    busy = true; $('#link-go').disabled = true;
    const label = $('#link-go-text').textContent, bad = [], blocked = [];
    let ok = 0;
    for (const u of files) { const r = await saveFile(u); if (r.ok) ok++; else if (r.blocked) blocked.push(u); else bad.push(`${esc(nameOf(u))}: ${esc(r.error)}`); }
    busy = false; $('#link-go-text').textContent = label; $('#link-go').disabled = false;
    if (ok) toast(ok === 1 ? 'Saved to your downloads' : `${ok} files saved to your downloads`);
    if (blocked.length) bad.push(`This site does not let other pages fetch the file. Open it and save it from there: ${blocked.map(u => `<a href="${esc(u)}" target="_blank" rel="noopener noreferrer">${esc(nameOf(u))}</a>`).join(', ')}`);
    if (bad.length) note(bad.join('<br>'), true);
  };
  changed();
}
