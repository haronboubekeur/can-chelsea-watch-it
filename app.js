import { CONFIG, getSettings, saveSettings, apiFetch, fetchTmdbSearch, fetchDtddCheck } from './api.js';
import { pickRecommendations } from './recommender.js';

const STORAGE_KEY = 'ccwi_v3_state';
const SNAPSHOTS_KEY = 'ccwi_v3_snapshots';

const DEFAULT_STATE = {
  films: [
    {
      tmdb_id: 129, media_type: 'movie', title: 'Spirited Away', year: 2001, runtime: 125,
      genres: ['Animation', 'Fantasy'], safety_status: 'safe',
      dtdd_summary: 'Checked: no animal harm concerns reported.',
      skip_timestamps: []
    },
    {
      tmdb_id: 8392, media_type: 'movie', title: 'My Neighbor Totoro', year: 1988, runtime: 86,
      genres: ['Animation', 'Family'], safety_status: 'safe',
      dtdd_summary: 'Cozy watch, no animal harm.',
      skip_timestamps: []
    }
  ],
  watchlist: [
    { tmdb_id: 8392, priority: 2, added_by: 'Chelsea', notes: 'Short cozy movie' },
    { tmdb_id: 129, priority: 1, added_by: 'Haron', notes: 'Classic pick' }
  ],
  diary_entries: [],
  lists: [
    { id: 1, name: 'Cozy Night Favorites', description: 'Safe comfort watches', is_ranked: 1, items: [8392, 129] }
  ],
  activity_log: [],
  resume_state: {},
};

const SERVERS = [
  { id: 'vidfast', name: 'VidFast', build: (id, type, s, e) => type === 'tv' ? `https://vidfast.pro/tv/${id}/${s}/${e}` : `https://vidfast.pro/movie/${id}` },
  { id: 'vidsrc', name: 'VidSrc', build: (id, type, s, e) => type === 'tv' ? `https://vidsrc.xyz/embed/tv/${id}/${s}/${e}` : `https://vidsrc.xyz/embed/movie/${id}` },
  { id: 'embedsu', name: 'EmbedSU', build: (id, type, s, e) => type === 'tv' ? `https://embed.su/embed/tv/${id}/${s}/${e}` : `https://embed.su/embed/movie/${id}` },
];

let savedState = loadState();
let draftState = structuredClone(savedState);
let dirty = false;
let ewmaScores = JSON.parse(localStorage.getItem('ccwi_v3_ewma') || '{"vidfast":1.0,"vidsrc":0.8,"embedsu":0.7}');
let circuitBreaker = {}; // serverId -> fail count this session
let activePlayer = null; // { tmdb_id, season, episode, customUrl, serverId }

function loadState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? JSON.parse(raw) : structuredClone(DEFAULT_STATE);
  } catch {
    return structuredClone(DEFAULT_STATE);
  }
}

function pushSnapshot(state) {
  const snaps = JSON.parse(localStorage.getItem(SNAPSHOTS_KEY) || '[]');
  snaps.unshift({ ts: new Date().toISOString(), state });
  localStorage.setItem(SNAPSHOTS_KEY, JSON.stringify(snaps.slice(0, 5)));
}

function markDirty(summary) {
  dirty = true;
  if (summary) {
    draftState.activity_log.unshift({
      actor: getSettings().actor || 'Chelsea',
      summary,
      created_at: new Date().toISOString(),
    });
  }
  updateSaveButton();
}

function updateSaveButton() {
  const btn = document.getElementById('saveDraftBtn');
  if (btn) btn.textContent = dirty ? 'Save*' : 'Saved';
}

async function commitSave() {
  pushSnapshot(savedState);
  savedState = structuredClone(draftState);
  localStorage.setItem(STORAGE_KEY, JSON.stringify(savedState));
  dirty = false;
  updateSaveButton();

  const s = getSettings();
  if (s.autoSync && s.apiUrl) {
    try {
      await apiFetch('/health');
    } catch (e) {
      alert(`Saved locally, D1 sync check failed: ${e.message}`);
    }
  }
  render();
}

window.addEventListener('beforeunload', (e) => {
  if (dirty) {
    e.preventDefault();
    e.returnValue = '';
  }
});

function computeDiffSummary() {
  const lines = [];
  if (draftState.watchlist.length !== savedState.watchlist.length)
    lines.push(`Watchlist: ${savedState.watchlist.length} -> ${draftState.watchlist.length}`);
  if (draftState.diary_entries.length !== savedState.diary_entries.length)
    lines.push(`Diary entries: ${savedState.diary_entries.length} -> ${draftState.diary_entries.length}`);
  if (draftState.lists.length !== savedState.lists.length)
    lines.push(`Lists: ${savedState.lists.length} -> ${draftState.lists.length}`);
  return lines.length ? lines.join('\n') : 'Minor/in-place changes pending save.';
}

function rankedServers() {
  return [...SERVERS]
    .filter(s => (circuitBreaker[s.id] || 0) < 2)
    .sort((a, b) => (ewmaScores[b.id] || 0.5) - (ewmaScores[a.id] || 0.5));
}

function recordServerResult(serverId, ok) {
  const prev = ewmaScores[serverId] ?? 0.7;
  ewmaScores[serverId] = +(0.7 * prev + 0.3 * (ok ? 1 : 0)).toFixed(3);
  localStorage.setItem('ccwi_v3_ewma', JSON.stringify(ewmaScores));
  if (!ok) circuitBreaker[serverId] = (circuitBreaker[serverId] || 0) + 1;
}

function filmById(id) {
  return draftState.films.find(f => Number(f.tmdb_id) === Number(id));
}

function renderPlayerCard(app) {
  if (!activePlayer) return;
  const f = filmById(activePlayer.tmdb_id) || { title: `#${activePlayer.tmdb_id}`, media_type: 'movie', skip_timestamps: [] };
  const servers = rankedServers();
  const chosen = servers.find(s => s.id === activePlayer.serverId) || servers[0] || SERVERS[0];
  const url = activePlayer.customUrl || chosen.build(f.tmdb_id, f.media_type, activePlayer.season || 1, activePlayer.episode || 1);

  const card = document.createElement('section');
  card.className = 'card';
  card.innerHTML = `
    <div class="row" style="justify-content:space-between;">
      <strong>Now Playing: ${f.title}</strong>
      <div class="row">
        <select id="serverSelect">${SERVERS.map(s => `<option value="${s.id}" ${s.id === chosen.id ? 'selected' : ''}>${s.name} (EWMA ${ewmaScores[s.id] ?? 0.7})</option>`).join('')}</select>
        <button id="markBadBtn" class="ghost">Fail Server</button>
        <button id="openExtBtn" class="ghost">Open Tab</button>
        <button id="copyUrlBtn" class="ghost">Copy URL</button>
        <button id="closePlayerBtn">Close</button>
      </div>
    </div>
    <div class="row" style="margin:8px 0;">
      <input id="watchSiteInput" placeholder="Custom embed URL override..." value="${activePlayer.customUrl || ''}" style="flex:1;min-width:220px;" />
      <button id="applyCustomUrlBtn" class="ghost">Use Override</button>
    </div>
    <iframe class="player-frame" src="${url}" allowfullscreen referrerpolicy="no-referrer"></iframe>
    <div style="margin-top:10px;">
      <strong>DTDD Skip Sheet:</strong>
      ${(f.skip_timestamps || []).length ? f.skip_timestamps.map(t => `<span class="badge caution">${t}</span>`).join(' ') : '<span class="muted">No skip timestamps logged for this title.</span>'}
    </div>
  `;
  app.prepend(card);
  card.querySelector('#serverSelect').onchange = (e) => { activePlayer.serverId = e.target.value; activePlayer.customUrl = ''; render(); };
  card.querySelector('#markBadBtn').onclick = () => { recordServerResult(chosen.id, false); activePlayer.serverId = rankedServers()[0]?.id || 'vidfast'; render(); };
  card.querySelector('#openExtBtn').onclick = () => window.open(url, '_blank', 'noopener');
  card.querySelector('#copyUrlBtn').onclick = () => navigator.clipboard?.writeText(url);
  card.querySelector('#closePlayerBtn').onclick = () => { activePlayer = null; render(); };
  card.querySelector('#applyCustomUrlBtn').onclick = () => { activePlayer.customUrl = card.querySelector('#watchSiteInput').value.trim(); render(); };
}

function renderWatchlist(app) {
  app.innerHTML = `
    <section class="card">
      <div class="row" style="justify-content:space-between;">
        <h2 style="margin:0;">Watchlist</h2>
        <div class="row">
          <label><input type="checkbox" id="fltSafe" /> Safe Only</label>
          <label><input type="checkbox" id="flt95" /> ≤95m</label>
          <label><input type="checkbox" id="fltUnvetted" /> Unvetted</label>
          <select id="sortWatch">
            <option value="priority">Priority</option>
            <option value="runtime">Shortest</option>
            <option value="title">Title</option>
          </select>
          <button id="shuffleBtn" class="ghost">Shuffle</button>
        </div>
      </div>
      <div class="row" style="margin-top:12px;">
        <input id="searchInput" placeholder="Search TMDB / add movie..." style="flex:1;min-width:200px;" />
        <button id="searchBtn" class="primary">Search</button>
        <button id="dtddBtn" class="ghost">Check DTDD</button>
      </div>
      <div id="searchOut" class="muted" style="margin-top:8px;"></div>
    </section>
    <div class="grid" id="watchGrid"></div>
  `;

  const draw = (shuffle = false) => {
    const safe = app.querySelector('#fltSafe').checked;
    const short = app.querySelector('#flt95').checked;
    const unvetted = app.querySelector('#fltUnvetted').checked;
    const sort = app.querySelector('#sortWatch').value;

    let items = draftState.watchlist.map(w => ({ ...w, film: filmById(w.tmdb_id) })).filter(x => x.film);
    if (safe) items = items.filter(x => x.film.safety_status === 'safe');
    if (short) items = items.filter(x => (x.film.runtime || 999) <= 95);
    if (unvetted) items = items.filter(x => x.film.safety_status === 'unvetted');
    if (shuffle) items.sort(() => Math.random() - 0.5);
    else if (sort === 'runtime') items.sort((a, b) => (a.film.runtime || 999) - (b.film.runtime || 999));
    else if (sort === 'title') items.sort((a, b) => a.film.title.localeCompare(b.film.title));
    else items.sort((a, b) => (b.priority || 0) - (a.priority || 0));

    const grid = app.querySelector('#watchGrid');
    grid.innerHTML = items.map(x => `
      <article class="card" style="margin:0;">
        <div class="row" style="justify-content:space-between;">
          <strong>${x.film.title}</strong>
          <span class="badge ${x.film.safety_status}">${x.film.safety_status}</span>
        </div>
        <div class="muted">${x.film.year || ''} • ${x.film.runtime ? x.film.runtime + 'm' : '?'}</div>
        <p class="muted" style="margin:8px 0;">${x.film.dtdd_summary || x.notes || ''}</p>
        <div class="row">
          <button class="primary" data-play="${x.film.tmdb_id}">Watch</button>
          <button class="ghost" data-log="${x.film.tmdb_id}">Log</button>
        </div>
      </article>
    `).join('') || '<p class="muted">No watchlist titles match these filters.</p>';

    grid.querySelectorAll('[data-play]').forEach(b => b.onclick = () => {
      activePlayer = { tmdb_id: Number(b.dataset.play), season: 1, episode: 1, serverId: rankedServers()[0]?.id || 'vidfast', customUrl: '' };
      render();
    });
    grid.querySelectorAll('[data-log]').forEach(b => b.onclick = () => {
      const id = Number(b.dataset.log);
      const already = draftState.diary_entries.some(d => Number(d.tmdb_id) === id);
      draftState.diary_entries.unshift({
        id: Date.now(), tmdb_id: id, watched_date: new Date().toISOString().slice(0, 10),
        is_rewatch: already, rating_chelsea: 4.5, rating_haron: 4.0,
        liked_chelsea: true, liked_haron: false, tags: [], review: '', contains_spoilers: false
      });
      markDirty(`Logged ${filmById(id)?.title || id}${already ? ' (rewatch)' : ''}`);
      location.hash = '#/diary';
    });
  };

  ['fltSafe', 'flt95', 'fltUnvetted', 'sortWatch'].forEach(id => app.querySelector('#' + id).onchange = () => draw(false));
  app.querySelector('#shuffleBtn').onclick = () => draw(true);
  app.querySelector('#searchBtn').onclick = async () => {
    const q = app.querySelector('#searchInput').value.trim();
    if (!q) return;
    const out = app.querySelector('#searchOut');
    out.textContent = 'Searching TMDB proxy...';
    try {
      const data = await fetchTmdbSearch(q);
      const top = (data.results || []).slice(0, 5);
      out.innerHTML = top.map(r => `<button class="ghost" style="margin:4px 4px 0 0;" data-add='${JSON.stringify({ tmdb_id: r.id, title: r.title || r.name, media_type: r.media_type || 'movie', year: (r.release_date || r.first_air_date || '').slice(0,4) }).replace(/'/g, '')}'>+ ${r.title || r.name}</button>`).join('');
      out.querySelectorAll('[data-add]').forEach(btn => btn.onclick = () => {
        const item = JSON.parse(btn.dataset.add);
        if (!filmById(item.tmdb_id)) draftState.films.push({ ...item, runtime: 95, genres: [], safety_status: 'unvetted', dtdd_summary: '' });
        if (!draftState.watchlist.some(w => Number(w.tmdb_id) === Number(item.tmdb_id)))
          draftState.watchlist.unshift({ tmdb_id: item.tmdb_id, priority: 1, added_by: getSettings().actor || 'Chelsea', notes: '' });
        markDirty(`Added ${item.title} to watchlist`);
        draw(false);
      });
    } catch (e) {
      out.textContent = e.message;
    }
  };
  app.querySelector('#dtddBtn').onclick = async () => {
    const q = app.querySelector('#searchInput').value.trim();
    if (!q) return;
    const out = app.querySelector('#searchOut');
    out.textContent = 'Checking DTDD proxy...';
    try {
      const data = await fetchDtddCheck(q);
      out.textContent = `DTDD check complete for "${q}" (${Object.keys(data || {}).length} fields returned).`;
    } catch (e) {
      out.textContent = e.message;
    }
  };
  draw(false);
}

function renderDiary(app) {
  const groups = {};
  draftState.diary_entries.forEach(e => {
    const ym = (e.watched_date || '').slice(0, 7) || 'Undated';
    (groups[ym] = groups[ym] || []).push(e);
  });
  app.innerHTML = `<section class="card"><h2 style="margin:0;">Diary</h2><p class="muted">Grouped by month • dual 0.5–5.0 ratings • hearts • tags • spoiler-gated reviews</p></section>` +
    (Object.keys(groups).length ? Object.entries(groups).map(([ym, entries]) => `
      <section class="card">
        <h3 style="margin-top:0;">${ym}</h3>
        ${entries.map(e => {
          const f = filmById(e.tmdb_id);
          return `<div style="padding:10px 0;border-top:1px solid var(--border);">
            <div class="row" style="justify-content:space-between;">
              <strong>${f ? f.title : '#' + e.tmdb_id} ${e.is_rewatch ? '<span class="badge">Rewatch</span>' : ''}</strong>
              <span class="muted">${e.watched_date}</span>
            </div>
            <div class="row muted" style="margin-top:4px;">
              <span>Chelsea: ${e.rating_chelsea ?? '—'}/5 ${e.liked_chelsea ? '💖' : ''}</span>
              <span>Haron: ${e.rating_haron ?? '—'}/5 ${e.liked_haron ? '❤️' : ''}</span>
            </div>
            ${e.review ? (e.contains_spoilers ? `<details class="spoiler-box" style="margin-top:6px;"><summary>Spoiler review (click to reveal)</summary>${e.review}</details>` : `<p>${e.review}</p>`) : ''}
          </div>`;
        }).join('')}
      </section>
    `).join('') : '<section class="card"><p class="muted">No diary entries yet. Log something from the Watchlist.</p></section>');
}

function renderLists(app) {
  app.innerHTML = draftState.lists.map((l, li) => `
    <section class="card">
      <div class="row" style="justify-content:space-between;">
        <h3 style="margin:0;">${l.name} ${l.is_ranked ? '<span class="badge">Ranked</span>' : ''}</h3>
        <span class="muted">${l.description || ''}</span>
      </div>
      <ol style="padding-left:20px;">
        ${(l.items || []).map((id, idx) => `
          <li style="margin:6px 0;">
            ${filmById(id)?.title || '#' + id}
            ${l.is_ranked ? `<button class="ghost" data-move="${li}:${idx}:-1">↑</button> <button class="ghost" data-move="${li}:${idx}:1">↓</button>` : ''}
          </li>
        `).join('')}
      </ol>
    </section>
  `).join('');
  app.querySelectorAll('[data-move]').forEach(btn => btn.onclick = () => {
    const [li, idx, delta] = btn.dataset.move.split(':').map(Number);
    const items = draftState.lists[li].items;
    const next = idx + delta;
    if (next < 0 || next >= items.length) return;
    [items[idx], items[next]] = [items[next], items[idx]];
    markDirty(`Reordered "${draftState.lists[li].name}"`);
    render();
  });
}

function renderActivity(app) {
  app.innerHTML = `<section class="card"><h2 style="margin-top:0;">Activity</h2>
    ${draftState.activity_log.length ? draftState.activity_log.map(a => `<div style="padding:6px 0;border-top:1px solid var(--border);"><strong>${a.actor}</strong>: ${a.summary} <span class="muted">(${a.created_at})</span></div>`).join('') : '<p class="muted">No recent activity yet.</p>'}
  </section>`;
}

function renderStats(app) {
  const entries = draftState.diary_entries;
  const avg = (arr) => arr.length ? (arr.reduce((a, b) => a + b, 0) / arr.length).toFixed(2) : '—';
  const cRatings = entries.map(e => e.rating_chelsea).filter(n => typeof n === 'number');
  const hRatings = entries.map(e => e.rating_haron).filter(n => typeof n === 'number');
  app.innerHTML = `<section class="card"><h2 style="margin-top:0;">Stats</h2>
    <div class="row">
      <div class="card" style="flex:1;"><strong>Watchlist</strong><div>${draftState.watchlist.length}</div></div>
      <div class="card" style="flex:1;"><strong>Logged</strong><div>${entries.length}</div></div>
      <div class="card" style="flex:1;"><strong>Chelsea Avg</strong><div>${avg(cRatings)}</div></div>
      <div class="card" style="flex:1;"><strong>Haron Avg</strong><div>${avg(hRatings)}</div></div>
    </div>
  </section>`;
}

function renderCompare(app) {
  const shared = draftState.diary_entries.filter(e => e.rating_chelsea != null && e.rating_haron != null);
  app.innerHTML = `<section class="card"><h2 style="margin-top:0;">Compare Ratings</h2>
    ${shared.length ? shared.map(e => `<div class="row" style="justify-content:space-between;padding:6px 0;border-top:1px solid var(--border);">
      <strong>${filmById(e.tmdb_id)?.title || '#' + e.tmdb_id}</strong>
      <span>Chelsea ${e.rating_chelsea} vs Haron ${e.rating_haron} (Δ ${(e.rating_chelsea - e.rating_haron).toFixed(1)})</span>
    </div>`).join('') : '<p class="muted">No dual-rated entries yet.</p>'}
  </section>`;
}

function renderPick(app) {
  const picks = pickRecommendations(draftState, { safeOnly: true, maxRuntime: 130 });
  app.innerHTML = `<section class="card"><h2 style="margin-top:0;">Deterministic Pick</h2>
    <p class="muted">Rules-based order: safe status → priority → shortest runtime.</p>
    ${picks.map((p, i) => `<div class="row" style="justify-content:space-between;padding:8px 0;border-top:1px solid var(--border);">
      <span><strong>#${i + 1} ${p.title}</strong> (${p.runtime || '?'}m)</span>
      <button class="primary" data-pick-play="${p.tmdb_id}">Watch</button>
    </div>`).join('') || '<p class="muted">No safe unwatched titles in watchlist.</p>'}
  </section>`;
  app.querySelectorAll('[data-pick-play]').forEach(b => b.onclick = () => {
    activePlayer = { tmdb_id: Number(b.dataset.pickPlay), season: 1, episode: 1, serverId: rankedServers()[0]?.id || 'vidfast', customUrl: '' };
    render();
  });
}

function renderSettings(app) {
  const s = getSettings();
  const snaps = JSON.parse(localStorage.getItem(SNAPSHOTS_KEY) || '[]');
  app.innerHTML = `
    <section class="card">
      <h2 style="margin-top:0;">Settings & Sync</h2>
      <div class="row" style="margin-bottom:8px;">
        <input id="apiUrlInput" placeholder="https://ccwi-api.<subdomain>.workers.dev" value="${s.apiUrl || ''}" style="flex:1;min-width:260px;" />
        <input id="apiTokenInput" placeholder="Optional X-CCWI-Token" value="${s.apiToken || ''}" />
        <label><input type="checkbox" id="autoSyncChk" ${s.autoSync ? 'checked' : ''} /> Auto-sync D1</label>
        <button id="saveSetBtn" class="primary">Save Settings</button>
      </div>
      <div class="muted">Proxies wired: ${CONFIG.TMDB_PROXY} • ${CONFIG.DTDD_PROXY}</div>
    </section>
    <section class="card">
      <h3 style="margin-top:0;">Draft Diff Preview</h3>
      <pre class="diff-box">${computeDiffSummary()}</pre>
      <div class="row" style="margin-top:10px;">
        <button id="exportJsonBtn" class="ghost">Export JSON</button>
        <input type="file" id="importJsonInput" accept=".json" />
      </div>
    </section>
    <section class="card">
      <h3 style="margin-top:0;">Rolling Snapshots (${snaps.length}/5)</h3>
      ${snaps.map((sn, i) => `<div class="row" style="justify-content:space-between;padding:4px 0;">
        <span class="muted">${sn.ts}</span>
        <button class="ghost" data-restore="${i}">Restore</button>
      </div>`).join('') || '<p class="muted">No snapshots saved yet.</p>'}
    </section>
  `;
  app.querySelector('#saveSetBtn').onclick = () => {
    saveSettings({
      ...getSettings(),
      apiUrl: app.querySelector('#apiUrlInput').value.trim(),
      apiToken: app.querySelector('#apiTokenInput').value.trim(),
      autoSync: app.querySelector('#autoSyncChk').checked,
    });
    alert('Settings saved.');
  };
  app.querySelector('#exportJsonBtn').onclick = () => {
    const blob = new Blob([JSON.stringify(draftState, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'ccwi-v3-backup.json';
    a.click();
  };
  app.querySelector('#importJsonInput').onchange = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    draftState = JSON.parse(await file.text());
    markDirty('Imported JSON backup');
    render();
  };
  app.querySelectorAll('[data-restore]').forEach(b => b.onclick = () => {
    const idx = Number(b.dataset.restore);
    draftState = structuredClone(snaps[idx].state);
    markDirty(`Restored snapshot ${snaps[idx].ts}`);
    render();
  });
}

function render() {
  const hash = location.hash || '#/watchlist';
  document.querySelectorAll('#mainNav a').forEach(a => a.classList.toggle('active', a.getAttribute('href') === hash));
  const app = document.getElementById('app');
  app.innerHTML = '';
  if (hash === '#/diary') renderDiary(app);
  else if (hash === '#/lists') renderLists(app);
  else if (hash === '#/activity') renderActivity(app);
  else if (hash === '#/stats') renderStats(app);
  else if (hash === '#/compare') renderCompare(app);
  else if (hash === '#/pick') renderPick(app);
  else if (hash === '#/settings') renderSettings(app);
  else renderWatchlist(app);
  renderPlayerCard(app);
}

// Init controls
const initSettings = getSettings();
const actorSel = document.getElementById('actorSelect');
actorSel.value = initSettings.actor || 'Chelsea';
actorSel.onchange = () => saveSettings({ ...getSettings(), actor: actorSel.value });

if (initSettings.nightPink) document.body.classList.add('night-pink');
document.getElementById('nightPinkBtn').onclick = () => {
  const on = document.body.classList.toggle('night-pink');
  saveSettings({ ...getSettings(), nightPink: on });
};
document.getElementById('saveDraftBtn').onclick = commitSave;
window.addEventListener('hashchange', render);
updateSaveButton();
render();
