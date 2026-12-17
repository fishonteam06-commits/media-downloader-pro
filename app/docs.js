// Document conversions that run inside the browser / app WebView (no upload needed).
// Libraries are loaded on first use from ./vendor.

export const DOC_TARGETS = {
  pdf: [
    { id: 'docx', label: 'Word (DOCX)', group: 'Document' }, { id: 'txt', label: 'Text', group: 'Document' },
    { id: 'jpg', label: 'JPG images', group: 'Image' }, { id: 'png', label: 'PNG images', group: 'Image' },
    { id: 'merge', label: 'Merge into one PDF', group: 'PDF tools' }, { id: 'extract', label: 'Extract / split pages', group: 'PDF tools' },
    { id: 'compress', label: 'Compress PDF', group: 'PDF tools' },
  ],
  word: [{ id: 'pdf', label: 'PDF' }, { id: 'html', label: 'HTML' }, { id: 'txt', label: 'Text' }],
  sheet: [{ id: 'pdf', label: 'PDF' }, { id: 'xlsx', label: 'Excel (XLSX)' }, { id: 'csv', label: 'CSV' }, { id: 'json', label: 'JSON' }, { id: 'html', label: 'HTML' }],
  text: [{ id: 'pdf', label: 'PDF' }, { id: 'docx', label: 'Word (DOCX)' }, { id: 'html', label: 'HTML' }],
  rich: [{ id: 'pdf', label: 'PDF' }, { id: 'docx', label: 'Word (DOCX)' }, { id: 'html', label: 'HTML' }, { id: 'txt', label: 'Text' }],
};
const KIND = { pdf: 'pdf', docx: 'word', xlsx: 'sheet', xls: 'sheet', xlsm: 'sheet', ods: 'sheet', csv: 'sheet', tsv: 'sheet', txt: 'text', md: 'text', markdown: 'text', html: 'text', htm: 'text', json: 'text', log: 'text', odt: 'rich', rtf: 'rich', epub: 'rich' };
export const docKind = name => KIND[String(name).split('.').pop().toLowerCase()] || null;

const loaded = {};
function script(src, global) {
  if (window[global]) return Promise.resolve(window[global]);
  return loaded[src] ||= new Promise((res, rej) => {
    const s = document.createElement('script');
    s.src = src; s.onload = () => res(window[global]); s.onerror = () => rej(new Error('Could not load ' + src));
    document.head.append(s);
  });
}
const pdfLib = () => script('vendor/pdf-lib.min.js', 'PDFLib');
const jszip = () => script('vendor/jszip.min.js', 'JSZip');
async function pdfjs() {
  const lib = await import('./vendor/pdf.min.js');
  lib.GlobalWorkerOptions.workerSrc = new URL('./vendor/pdf.worker.min.js', import.meta.url).href;
  return lib;
}
const base = n => n.replace(/\.[^.]+$/, '');
const esc = s => String(s).replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
const xml = s => esc(s).replace(/"/g, '&quot;').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '');
const canvasBlob = (c, type, q) => new Promise(r => c.toBlob(r, type, q));
const MIME = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };

const PRINT_CSS = `@page{size:A4;margin:18mm 16mm}body{font:11pt/1.5 "Segoe UI",Roboto,Arial,sans-serif;color:#111;margin:0}
img{max-width:100%}table{border-collapse:collapse;width:100%;margin:8pt 0;font-size:9.5pt}td,th{border:1px solid #bbb;padding:3pt 5pt;vertical-align:top}
th{background:#f1f5f9}h1,h2,h3{line-height:1.25}pre{white-space:pre-wrap;font:9.5pt/1.45 Consolas,"Roboto Mono",monospace}
.sheet-name{font-size:13pt;margin:14pt 0 6pt;page-break-before:auto}code{font-family:Consolas,monospace}`;
const htmlDoc = (title, body, css = '') => `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${esc(title)}</title><style>${PRINT_CSS}${css}</style></head><body>${body}</body></html>`;

// Minimal DOCX writer: paragraphs (and page breaks between pages)
async function makeDocx(pages) {
  const Z = await jszip();
  const z = new Z();
  const run = r => `<w:r>${r.b || r.i || r.sz ? `<w:rPr>${r.b ? '<w:b/>' : ''}${r.i ? '<w:i/>' : ''}${r.sz ? `<w:sz w:val="${r.sz}"/>` : ''}</w:rPr>` : ''}<w:t xml:space="preserve">${xml(r.t)}</w:t></w:r>`;
  const para = l => typeof l === 'string' ? `<w:p>${run({ t: l })}</w:p>` : `<w:p>${l.runs.map(r => run({ sz: l.sz, ...r })).join('')}</w:p>`;
  const paras = pages.map((lines, pi) => lines.map(para).join('')
    + (pi < pages.length - 1 ? '<w:p><w:r><w:br w:type="page"/></w:r></w:p>' : '')).join('');
  z.file('[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>');
  z.file('_rels/.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>');
  z.file('word/document.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${paras}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1134" w:right="1134" w:bottom="1134" w:left="1134"/></w:sectPr></w:body></w:document>`);
  return z.generateAsync({ type: 'blob', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' });
}

// HTML -> paragraphs with bold/italic runs and heading sizes (used for Markdown/HTML -> DOCX)
function htmlParas(html) {
  const doc = new DOMParser().parseFromString(html, 'text/html'), out = [];
  const SZ = { H1: 40, H2: 32, H3: 28, H4: 24, H5: 22, H6: 22 };
  const runs = (el, b, i, acc = []) => {
    for (const n of el.childNodes) {
      if (n.nodeType === 3) { if (n.data.trim() || acc.length) acc.push({ t: n.data.replace(/\s+/g, ' '), b, i }); }
      else if (n.nodeType === 1 && !/^(UL|OL|TABLE|SCRIPT|STYLE)$/.test(n.tagName)) {
        if (n.tagName === 'BR') acc.push({ t: ' ' }); else runs(n, b || /^(B|STRONG|TH)$/.test(n.tagName), i || /^(I|EM)$/.test(n.tagName), acc);
      }
    }
    return acc;
  };
  const walk = el => {
    for (const n of el.children) {
      const t = n.tagName;
      if (/^H[1-6]$/.test(t)) out.push({ runs: runs(n, true, false), sz: SZ[t] });
      else if (t === 'P' || t === 'BLOCKQUOTE' || t === 'DT' || t === 'DD') out.push({ runs: runs(n, false, t === 'BLOCKQUOTE') });
      else if (t === 'LI') { out.push({ runs: [{ t: '• ' }, ...runs(n, false, false)] }); walk(n); }
      else if (t === 'PRE') n.textContent.split(/\r?\n/).forEach(l => out.push(l));
      else if (t === 'TR') out.push({ runs: [...n.cells].flatMap((c, k) => [...(k ? [{ t: '  |  ' }] : []), ...runs(c, c.tagName === 'TH', false)]) });
      else if (t === 'HR') out.push('');
      else walk(n);
    }
  };
  walk(doc.body);
  return out.length ? out : [doc.body.textContent];
}

async function pdfPagesText(file, progress) {
  const lib = await pdfjs();
  const doc = await lib.getDocument({ data: await file.arrayBuffer() }).promise;
  const pages = [];
  for (let p = 1; p <= doc.numPages; p++) {
    progress?.(`Reading page ${p}/${doc.numPages}`);
    const tc = await (await doc.getPage(p)).getTextContent();
    const lines = []; let cur = '', lastY = null;
    for (const it of tc.items) {
      const y = it.transform?.[5];
      if (lastY !== null && Math.abs(y - lastY) > 2 && cur) { lines.push(cur.trimEnd()); cur = ''; }
      cur += it.str; if (it.hasEOL) { lines.push(cur.trimEnd()); cur = ''; }
      lastY = y;
    }
    if (cur) lines.push(cur.trimEnd());
    pages.push(lines);
  }
  if (!pages.some(l => l.join('').trim())) throw new Error(`${file.name}: no text found (scanned PDF). Use "JPG images" instead.`);
  return pages;
}

async function renderPdf(file, scale, type, q, progress) {
  const lib = await pdfjs();
  const doc = await lib.getDocument({ data: await file.arrayBuffer() }).promise;
  const out = [];
  for (let p = 1; p <= doc.numPages; p++) {
    progress?.(`Rendering page ${p}/${doc.numPages}`);
    const page = await doc.getPage(p);
    const vp = page.getViewport({ scale });
    const c = document.createElement('canvas');
    c.width = Math.ceil(vp.width); c.height = Math.ceil(vp.height);
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
    // print intent renders without requestAnimationFrame, so it keeps going when the tab/app is in the background
    await page.render({ canvasContext: ctx, viewport: vp, intent: 'print' }).promise;
    out.push({ blob: await canvasBlob(c, type, q), w: page.getViewport({ scale: 1 }).width, h: page.getViewport({ scale: 1 }).height });
    c.width = c.height = 0;
  }
  return out;
}

// [0,1,2,4] -> "1-3,5"
function pageLabel(pages) {
  const out = [];
  for (let k = 0; k < pages.length; k++) {
    let j = k; while (j + 1 < pages.length && pages[j + 1] === pages[j] + 1) j++;
    out.push(j > k ? `${pages[k] + 1}-${pages[j] + 1}` : `${pages[k] + 1}`); k = j;
  }
  return out.join(',');
}

function parseRanges(spec, n) {
  const groups = String(spec || '').split(';').map(g => g.trim()).filter(Boolean);
  if (!groups.length) throw new Error('Enter the pages to extract, e.g. 1-3, 5');
  return groups.map(g => {
    const pages = [];
    for (const part of g.split(',').map(s => s.trim()).filter(Boolean)) {
      const m = part.match(/^(\d+)\s*(?:-\s*(\d+|end))?$/i);
      if (!m) throw new Error(`Invalid page range "${part}"`);
      const a = +m[1], b = m[2] ? (m[2].toLowerCase() === 'end' ? n : +m[2]) : a;
      for (let i = Math.min(a, b); i <= Math.max(a, b); i++) if (i >= 1 && i <= n) pages.push(i - 1);
    }
    if (!pages.length) throw new Error(`No valid pages in "${g}" (document has ${n})`);
    return pages;
  });
}

async function loadImage(file) {
  try { return await createImageBitmap(file); }
  catch {
    const url = URL.createObjectURL(file);
    try { return await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error(`${file.name}: this image type can't be opened here`)); i.src = url; }); }
    finally { setTimeout(() => URL.revokeObjectURL(url), 5000); }
  }
}
async function imageTo(file, fmt, q = 0.9, max = 0) {
  const img = await loadImage(file);
  let w = img.width, h = img.height;
  if (max && Math.max(w, h) > max) { const k = max / Math.max(w, h); w = Math.round(w * k); h = Math.round(h * k); }
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  const ctx = c.getContext('2d');
  if (fmt === 'jpg') { ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, w, h); }
  ctx.drawImage(img, 0, 0, w, h);
  const blob = await canvasBlob(c, MIME[fmt], +q);
  if (!blob || (fmt === 'webp' && blob.type !== 'image/webp')) throw new Error(`This device can't create ${fmt.toUpperCase()} images`);
  return { blob, w, h };
}

async function zipIfMany(outs, name) {
  if (outs.length <= 1) return outs;
  const Z = await jszip(); const z = new Z();
  outs.forEach(o => z.file(o.name, o.blob));
  return [{ name, blob: await z.generateAsync({ type: 'blob' }), label: 'ZIP' }];
}

export async function convertDocs(files, target, kind, o, progress, htmlToPdf) {
  const outs = [];
  const PAGE = { a4: [595.28, 841.89], letter: [612, 792] };

  if (kind === 'image' && target === 'pdf') {
    const { PDFDocument } = await pdfLib();
    const make = async list => {
      const pdf = await PDFDocument.create();
      for (const [i, f] of list.entries()) {
        progress(`Adding image ${i + 1}/${list.length}`);
        const isJpg = /jpe?g$/i.test(f.type) || /\.jpe?g$/i.test(f.name);
        const bytes = isJpg ? await f.arrayBuffer() : await (await imageTo(f, 'png')).blob.arrayBuffer();
        const img = isJpg ? await pdf.embedJpg(bytes) : await pdf.embedPng(bytes);
        const m = +(o.margin ?? 24);
        let [pw, ph] = o.page === 'fit' ? [img.width + 2 * m, img.height + 2 * m] : PAGE[o.page || 'a4'];
        if (o.page !== 'fit' && img.width > img.height) [pw, ph] = [ph, pw];
        const k = Math.min((pw - 2 * m) / img.width, (ph - 2 * m) / img.height, o.page === 'fit' ? 1 : Infinity);
        const page = pdf.addPage([pw, ph]);
        page.drawImage(img, { x: (pw - img.width * k) / 2, y: (ph - img.height * k) / 2, width: img.width * k, height: img.height * k });
      }
      return new Blob([await pdf.save()], { type: 'application/pdf' });
    };
    if (o.combine !== false && files.length > 1) outs.push({ name: `${base(files[0].name)} + ${files.length - 1} more.pdf`, blob: await make(files), label: 'PDF' });
    else for (const f of files) outs.push({ name: base(f.name) + '.pdf', blob: await make([f]), label: 'PDF' });
    return outs;
  }

  if (kind === 'image') {
    for (const [i, f] of files.entries()) {
      progress(`Converting ${i + 1}/${files.length}`);
      outs.push({ name: `${base(f.name)}.${target}`, blob: (await imageTo(f, target, o.q || 0.9, +(o.max || 0))).blob, label: target.toUpperCase() });
    }
    return outs;
  }

  if (kind === 'pdf') {
    if (target === 'merge') {
      const { PDFDocument } = await pdfLib();
      const pdf = await PDFDocument.create();
      for (const [i, f] of files.entries()) {
        progress(`Merging ${i + 1}/${files.length}`);
        const src = await PDFDocument.load(await f.arrayBuffer(), { ignoreEncryption: true });
        (await pdf.copyPages(src, src.getPageIndices())).forEach(p => pdf.addPage(p));
      }
      return [{ name: files.length > 1 ? `Merged (${files.length} files).pdf` : files[0].name, blob: new Blob([await pdf.save()], { type: 'application/pdf' }), label: 'PDF' }];
    }
    for (const f of files) {
      if (target === 'extract') {
        const { PDFDocument } = await pdfLib();
        const src = await PDFDocument.load(await f.arrayBuffer(), { ignoreEncryption: true });
        for (const [gi, pages] of parseRanges(o.pages, src.getPageCount()).entries()) {
          const pdf = await PDFDocument.create();
          (await pdf.copyPages(src, pages)).forEach(p => pdf.addPage(p));
          outs.push({ name: `${base(f.name)} (pages ${pageLabel(pages)}).pdf`, blob: new Blob([await pdf.save()], { type: 'application/pdf' }), label: 'PDF' });
        }
      } else if (target === 'compress') {
        const { PDFDocument } = await pdfLib();
        const imgs = await renderPdf(f, +(o.scale || 1.5), 'image/jpeg', +(o.q || 0.7), progress);
        const pdf = await PDFDocument.create();
        for (const im of imgs) { const e = await pdf.embedJpg(await im.blob.arrayBuffer()); pdf.addPage([im.w, im.h]).drawImage(e, { x: 0, y: 0, width: im.w, height: im.h }); }
        const blob = new Blob([await pdf.save()], { type: 'application/pdf' });
        if (blob.size >= f.size) throw new Error(`${f.name} is already well compressed (result would be bigger)`);
        outs.push({ name: `${base(f.name)} (compressed).pdf`, blob, label: `-${Math.round(100 - blob.size / f.size * 100)}%` });
      } else if (target === 'jpg' || target === 'png') {
        const imgs = await renderPdf(f, +(o.scale || 2), MIME[target], 0.92, progress);
        outs.push(...await zipIfMany(imgs.map((im, i) => ({ name: `${base(f.name)} - page ${i + 1}.${target}`, blob: im.blob, label: target.toUpperCase() })), `${base(f.name)} (${target.toUpperCase()} pages).zip`));
      } else if (target === 'txt') {
        const pages = await pdfPagesText(f, progress);
        outs.push({ name: base(f.name) + '.txt', blob: new Blob([pages.map(p => p.join('\n')).join('\n\n\f\n')], { type: 'text/plain' }), label: 'TXT' });
      } else if (target === 'docx') {
        outs.push({ name: base(f.name) + '.docx', blob: await makeDocx(await pdfPagesText(f, progress)), label: 'DOCX' });
      }
    }
    return outs;
  }

  if (kind === 'word') {
    const mammoth = await script('vendor/mammoth.browser.min.js', 'mammoth');
    for (const f of files) {
      progress(`Reading ${f.name}`);
      const buf = await f.arrayBuffer();
      if (target === 'txt') outs.push({ name: base(f.name) + '.txt', blob: new Blob([(await mammoth.extractRawText({ arrayBuffer: buf })).value], { type: 'text/plain' }), label: 'TXT' });
      else {
        const html = htmlDoc(base(f.name), (await mammoth.convertToHtml({ arrayBuffer: buf })).value);
        if (target === 'html') outs.push({ name: base(f.name) + '.html', blob: new Blob([html], { type: 'text/html' }), label: 'HTML' });
        else { progress(`Creating PDF from ${f.name}`); outs.push({ name: base(f.name) + '.pdf', blob: await htmlToPdf(html), label: 'PDF' }); }
      }
    }
    return outs;
  }

  if (kind === 'sheet') {
    const XLSX = await script('vendor/xlsx.full.min.js', 'XLSX');
    for (const f of files) {
      progress(`Reading ${f.name}`);
      const wb = XLSX.read(await f.arrayBuffer(), { type: 'array', cellDates: true });
      const n = base(f.name);
      if (target === 'xlsx') outs.push({ name: n + '.xlsx', blob: new Blob([XLSX.write(wb, { type: 'array', bookType: 'xlsx' })], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), label: 'XLSX' });
      else if (target === 'csv') outs.push(...await zipIfMany(wb.SheetNames.map(s => ({ name: wb.SheetNames.length > 1 ? `${n} - ${s}.csv` : n + '.csv', blob: new Blob(['﻿' + XLSX.utils.sheet_to_csv(wb.Sheets[s])], { type: 'text/csv' }), label: 'CSV' })), n + ' (CSV).zip'));
      else if (target === 'json') {
        const data = Object.fromEntries(wb.SheetNames.map(s => [s, XLSX.utils.sheet_to_json(wb.Sheets[s], { defval: null })]));
        outs.push({ name: n + '.json', blob: new Blob([JSON.stringify(wb.SheetNames.length > 1 ? data : data[wb.SheetNames[0]], null, 2)], { type: 'application/json' }), label: 'JSON' });
      } else {
        const body = wb.SheetNames.map(s => `${wb.SheetNames.length > 1 ? `<h2 class="sheet-name">${esc(s)}</h2>` : ''}${XLSX.utils.sheet_to_html(wb.Sheets[s], { header: '', footer: '' })}`).join('');
        const html = htmlDoc(n, body, '@page{size:A4 landscape;margin:12mm}');
        if (target === 'html') outs.push({ name: n + '.html', blob: new Blob([html], { type: 'text/html' }), label: 'HTML' });
        else { progress(`Creating PDF from ${f.name}`); outs.push({ name: n + '.pdf', blob: await htmlToPdf(html), label: 'PDF' }); }
      }
    }
    return outs;
  }

  if (kind === 'text') {
    for (const f of files) {
      const text = await f.text(), n = base(f.name), ext = f.name.split('.').pop().toLowerCase();
      let body;
      const md = ext === 'md' || ext === 'markdown';
      if (md) body = (await script('vendor/marked.min.js', 'marked')).parse(text);
      else if (ext === 'html' || ext === 'htm') body = null;
      else body = `<pre>${esc(text)}</pre>`;
      if (target === 'docx') { outs.push({ name: n + '.docx', blob: await makeDocx([body === null ? htmlParas(text) : md ? htmlParas(body) : text.split(/\r?\n/)]), label: 'DOCX' }); continue; }
      const html = body === null ? text : htmlDoc(n, body);
      if (target === 'html') outs.push({ name: n + '.html', blob: new Blob([html], { type: 'text/html' }), label: 'HTML' });
      else { progress(`Creating PDF from ${f.name}`); outs.push({ name: n + '.pdf', blob: await htmlToPdf(html), label: 'PDF' }); }
    }
    return outs;
  }
  if (kind === 'rich') {  // OpenDocument text, RTF and EPUB: read into HTML, then write the chosen format
    for (const f of files) {
      progress(`Reading ${f.name}`);
      const n = base(f.name), ext = f.name.split('.').pop().toLowerCase();
      const body = ext === 'rtf' ? rtfHtml(await f.text()) : ext === 'odt' ? await odtHtml(f) : await epubHtml(f, progress);
      if (target === 'txt') {
        const d = new DOMParser().parseFromString(`<body>${body}</body>`, 'text/html');
        d.querySelectorAll('p,h1,h2,h3,h4,li,tr,br,div').forEach(e => e.append('\n'));
        outs.push({ name: n + '.txt', blob: new Blob([d.body.textContent.replace(/\n{3,}/g, '\n\n').trim() + '\n'], { type: 'text/plain' }), label: 'TXT' });
      } else if (target === 'docx') outs.push({ name: n + '.docx', blob: await makeDocx([htmlParas(body)]), label: 'DOCX' });
      else if (target === 'html') outs.push({ name: n + '.html', blob: new Blob([htmlDoc(n, body)], { type: 'text/html' }), label: 'HTML' });
      else { progress(`Creating PDF from ${f.name}`); outs.push({ name: n + '.pdf', blob: await htmlToPdf(htmlDoc(n, body)), label: 'PDF' }); }
    }
    return outs;
  }
  throw new Error('This conversion is not supported');
}

// ---- RTF: text, paragraphs, bold/italic, special characters (the common subset)
function rtfHtml(rtf) {
  let out = '', i = 0, b = false, it = false, uc = 1, skip = 0;
  const stack = [], para = [];
  const flush = () => { const t = para.join('').replace(/<\/i><\/b><b><i>|<\/b><b>|<\/i><i>/g, '').trim(); out += t ? `<p>${t}</p>` : ''; para.length = 0; };
  const put = t => { if (!skip) para.push(b || it ? `${b ? '<b>' : ''}${it ? '<i>' : ''}${t}${it ? '</i>' : ''}${b ? '</b>' : ''}` : t); };
  const DEST = /^(fonttbl|colortbl|stylesheet|info|pict|object|header|footer|footnote|themedata|colorschememapping|latentstyles|datastore|xmlnstbl|listtable|listoverridetable|rsidtbl|generator|mmathPr|fldinst)$/;
  while (i < rtf.length) {
    const c = rtf[i];
    if (c === '{') { stack.push([b, it, skip, uc]); i++; continue; }
    if (c === '}') { [b, it, skip, uc] = stack.pop() || [false, false, 0, 1]; i++; continue; }
    if (c === '\\') {
      const m = /^\\(?:([a-zA-Z]+)(-?\d+)? ?|'([0-9a-fA-F]{2})|(.))/.exec(rtf.slice(i, i + 40));
      if (!m) { i++; continue; }
      i += m[0].length;
      const [, word, num, hex, sym] = m;
      if (hex) { put(esc(new TextDecoder('windows-1252').decode(new Uint8Array([parseInt(hex, 16)])))); continue; }
      if (sym) { if (sym === '*') skip = 1; else if ('\\{}'.includes(sym)) put(esc(sym)); else if (sym === '~') put('&nbsp;'); continue; }
      if (DEST.test(word)) { skip = 1; continue; }
      if (word === 'par' || word === 'sect' || word === 'page') { if (!skip) flush(); }
      else if (word === 'line') put('<br>');
      else if (word === 'tab') put('&emsp;');
      else if (word === 'b') b = num !== '0';
      else if (word === 'i') it = num !== '0';
      else if (word === 'plain') b = it = false;
      else if (word === 'uc') uc = +num;
      else if (word === 'u') { put(esc(String.fromCharCode((+num + 65536) % 65536))); i += uc; }
      else if (word === 'emdash') put('—'); else if (word === 'endash') put('–'); else if (word === 'bullet') put('•');
      else if (word === 'lquote' || word === 'rquote') put('’'); else if (word === 'ldblquote' || word === 'rdblquote') put('"');
      continue;
    }
    if (c !== '\r' && c !== '\n') put(esc(c));
    i++;
  }
  flush();
  return out || '<p></p>';
}

// ---- OpenDocument text (.odt): headings, paragraphs, lists, tables
async function odtHtml(file) {
  const zip = await (await jszip()).loadAsync(file);
  const xmlText = await zip.file('content.xml')?.async('string');
  if (!xmlText) throw new Error('Not a valid ODT file');
  const doc = new DOMParser().parseFromString(xmlText, 'application/xml');
  const walk = node => {
    let h = '';
    for (const c of node.childNodes) {
      if (c.nodeType === 3) { h += esc(c.nodeValue); continue; }
      if (c.nodeType !== 1) continue;
      const tag = c.localName;
      if (tag === 'h') { const l = Math.min(4, +c.getAttribute('text:outline-level') || 1); h += `<h${l}>${walk(c)}</h${l}>`; }
      else if (tag === 'p') h += `<p>${walk(c)}</p>`;
      else if (tag === 'list') h += `<ul>${walk(c)}</ul>`;
      else if (tag === 'list-item') h += `<li>${walk(c)}</li>`;
      else if (tag === 'table') h += `<table>${walk(c)}</table>`;
      else if (tag === 'table-row') h += `<tr>${walk(c)}</tr>`;
      else if (tag === 'table-cell') h += `<td>${walk(c)}</td>`;
      else if (tag === 's') h += '&nbsp;'.repeat(+c.getAttribute('text:c') || 1);
      else if (tag === 'tab') h += '&emsp;';
      else if (tag === 'line-break') h += '<br>';
      else if (['annotation', 'tracked-changes', 'sequence-decls', 'variable-decls', 'user-field-decls'].includes(tag)) continue;
      else h += walk(c);
    }
    return h;
  };
  const body = doc.getElementsByTagNameNS('urn:oasis:names:tc:opendocument:xmlns:office:1.0', 'text')[0];
  return body ? walk(body) : '<p></p>';
}

// ---- EPUB: the book's chapters in reading order (text, headings, lists, tables; no pictures)
async function epubHtml(file, progress) {
  const zip = await (await jszip()).loadAsync(file);
  const read = p => zip.file(decodeURIComponent(p))?.async('string');
  const container = await read('META-INF/container.xml');
  const opfPath = container && /full-path="([^"]+)"/.exec(container)?.[1];
  const opf = opfPath && await read(opfPath);
  if (!opf) throw new Error('Not a valid EPUB file');
  const dir = opfPath.includes('/') ? opfPath.replace(/[^/]+$/, '') : '';
  const od = new DOMParser().parseFromString(opf, 'application/xml');
  const items = Object.fromEntries([...od.getElementsByTagName('item')].map(e => [e.getAttribute('id'), e.getAttribute('href')]));
  const order = [...od.getElementsByTagName('itemref')].map(e => items[e.getAttribute('idref')]).filter(Boolean);
  let html = '';
  for (const [k, href] of order.entries()) {
    progress(`Reading chapter ${k + 1} of ${order.length}`);
    const src = await read(dir + href.split('#')[0]);
    if (!src) continue;
    const d = new DOMParser().parseFromString(src, 'text/html');
    d.querySelectorAll('script,style,img,svg,image,video,audio,iframe,link').forEach(e => e.remove());
    html += `<section style="page-break-before:${k ? 'always' : 'auto'}">${d.body?.innerHTML || ''}</section>`;
  }
  return html || '<p></p>';
}
