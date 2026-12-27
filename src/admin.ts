import { errText } from '../core/i18n';

/** The operator's page (/admin). The server answers "not found" to everybody else; this page only draws what it is given. */
const el = () => document.getElementById('lists') as HTMLElement;
const esc = (s: unknown) => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));
const get = async <T>(path: string): Promise<T> => { const r = await fetch(path); if (!r.ok) throw new Error(((await r.json().catch(() => ({}))) as any).error ?? String(r.status)); return r.json(); };
const when = (ms: number) => new Date(ms).toISOString().replace('T', ' ').slice(0, 16) + ' UTC';
const mb = (n: number) => (n / 1048576).toFixed(1) + ' MB';
const fileLink = (f: string) => `<a href="https://commons.wikimedia.org/wiki/File:${encodeURIComponent(f.replace(/ /g, '_'))}" target="_blank" rel="noopener">${esc(f)}</a>`;
const itemLink = (q: string) => `<a href="https://www.wikidata.org/wiki/${encodeURIComponent(q)}" target="_blank" rel="noopener">${esc(q)}</a>`;

type Day = { day: string; visits: number; active: number; views: number; uploads: number; links: number };
type Summary = { days: Day[]; pages: { page: string; n: number; phones: number }[]; referrers: { host: string; n: number }[]; totals: { accounts: number; campaigns: number; uploads: number; links: number; uploads24h: number; dbBytes: number } };
type Account = { user: string; lastSeen: string | null; uploads: number; links: number; campaigns: number; blocked: boolean; blockedByConfig: boolean };

const RANGES: [number, string][] = [[30, '30 days'], [90, '90 days'], [400, 'All (up to 400 days)']];

export async function openAdmin(range = 30) {
  const e = el();
  e.hidden = false;
  e.innerHTML = '<div class="ed-wrap"><h2>Admin</h2><div class="hint">…</div></div>';
  let s: Summary;
  try { s = await get<Summary>(`/api/admin/summary?days=${range}`); } catch (err) { e.querySelector('.hint')!.textContent = errText(err); return; }
  const max = (k: keyof Day) => Math.max(1, ...s.days.map(d => d[k] as number));
  const spark = (k: keyof Day, label: string) => {
    const m = max(k);
    return `<div class="adm-spark"><b>${label}</b><span class="bars" role="img" aria-label="${esc(label)}">${s.days.map(d => `<i style="height:${Math.round(((d[k] as number) / m) * 100)}%" title="${d.day}: ${d[k]}"></i>`).join('')}</span><small>${s.days.reduce((a, d) => a + (d[k] as number), 0)} in ${range === 400 ? 'all' : range} days</small></div>`;
  };
  const T = s.totals, rangeName = range === 400 ? 'all stored days' : range + ' days';
  e.innerHTML = `<div class="ed-wrap adm"><h2>Admin</h2>
    <p class="lead">Counts come from this server only. Visits are daily totals; visitors who are not logged in cannot be told apart.</p>
    <div class="adm-totals">
      <div><b>${T.accounts}</b> accounts seen</div><div><b>${T.campaigns}</b> campaigns</div><div><b>${T.uploads}</b> uploads <small>(${T.uploads24h} in 24 h)</small></div>
      <div><b>${T.links}</b> photos linked</div><div><b>${mb(T.dbBytes)}</b> database</div>
    </div>
    <div class="adm-range" role="group" aria-label="Time range">${RANGES.map(([d, l]) => `<button type="button" class="chip${d === range ? ' on' : ''}" data-range="${d}">${l}</button>`).join('')}</div>
    <div class="adm-sparks">${spark('visits', 'App opens')}${spark('active', 'Active accounts')}${spark('views', 'Campaign views')}${spark('uploads', 'Uploads')}${spark('links', 'Linked photos')}</div>
    ${s.pages.length ? `<div class="adm-scroll"><table><thead><tr><th>Opened on (${rangeName})</th><th>Times</th><th>of them on phones</th></tr></thead><tbody>${s.pages.map(p => `<tr><td>${esc(p.page)}</td><td>${p.n}</td><td>${Math.round((p.phones / p.n) * 100)}%</td></tr>`).join('')}</tbody></table></div>` : ''}
    ${s.referrers.length ? `<div class="adm-scroll"><table><thead><tr><th>Visitors came from (${rangeName})</th><th>Times</th></tr></thead><tbody>${s.referrers.map(r => `<tr><td>${esc(r.host)}</td><td>${r.n}</td></tr>`).join('')}</tbody></table></div>` : '<p class="hint">No visits from other websites yet.</p>'}
    <div class="adm-tabs" role="tablist"><button type="button" class="chip on" data-tab="uploads">Uploads</button><button type="button" class="chip" data-tab="links">Links</button><button type="button" class="chip" data-tab="accounts">Accounts</button></div>
    <div class="adm-filter"><input id="adm-user" type="search" placeholder="Filter by account" maxlength="100" aria-label="Filter by account"> <a id="adm-csv" class="btn alt" href="/api/admin/export/uploads.csv">CSV</a></div>
    <div id="adm-body" class="adm-body" aria-live="polite"></div><div class="spacer"></div></div>`;
  e.querySelectorAll<HTMLElement>('[data-range]').forEach(b => b.addEventListener('click', () => void openAdmin(Number(b.dataset.range))));
  const body = e.querySelector<HTMLElement>('#adm-body')!, userIn = e.querySelector<HTMLInputElement>('#adm-user')!, csv = e.querySelector<HTMLAnchorElement>('#adm-csv')!;
  let tab: 'uploads' | 'links' | 'accounts' = 'uploads';

  const table = (head: string[], rows: string[][]) => rows.length
    ? `<div class="adm-scroll"><table><thead><tr>${head.map(h => `<th>${h}</th>`).join('')}</tr></thead><tbody>${rows.map(r => `<tr>${r.map(c => `<td>${c}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`
    : '<p class="hint">Nothing yet.</p>';

  async function show() {
    csv.hidden = tab === 'accounts';
    if (tab !== 'accounts') csv.href = `/api/admin/export/${tab}.csv`;
    e.querySelectorAll<HTMLElement>('.adm-tabs .chip').forEach(b => b.classList.toggle('on', b.dataset.tab === tab));
    const u = userIn.value.trim();
    try {
      if (tab === 'uploads') {
        const rows = await get<{ user: string; at: number; filename: string; qid: string }[]>(`/api/admin/uploads?limit=200${u ? '&user=' + encodeURIComponent(u) : ''}`);
        body.innerHTML = table(['Time', 'Account', 'File', 'Item'], rows.map(r => [when(r.at), esc(r.user), fileLink(r.filename), itemLink(r.qid)]));
      } else if (tab === 'links') {
        const rows = await get<{ user: string; at: number; filename: string; qid: string; existing: number }[]>(`/api/admin/links?limit=200${u ? '&user=' + encodeURIComponent(u) : ''}`);
        body.innerHTML = table(['Time', 'Account', 'File', 'Item', 'Kind'], rows.map(r => [when(r.at), esc(r.user), fileLink(r.filename), itemLink(r.qid), r.existing ? 'existing Commons photo' : 'own upload']));
      } else {
        const all = await get<Account[]>('/api/admin/accounts');
        const rows = all.filter(a => !u || a.user.includes(u.toLowerCase().replace(/_/g, ' ')));
        body.innerHTML = table(['Account', 'Last seen', 'Uploads', 'Links', 'Campaigns', 'Status'], rows.map(a => [
          esc(a.user), esc(a.lastSeen ?? ''), String(a.uploads), String(a.links), String(a.campaigns),
          a.blockedByConfig ? 'blocked (BLOCKED_USERS)' : `<button type="button" class="btn alt adm-block" data-user="${esc(a.user)}" data-blocked="${a.blocked ? '0' : '1'}">${a.blocked ? 'Unblock' : 'Block'}</button>${a.blocked ? ' <b>blocked</b>' : ''}`,
        ]));
      }
    } catch (err) { body.innerHTML = `<p class="hint">${esc(errText(err))}</p>`; }
  }
  e.querySelectorAll<HTMLElement>('.adm-tabs .chip').forEach(b => b.addEventListener('click', () => { tab = b.dataset.tab as typeof tab; void show(); }));
  let timer = 0;
  userIn.addEventListener('input', () => { clearTimeout(timer); timer = window.setTimeout(() => void show(), 300); });
  body.addEventListener('click', async ev => {
    const btn = (ev.target as HTMLElement).closest<HTMLButtonElement>('.adm-block');
    if (!btn) return;
    const blocked = btn.dataset.blocked === '1';
    if (blocked && !confirm(`Block ${btn.dataset.user}? They can no longer upload, link photos or create campaigns.`)) return;
    btn.disabled = true;
    const r = await fetch('/api/admin/block', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ user: btn.dataset.user, blocked }) });
    if (!r.ok) alert(((await r.json().catch(() => ({}))) as any).error ?? 'Failed');
    void show();
  });
  void show();
}
