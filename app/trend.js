// Trending videos: the countries, and one video in a list. Used by the app and by the website.
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const clock = s => { s = Math.round(s); const h = Math.floor(s / 3600), m = String(Math.floor(s % 3600 / 60)), x = String(s % 60).padStart(2, '0'); return h ? `${h}:${m.padStart(2, '0')}:${x}` : `${m}:${x}`; };
export const COUNTRIES = 'PK IN BD AE SA QA KW OM BH TR EG AF LK NP ID MY PH TH VN US GB CA AU NZ IE DE FR ES IT NL SE NO PL RU UA BR MX AR CO NG KE ZA MA DZ JP KR SG HK TW'.split(' ');
const TZ_COUNTRY = { Karachi: 'PK', Kolkata: 'IN', Calcutta: 'IN', Dhaka: 'BD', Dubai: 'AE', Riyadh: 'SA', Qatar: 'QA', Kuwait: 'KW', Muscat: 'OM', Bahrain: 'BH', Istanbul: 'TR', Cairo: 'EG', Kabul: 'AF', Colombo: 'LK', Kathmandu: 'NP', Jakarta: 'ID', Kuala_Lumpur: 'MY', Manila: 'PH', Bangkok: 'TH', London: 'GB', Lagos: 'NG', Nairobi: 'KE', Johannesburg: 'ZA', Tokyo: 'JP', Seoul: 'KR', Singapore: 'SG' };
export const regionName = (() => { try { const d = new Intl.DisplayNames(['en'], { type: 'region' }); return c => d.of(c) || c; } catch { return c => c; } })();
export function guessCountry() {
  const tz = (Intl.DateTimeFormat().resolvedOptions().timeZone || '').split('/').pop();
  const lang = ((navigator.language || '').split('-')[1] || '').toUpperCase();
  return [TZ_COUNTRY[tz], lang].find(c => c && COUNTRIES.includes(c)) || 'US';
}
export const countryOptions = () => COUNTRIES.map(c => [c, regionName(c)]).sort((a, b) => a[1].localeCompare(b[1])).map(([c, n]) => `<option value="${c}">${esc(n)}</option>`).join('');
// Where a list comes from, in words
export const trendNote = (r, where) => ({
  official: `YouTube's own trending list for ${where}`,
  chart: `YouTube's official daily chart for ${where}`,
  today: r.chart ? `Today in ${where}: YouTube's official music chart and what people search for on Google` : `Today in ${where}: what people search for on Google, and the most viewed videos of the last 7 days`,
}[r.source] || `Most viewed videos of the last 7 days in ${where}`);
const fmtViews = n => n == null ? '' : n >= 1e9 ? (n / 1e9).toFixed(1) + 'B views' : n >= 1e6 ? (n / 1e6).toFixed(1) + 'M views' : n >= 1e3 ? Math.round(n / 1e3) + 'K views' : n + ' views';
export function videoCard(r) {
  const meta = [r.channel && `<bdi>${esc(r.channel)}</bdi>`, fmtViews(r.views)].filter(Boolean).join(" · ");
  return `<div class="res"><div class="res-thumb">${r.thumbnail ? `<img src="${esc(r.thumbnail)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : ''}${r.duration ? `<span>${clock(r.duration)}</span>` : ''}</div>
    <div class="res-body">${r.why ? `<div class="res-why">${esc(r.why)}</div>` : ''}<div class="res-title" dir="auto">${esc(r.title)}</div><div class="res-meta">${meta}</div>
    <div class="res-act"><button class="btn sm primary" data-get="video" data-url="${esc(r.url)}"><svg class="i"><use href="#i-video"/></svg>Video</button><button class="btn sm" data-get="audio" data-url="${esc(r.url)}"><svg class="i"><use href="#i-music"/></svg>MP3</button></div></div></div>`;
}
