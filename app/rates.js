// Live rates card: gold, silver and currencies. Shared by the app (rates from the engine) and the web version
// (rates straight from the public APIs). load(fresh) answers {fx, fx_time, gold, silver, metal_time}.
export function initRates({ $, store, toast, esc, view, load }) {
  const OZ = 31.1034768, TOLA = 11.6638038;  // grams
  const KARATS = [['24K', 1], ['22K', 22 / 24], ['21K', 21 / 24], ['18K', 18 / 24]];
  const POPULAR = ['USD', 'EUR', 'GBP', 'SAR', 'AED', 'QAR', 'KWD', 'OMR', 'INR', 'PKR', 'BDT', 'CNY', 'TRY', 'MYR', 'CAD', 'AUD', 'JPY'];
  const TZ_CUR = { 'Asia/Karachi': 'PKR', 'Asia/Kolkata': 'INR', 'Asia/Calcutta': 'INR', 'Asia/Dubai': 'AED', 'Asia/Riyadh': 'SAR', 'Asia/Qatar': 'QAR',
    'Asia/Kuwait': 'KWD', 'Asia/Muscat': 'OMR', 'Asia/Bahrain': 'BHD', 'Asia/Dhaka': 'BDT', 'Europe/London': 'GBP', 'Europe/Istanbul': 'TRY',
    'Asia/Kuala_Lumpur': 'MYR', 'Asia/Shanghai': 'CNY', 'Asia/Tokyo': 'JPY', 'Australia/Sydney': 'AUD', 'America/Toronto': 'CAD', 'Africa/Cairo': 'EGP',
    'Asia/Kabul': 'AFN', 'Asia/Kathmandu': 'NPR', 'Asia/Colombo': 'LKR', 'Asia/Jakarta': 'IDR', 'Africa/Lagos': 'NGN', 'Europe/Berlin': 'EUR', 'Europe/Paris': 'EUR' };
  const rt = { data: null, cur: store.get('ratesCur', TZ_CUR[Intl.DateTimeFormat().resolvedOptions().timeZone] || 'USD'),
    from: store.get('fxFrom', 'USD'), to: store.get('fxTo', null) };
  const curName = (() => { try { const d = new Intl.DisplayNames(['en'], { type: 'currency' }); return c => { try { return d.of(c); } catch { return c; } }; } catch { return c => c; } })();
  function money(v, cur, digits) {
    if (v == null || !isFinite(v)) return '–';
    const d = digits ?? (v >= 1000 ? 0 : v >= 1 ? 2 : 4);
    try { return new Intl.NumberFormat('en', { style: 'currency', currency: cur, maximumFractionDigits: d, minimumFractionDigits: Math.min(d, 2) }).format(v); }
    catch { return `${v.toFixed(d)} ${cur}`; }
  }
  const perUsd = c => c === 'USD' ? 1 : rt.data?.fx?.[c];
  function curOptions(sel, val) {
    const codes = Object.keys(rt.data?.fx || {}).sort((a, b) => (POPULAR.indexOf(a) + 1 || 99) - (POPULAR.indexOf(b) + 1 || 99) || a.localeCompare(b));
    sel.innerHTML = codes.map(c => `<option value="${c}" ${c === val ? 'selected' : ''}>${c} · ${esc(curName(c))}</option>`).join('');
  }
  function renderRates() {
    const d = rt.data;
    if (!d) return;
    const cur = perUsd(rt.cur) ? rt.cur : 'USD', k = perUsd(cur); // no currency list this time: show USD, but keep the choice
    const g = d.gold, s = d.silver;
    const tile = (label, sub, usd) => `<div class="metal"><span>${label}<small>${sub}</small></span><b>${usd ? money(usd * k, cur) : '–'}</b></div>`;
    $('#metal-grid').innerHTML = g ? [
      tile('Gold 24K', '1 tola', g / OZ * TOLA), tile('Gold 24K', '10 gram', g / OZ * 10),
      ...KARATS.slice(1).map(([n, f]) => tile('Gold ' + n, '1 tola', g / OZ * TOLA * f)),
      tile('Gold 24K', '1 gram', g / OZ), tile('Silver', '1 tola', s ? s / OZ * TOLA : null), tile('Gold', '1 ounce · USD', null).replace('<b>–</b>', `<b>${money(g, 'USD', 2)}</b>`),
    ].join('') : '<p class="help">Gold price is not available right now.</p>';
    if (!rt.to) rt.to = rt.cur === 'USD' ? 'EUR' : rt.cur;
    curOptions($('#rates-cur'), cur); curOptions($('#fx-from'), rt.from); curOptions($('#fx-to'), rt.to);
    convertFx();
    $('#fx-list').innerHTML = POPULAR.filter(c => c !== cur && perUsd(c)).slice(0, 10)
      .map(c => `<button class="fx-row" data-fx="${c}"><span><b>1 ${c}</b> <small>${esc(curName(c))}</small></span><span>${money(k / perUsd(c), cur)}</span></button>`).join('');
    const when = d.fx_time ? new Date(d.fx_time * 1000).toLocaleDateString('en', { day: 'numeric', month: 'short' }) : '';
    const mt = d.metal_time ? new Date(d.metal_time) : null, old = mt && Date.now() - mt > 72 * 3600e3; // markets rest at weekends
    const gw = mt ? mt.toLocaleTimeString('en', { hour: 'numeric', minute: '2-digit' }) : '';
    $('#rates-note').textContent = `Gold and silver: ${old ? `last saved price, ${mt.toLocaleDateString('en', { day: 'numeric', month: 'short' })}. Connect to the internet and refresh` : `live world price${gw ? ' at ' + gw : ''}`}. Currencies: updated ${when || 'daily'}. Shop prices in your city can be a little higher.`;
  }
  function convertFx() {
    const amt = parseFloat(String($('#fx-amt').value).replace(/,/g, ''));
    const a = perUsd(rt.from), b = perUsd(rt.to);
    $('#fx-out').innerHTML = isFinite(amt) && a && b
      ? `<span>${money(amt, rt.from)} =</span><b>${money(amt / a * b, rt.to)}</b><small>1 ${rt.from} = ${money(b / a, rt.to, 4)}</small>` : '';
  }
  async function loadRates(fresh) {
    const btn = $('#rates-refresh');
    btn.classList.add('spinning');
    try { rt.data = await load(fresh); renderRates(); }
    catch (e) { if (!rt.data) $('#metal-grid').innerHTML = `<p class="help">${esc(e.message)}</p>`; else toast(e.message, true); }
    finally { btn.classList.remove('spinning'); }
  }
  $('#rates-refresh').onclick = () => loadRates(true);
  $('#rates-cur').onchange = e => { rt.cur = e.target.value; store.set('ratesCur', rt.cur); renderRates(); };
  $('#fx-from').onchange = e => { rt.from = e.target.value; store.set('fxFrom', rt.from); convertFx(); };
  $('#fx-to').onchange = e => { rt.to = e.target.value; store.set('fxTo', rt.to); convertFx(); };
  $('#fx-amt').oninput = convertFx;
  $('#fx-swap').onclick = () => { [rt.from, rt.to] = [rt.to, rt.from]; store.set('fxFrom', rt.from); store.set('fxTo', rt.to); renderRates(); };
  $('#fx-list').onclick = e => { const b = e.target.closest('[data-fx]'); if (!b) return; rt.from = b.dataset.fx; rt.to = rt.cur; renderRates(); $('#fx-amt').focus(); };
  let ratesT = null;
  new MutationObserver(() => {  // load when Explore opens; refresh gold every 2 minutes while it is open
    const open = !view.classList.contains('hidden');
    if (open && !ratesT) { loadRates(); ratesT = setInterval(() => !document.hidden && loadRates(), 120000); }
    if (!open && ratesT) { clearInterval(ratesT); ratesT = null; }
  }).observe(view, { attributes: true, attributeFilter: ['class'] });
}
