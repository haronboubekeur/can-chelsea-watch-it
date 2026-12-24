import {
  STORAGE_KEYS,
  loadSettings,
  saveSettings,
  getActor,
  setActor,
  getTheme,
  setTheme,
  getAutoSync,
  setAutoSync,
  getSpeciesPrefs,
  saveSpeciesPrefs,
  readJsonKey,
  writeJsonKey,
  saveRollingSnapshot,
  getSnapshots,
  api,
  tmdbSearch,
  tmdbDetails,
  tmdbSeason,
  dtddCheck,
  posterUrl
} from './api.js';
import { rankWatchlist, deterministicPick } from './recommender.js';

const SPECIES_LIST = ['dog', 'cat', 'horse', 'bird', 'reptile', 'insect', 'other'];

const EMBED_SERVERS = [
  {
    id: 'vidfast',
    name: 'VidFast',
    movie: (id, domain) => `https://${domain || 'vidfast.pro'}/movie/${id}`,
    tv: (id, s, e, domain) => `https://${domain || 'vidfast.pro'}/tv/${id}/${s}/${e}`
  },
  {
    id: 'vidsrc',
    name: 'VidSrc',
    movie: (id, domain) => `https://${domain || 'vidsrc.to'}/embed/movie/${id}`,
    tv: (id, s, e, domain) => `https://${domain || 'vidsrc.to'}/embed/tv/${id}/${s}/${e}`
  },
  {
    id: 'embedsu',
    name: 'EmbedSu',
    movie: (id, domain) => `https://${domain || 'embed.su'}/embed/movie/${id}`,
    tv: (id, s, e, domain) => `https://${domain || 'embed.su'}/embed/tv/${id}/${s}/${e}`
  },
  {
    id: 'multiembed',
    name: 'MultiEmbed',
    movie: (id, domain) => `https://${domain || 'multiembed.mov'}/?video_id=${id}&tmdb=1`,
    tv: (id, s, e, domain) => `https://${domain || 'multiembed.mov'}/?video_id=${id}&tmdb=1&s=${s}&e=${e}`
  }
];

const emptyState = () => ({
  titles: [],
  watchlist: [],
  diary: [],
  lists: [],
  safety_overrides: [],
  resume_state: [],
  episode_progress: [],
  activity: [],
  synced_at: null
});

let appState = readJsonKey(STORAGE_KEYS.draft, emptyState());
let lastSyncedState = readJsonKey(STORAGE_KEYS.lastSynced, emptyState());
let dirty = false;
let currentRoute = 'watchlist';
let pickCounter = 0;

// Watchlist UI filters
const wlFilter = { safeOnly: false, shortOnly: false, unvettedOnly: false, sort: 'priority', shuffledIds: null };

// Per-session circuit breaker for embed servers
const serverFailures = {};

function getServerEwma() {
  return readJsonKey(STORAGE_KEYS.serverEwma, {
    vidfast: 0.95,
    vidsrc: 0.85,
    embedsu: 0.8,
    multiembed: 0.78
  });
}

function recordServerOutcome(serverId, ok) {
  const ewma = getServerEwma();
  const prev = ewma[serverId] ?? 0.8;
  const alpha = 0.3;
  ewma[serverId] = Number(((alpha * (ok ? 1 : 0)) + ((1 - alpha) * prev)).toFixed(3));
  writeJsonKey(STORAGE_KEYS.serverEwma, ewma);
  if (ok) {
    serverFailures[serverId] = 0;
  } else {
    serverFailures[serverId] = (serverFailures[serverId] || 0) + 1;
  }
}

function toast(message) {
  const stack = document.getElementById('toastStack');
  const el = document.createElement('div');
  el.className = 'toast';
  el.textContent = message;
  stack.appendChild(el);
  setTimeout(() => el.remove(), 3200);
}

function escapeHtml(str) {
  return String(str ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function markDirty(message = 'Unsaved local draft changes.') {
  dirty = true;
  writeJsonKey(STORAGE_KEYS.draft, appState);
  document.getElementById('syncBanner').classList.remove('hidden');
  document.getElementById('syncBannerText').textContent = message;
}

function clearDirty() {
  dirty = false;
  writeJsonKey(STORAGE_KEYS.draft, appState);
  writeJsonKey(STORAGE_KEYS.lastSynced, appState);
  lastSyncedState = JSON.parse(JSON.stringify(appState));
  document.getElementById('syncBanner').classList.add('hidden');
}

function safetyBadge(status) {
  const s = ['safe', 'caution', 'unsafe', 'unvetted'].includes(status) ? status : 'unvetted';
  return `<span class="safety-pill safety-${s}">${s}</span>`;
}

function getEffectiveSafety(title) {
  if (!title) return { status: 'unvetted', note: '', skip_timestamps: [] };
  const override = (appState.safety_overrides || []).find((s) => s.title_id === title.id);
  if (override) return override;
  return { status: title.safety_status || 'unvetted', note: title.safety_summary || '', skip_timestamps: [] };
}

async function syncFromServer(showToast = true) {
  const settings = loadSettings();
  if (!settings.apiBase) {
    if (showToast) toast('Set your Worker API URL in Settings first.');
    return;
  }
  try {
    const data = await api.sync();
    appState = data;
    saveRollingSnapshot('Synced backup', appState);
    clearDirty();
    render();
    if (showToast) toast('Synced with D1 database!');
  } catch (err) {
    toast(`Sync failed: ${err.message}`);
  }
}

function computeDraftDiff() {
  const diffs = [];
  const compareCount = (label, a, b) => {
    const lenA = (a || []).length;
    const lenB = (b || []).length;
    if (lenA !== lenB) diffs.push(`${label}: ${lenB} synced → ${lenA} local draft`);
  };
  compareCount('Watchlist', appState.watchlist, lastSyncedState.watchlist);
  compareCount('Diary entries', appState.diary, lastSyncedState.diary);
  compareCount('Lists', appState.lists, lastSyncedState.lists);
  compareCount('Safety overrides', appState.safety_overrides, lastSyncedState.safety_overrides);
  compareCount('Titles', appState.titles, lastSyncedState.titles);
  return diffs;
}

function openDiffModal() {
  const diffs = computeDraftDiff();
  const body = document.getElementById('diffModalBody');
  body.innerHTML = diffs.length
    ? `<ul>${diffs.map((d) => `<li>${escapeHtml(d)}</li>`).join('')}</ul>`
    : `<p>Your local draft matches the last synced snapshot.</p>`;
  document.getElementById('diffModal').classList.remove('hidden');
}

function parseCsvLine(line) {
  const result = [];
  let current = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"' && line[i + 1] === '"') {
      current += '"';
      i++;
    } else if (ch === '"') {
      inQuotes = !inQuotes;
    } else if (ch === ',' && !inQuotes) {
      result.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  result.push(current.trim());
  return result;
}

function parseLetterboxdCsv(csvText) {
  const lines = csvText.split(/\r?\n/).filter(Boolean);
  if (lines.length < 2) return [];
  const headers = parseCsvLine(lines[0]).map((h) => h.toLowerCase());
  const idx = (name) => headers.findIndex((h) => h.includes(name));
  const iName = idx('name');
  const iYear = idx('year');
  const iDate = idx('watched date');
  const iRating = idx('rating');
  const iRewatch = idx('rewatch');
  const iTags = idx('tags');
  const iReview = idx('review');

  return lines.slice(1).map((line) => {
    const cols = parseCsvLine(line);
    return {
      title: iName >= 0 ? cols[iName] : cols[0],
      year: iYear >= 0 && cols[iYear] ? Number(cols[iYear]) : null,
      watched_date: iDate >= 0 && cols[iDate] ? cols[iDate] : new Date().toISOString().slice(0, 10),
      rating: iRating >= 0 && cols[iRating] ? Number(cols[iRating]) : null,
      rewatch: iRewatch >= 0 && String(cols[iRewatch]).toLowerCase() === 'yes',
      tags: iTags >= 0 && cols[iTags] ? cols[iTags].split(',').map((t) => t.trim()).filter(Boolean) : [],
      review_text: iReview >= 0 ? cols[iReview] : ''
    };
  }).filter((e) => e.title);
}

// ---------- Rendering Views ----------

function renderWatchlist(container) {
  let items = [...(appState.watchlist || [])];
  if (wlFilter.safeOnly) items = items.filter((w) => getEffectiveSafety(w.title).status === 'safe');
  if (wlFilter.shortOnly) items = items.filter((w) => Number(w.title?.runtime || 0) > 0 && Number(w.title?.runtime) <= 95);
  if (wlFilter.unvettedOnly) items = items.filter((w) => getEffectiveSafety(w.title).status === 'unvetted');

  if (wlFilter.shuffledIds) {
    items.sort((a, b) => wlFilter.shuffledIds.indexOf(a.title_id) - wlFilter.shuffledIds.indexOf(b.title_id));
  } else if (wlFilter.sort === 'priority') {
    items.sort((a, b) => (b.priority || 0) - (a.priority || 0));
  } else if (wlFilter.sort === 'title') {
    items.sort((a, b) => String(a.title?.title || '').localeCompare(String(b.title?.title || '')));
  } else if (wlFilter.sort === 'runtime') {
    items.sort((a, b) => (Number(a.title?.runtime) || 999) - (Number(b.title?.runtime) || 999));
  }

  container.innerHTML = `
    <div class="panel">
      <div class="toolbar">
        <div class="chip-group">
          <button type="button" class="chip ${wlFilter.safeOnly ? 'active' : ''}" id="wlSafeBtn">Safe Only</button>
          <button type="button" class="chip ${wlFilter.shortOnly ? 'active' : ''}" id="wlShortBtn">&le;95m</button>
          <button type="button" class="chip ${wlFilter.unvettedOnly ? 'active' : ''}" id="wlUnvettedBtn">Unvetted</button>
        </div>
        <div class="chip-group">
          <select id="wlSortSelect" aria-label="Sort watchlist">
            <option value="priority" ${wlFilter.sort === 'priority' ? 'selected' : ''}>Sort: Priority</option>
            <option value="title" ${wlFilter.sort === 'title' ? 'selected' : ''}>Sort: Title</option>
            <option value="runtime" ${wlFilter.sort === 'runtime' ? 'selected' : ''}>Sort: Runtime</option>
          </select>
          <button type="button" class="btn btn-soft btn-xs" id="wlShuffleBtn">Shuffle</button>
        </div>
      </div>

      ${items.length === 0 ? `<p class="subtitle">No watchlist items match these filters. Use the search bar above to add a movie or TV show!</p>` : `
        <div class="card-grid">
          ${items.map((w) => {
            const t = w.title || {};
            const safety = getEffectiveSafety(t);
            return `
              <article class="media-card">
                <img class="media-poster" src="${posterUrl(t.poster_path)}" alt="${escapeHtml(t.title)}" data-open-title="${t.id}" />
                <div class="media-body">
                  <h3 class="media-title" data-open-title="${t.id}">${escapeHtml(t.title || 'Untitled')}</h3>
                  <div class="media-meta">${t.year || '—'} • ${t.media_type === 'tv' ? 'TV' : 'Movie'}${t.runtime ? ` • ${t.runtime}m` : ''}</div>
                  ${safetyBadge(safety.status)}
                  <div class="card-actions">
                    <button type="button" class="btn btn-primary btn-xs" data-open-title="${t.id}">Watch / Details</button>
                    <button type="button" class="btn btn-soft btn-xs" data-pin-id="${t.id}" data-pin-val="${w.priority ? 0 : 1}">${w.priority ? 'Unpin' : 'Pin'}</button>
                    <button type="button" class="btn btn-danger btn-xs" data-wl-remove="${t.id}">Remove</button>
                  </div>
                </div>
              </article>
            `;
          }).join('')}
        </div>
      `}
    </div>
  `;

  document.getElementById('wlSafeBtn').onclick = () => { wlFilter.safeOnly = !wlFilter.safeOnly; render(); };
  document.getElementById('wlShortBtn').onclick = () => { wlFilter.shortOnly = !wlFilter.shortOnly; render(); };
  document.getElementById('wlUnvettedBtn').onclick = () => { wlFilter.unvettedOnly = !wlFilter.unvettedOnly; render(); };
  document.getElementById('wlSortSelect').onchange = (e) => { wlFilter.shuffledIds = null; wlFilter.sort = e.target.value; render(); };
  document.getElementById('wlShuffleBtn').onclick = () => {
    const ids = (appState.watchlist || []).map((w) => w.title_id);
    for (let i = ids.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [ids[i], ids[j]] = [ids[j], ids[i]];
    }
    wlFilter.shuffledIds = ids;
    render();
  };

  container.querySelectorAll('[data-open-title]').forEach((el) => {
    el.onclick = () => openTitleModalById(Number(el.dataset.openTitle));
  });
  container.querySelectorAll('[data-pin-id]').forEach((el) => {
    el.onclick = async () => {
      const titleId = Number(el.dataset.pinId);
      const priority = Number(el.dataset.pinVal);
      const row = appState.watchlist.find((w) => w.title_id === titleId);
      if (!row) return;
      row.priority = priority;
      if (getAutoSync() && loadSettings().apiBase) {
        await api.addWatchlist({ title_id: titleId, priority, notes: row.notes || '' });
        await syncFromServer(false);
      } else {
        markDirty();
      }
      render();
    };
  });
  container.querySelectorAll('[data-wl-remove]').forEach((el) => {
    el.onclick = async () => {
      const titleId = Number(el.dataset.wlRemove);
      appState.watchlist = appState.watchlist.filter((w) => w.title_id !== titleId);
      if (getAutoSync() && loadSettings().apiBase) {
        await api.removeWatchlist(titleId);
        await syncFromServer(false);
      } else {
        markDirty();
      }
      toast('Removed from Watchlist.');
      render();
    };
  });
}

function renderDiary(container) {
  const entries = [...(appState.diary || [])].sort((a, b) => String(b.watched_date).localeCompare(String(a.watched_date)));
  const grouped = new Map();
  for (const d of entries) {
    const key = String(d.watched_date || '').slice(0, 7) || 'Undated';
    if (!grouped.has(key)) grouped.set(key, []);
    grouped.get(key).push(d);
  }

  let html = `<div class="panel"><h2>Diary (${entries.length})</h2>`;
  if (!entries.length) {
    html += `<p class="subtitle">No entries logged yet. Open any movie or show to log your watch.</p>`;
  } else {
    for (const [month, list] of grouped.entries()) {
      html += `<h3 class="diary-month">${escapeHtml(month)}</h3>`;
      for (const d of list) {
        const t = d.title || {};
        html += `
          <div class="diary-row">
            <img src="${posterUrl(t.poster_path, 'w185')}" alt="${escapeHtml(t.title)}" data-open-title="${t.id}" />
            <div>
              <strong>${escapeHtml(t.title || 'Untitled')}</strong>
              <span class="media-meta">• ${escapeHtml(d.watched_date)} ${d.rewatch ? '• ↻ Rewatch' : ''}</span>
              <div style="margin-top:6px;display:flex;gap:14px;flex-wrap:wrap;font-size:0.9rem;">
                <span>Chelsea: <b>${d.chelsea_rating ?? '—'}</b> ${d.chelsea_like ? '💖' : '🤍'}</span>
                <span>Haron: <b>${d.haron_rating ?? '—'}</b> ${d.haron_like ? '💖' : '🤍'}</span>
              </div>
              ${d.tags?.length ? `<div class="media-meta" style="margin-top:4px;">Tags: ${d.tags.map((tag) => `#${escapeHtml(tag)}`).join(' ')}</div>` : ''}
              ${d.review_text ? (d.spoiler
                ? `<div class="spoiler-box" data-spoiler-reveal><span class="media-meta">Spoiler review — click to reveal</span><div class="spoiler-blur">${escapeHtml(d.review_text)}</div></div>`
                : `<p style="margin:6px 0 0;">${escapeHtml(d.review_text)}</p>`) : ''}
            </div>
            <div style="display:flex;flex-direction:column;gap:6px;">
              <button type="button" class="btn btn-soft btn-xs" data-toggle-like="${d.id}" data-who="chelsea">Chelsea ♥</button>
              <button type="button" class="btn btn-soft btn-xs" data-toggle-like="${d.id}" data-who="haron">Haron ♥</button>
              <button type="button" class="btn btn-danger btn-xs" data-delete-diary="${d.id}">Delete</button>
            </div>
          </div>
        `;
      }
    }
  }
  html += `</div>`;
  container.innerHTML = html;

  container.querySelectorAll('[data-open-title]').forEach((el) => {
    el.onclick = () => openTitleModalById(Number(el.dataset.openTitle));
  });
  container.querySelectorAll('[data-spoiler-reveal]').forEach((el) => {
    el.onclick = () => el.querySelector('.spoiler-blur')?.classList.toggle('spoiler-blur');
  });
  container.querySelectorAll('[data-toggle-like]').forEach((el) => {
    el.onclick = async () => {
      const id = Number(el.dataset.toggleLike);
      const who = el.dataset.who;
      const entry = appState.diary.find((d) => d.id === id);
      if (!entry) return;
      const field = who === 'haron' ? 'haron_like' : 'chelsea_like';
      entry[field] = !entry[field];
      if (getAutoSync() && loadSettings().apiBase) {
        await api.updateDiary({ id, [field]: entry[field] });
        await syncFromServer(false);
      } else {
        markDirty();
      }
      render();
    };
  });
  container.querySelectorAll('[data-delete-diary]').forEach((el) => {
    el.onclick = async () => {
      const id = Number(el.dataset.deleteDiary);
      appState.diary = appState.diary.filter((d) => d.id !== id);
      if (getAutoSync() && loadSettings().apiBase) {
        await api.deleteDiary(id);
        await syncFromServer(false);
      } else {
        markDirty();
      }
      render();
    };
  });
}

function renderLists(container) {
  const lists = appState.lists || [];
  container.innerHTML = `
    <div class="panel">
      <h2>Create Custom or Ranked List</h2>
      <form id="createListForm" style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
        <input id="newListName" placeholder="List name (e.g. Cozy Rainy Night)" required />
        <input id="newListDesc" placeholder="Short description" style="min-width:220px;" />
        <label class="chip"><input type="checkbox" id="newListRanked" /> Ranked</label>
        <button class="btn btn-primary" type="submit">Create List</button>
      </form>
    </div>
    ${lists.map((l) => `
      <div class="panel">
        <div class="toolbar">
          <div>
            <h3 style="margin:0;">${escapeHtml(l.name)} ${l.ranked ? '<span class="safety-pill safety-safe">Ranked</span>' : ''}</h3>
            <div class="media-meta">${escapeHtml(l.description || '')} • by ${escapeHtml(l.creator)}</div>
          </div>
          <button type="button" class="btn btn-danger btn-xs" data-del-list="${l.id}">Delete List</button>
        </div>
        ${(l.items || []).length === 0 ? `<p class="subtitle">No items yet. Open any title to add it to this list.</p>` : `
          <ol style="padding-left:20px;">
            ${l.items.map((item, idx) => `
              <li style="margin-bottom:8px;">
                <strong>${escapeHtml(item.title?.title || 'Untitled')}</strong>
                <span class="media-meta">${item.note ? `— ${escapeHtml(item.note)}` : ''}</span>
                ${l.ranked ? `
                  <button type="button" class="btn btn-soft btn-xs" data-move-list="${l.id}" data-idx="${idx}" data-dir="-1">↑</button>
                  <button type="button" class="btn btn-soft btn-xs" data-move-list="${l.id}" data-idx="${idx}" data-dir="1">↓</button>
                ` : ''}
                <button type="button" class="btn btn-danger btn-xs" data-rm-list-item="${l.id}" data-title-id="${item.title_id}">Remove</button>
              </li>
            `).join('')}
          </ol>
        `}
      </div>
    `).join('')}
  `;

  document.getElementById('createListForm').onsubmit = async (e) => {
    e.preventDefault();
    const name = document.getElementById('newListName').value.trim();
    const description = document.getElementById('newListDesc').value.trim();
    const ranked = document.getElementById('newListRanked').checked;
    if (!name) return;
    if (getAutoSync() && loadSettings().apiBase) {
      await api.createList({ name, description, ranked });
      await syncFromServer(false);
    } else {
      appState.lists.unshift({ id: Date.now(), name, description, ranked, creator: getActor(), items: [] });
      markDirty();
    }
    toast(`Created list "${name}".`);
    render();
  };

  container.querySelectorAll('[data-del-list]').forEach((el) => {
    el.onclick = async () => {
      const id = Number(el.dataset.delList);
      appState.lists = appState.lists.filter((l) => l.id !== id);
      if (getAutoSync() && loadSettings().apiBase) {
        await api.deleteList(id);
        await syncFromServer(false);
      } else {
        markDirty();
      }
      render();
    };
  });

  container.querySelectorAll('[data-move-list]').forEach((el) => {
    el.onclick = async () => {
      const listId = Number(el.dataset.moveList);
      const idx = Number(el.dataset.idx);
      const dir = Number(el.dataset.dir);
      const list = appState.lists.find((l) => l.id === listId);
      if (!list) return;
      const swapIdx = idx + dir;
      if (swapIdx < 0 || swapIdx >= list.items.length) return;
      [list.items[idx], list.items[swapIdx]] = [list.items[swapIdx], list.items[idx]];
      if (getAutoSync() && loadSettings().apiBase) {
        await api.updateList({ id: listId, reorder: list.items.map((i) => i.title_id) });
        await syncFromServer(false);
      } else {
        markDirty();
      }
      render();
    };
  });

  container.querySelectorAll('[data-rm-list-item]').forEach((el) => {
    el.onclick = async () => {
      const listId = Number(el.dataset.rmListItem);
      const titleId = Number(el.dataset.titleId);
      const list = appState.lists.find((l) => l.id === listId);
      if (list) list.items = list.items.filter((i) => i.title_id !== titleId);
      if (getAutoSync() && loadSettings().apiBase) {
        await api.updateList({ id: listId, remove_title_id: titleId });
        await syncFromServer(false);
      } else {
        markDirty();
      }
      render();
    };
  });
}

function renderPick(container) {
  const rules = { safeOnly: false, excludeUnsafe: true, preferShort: true, maxRuntime: 0 };
  const picked = deterministicPick(appState, rules, pickCounter);
  const ranked = rankWatchlist(appState, rules).slice(0, 6);

  container.innerHTML = `
    <div class="panel">
      <div class="toolbar">
        <div>
          <h2 style="margin:0;">Rule-Based Tonight Picker</h2>
          <p class="subtitle">Deterministic scoring based on safety locks, pin priority, and runtime.</p>
        </div>
        <button type="button" class="btn btn-primary" id="nextPickBtn">Next Ranked Pick</button>
      </div>
      ${picked ? `
        <div class="diary-row">
          <img src="${posterUrl(picked.entry.title?.poster_path, 'w185')}" alt="${escapeHtml(picked.entry.title?.title)}" data-open-title="${picked.entry.title?.id}" />
          <div>
            <h3>${escapeHtml(picked.entry.title?.title || 'Untitled')}</h3>
            ${safetyBadge(picked.status)}
            <p class="media-meta">Rule score: <b>${picked.score}</b> • ${picked.reasons.join(' • ')}</p>
            <button type="button" class="btn btn-primary btn-xs" data-open-title="${picked.entry.title?.id}">Open Screening Room</button>
          </div>
        </div>
      ` : `<p class="subtitle">Add titles to your watchlist to use the picker.</p>`}
      ${ranked.length ? `
        <h3>Top Ranked Candidates</h3>
        <ol>${ranked.map((r) => `<li><strong>${escapeHtml(r.entry.title?.title)}</strong> — score ${r.score} (${escapeHtml(r.reasons.join(', '))})</li>`).join('')}</ol>
      ` : ''}
    </div>
  `;

  document.getElementById('nextPickBtn').onclick = () => { pickCounter += 1; render(); };
  container.querySelectorAll('[data-open-title]').forEach((el) => {
    el.onclick = () => openTitleModalById(Number(el.dataset.openTitle));
  });
}

function renderCompare(container) {
  const both = (appState.diary || []).filter((d) => d.chelsea_rating !== null && d.haron_rating !== null);
  const avgDiff = both.length
    ? (both.reduce((sum, d) => sum + Math.abs(d.chelsea_rating - d.haron_rating), 0) / both.length).toFixed(2)
    : '—';
  const compat = both.length ? Math.max(0, Math.round((1 - Number(avgDiff) / 4.5) * 100)) : null;

  container.innerHTML = `
    <div class="panel">
      <h2>Chelsea vs Haron Taste Compare</h2>
      <div class="stats-grid">
        <div class="stat-card"><div class="stat-value">${both.length}</div><div class="stat-label">Shared Ratings</div></div>
        <div class="stat-card"><div class="stat-value">${avgDiff}</div><div class="stat-label">Avg Rating Gap</div></div>
        <div class="stat-card"><div class="stat-value">${compat !== null ? `${compat}%` : '—'}</div><div class="stat-label">Taste Match</div></div>
      </div>
      ${both.length ? `
        <div style="display:flex;flex-direction:column;gap:8px;">
          ${both.map((d) => `
            <div style="display:flex;justify-content:space-between;padding:10px;border:1.5px solid var(--border);border-radius:12px;background:var(--surface-soft);">
              <strong>${escapeHtml(d.title?.title || 'Untitled')}</strong>
              <span>Chelsea: <b>${d.chelsea_rating}</b> • Haron: <b>${d.haron_rating}</b> (Δ ${Math.abs(d.chelsea_rating - d.haron_rating).toFixed(1)})</span>
            </div>
          `).join('')}
        </div>
      ` : `<p class="subtitle">Rate the same title for both Chelsea and Haron to unlock side-by-side comparisons.</p>`}
    </div>
  `;
}

function renderStats(container) {
  const diary = appState.diary || [];
  const cRatings = diary.map((d) => d.chelsea_rating).filter((n) => n !== null && n !== undefined);
  const hRatings = diary.map((d) => d.haron_rating).filter((n) => n !== null && n !== undefined);
  const avg = (arr) => (arr.length ? (arr.reduce((a, b) => a + Number(b), 0) / arr.length).toFixed(2) : '—');
  const safeCount = (appState.titles || []).filter((t) => getEffectiveSafety(t).status === 'safe').length;

  container.innerHTML = `
    <div class="panel">
      <h2>Screening Stats</h2>
      <div class="stats-grid">
        <div class="stat-card"><div class="stat-value">${diary.length}</div><div class="stat-label">Diary Logs</div></div>
        <div class="stat-card"><div class="stat-value">${(appState.watchlist || []).length}</div><div class="stat-label">Watchlist</div></div>
        <div class="stat-card"><div class="stat-value">${(appState.lists || []).length}</div><div class="stat-label">Lists</div></div>
        <div class="stat-card"><div class="stat-value">${safeCount}</div><div class="stat-label">Verified Safe</div></div>
        <div class="stat-card"><div class="stat-value">${avg(cRatings)}</div><div class="stat-label">Chelsea Avg</div></div>
        <div class="stat-card"><div class="stat-value">${avg(hRatings)}</div><div class="stat-label">Haron Avg</div></div>
      </div>
    </div>
  `;
}

function renderActivity(container) {
  const items = appState.activity || [];
  container.innerHTML = `
    <div class="panel">
      <h2>Recent Activity</h2>
      ${items.length ? items.map((a) => `
        <div style="padding:10px 0;border-bottom:1px solid var(--border);display:flex;justify-content:space-between;gap:12px;">
          <span><strong>${escapeHtml(a.actor)}</strong> — ${escapeHtml(a.summary)}</span>
          <span class="media-meta">${escapeHtml(a.created_at || '')}</span>
        </div>
      `).join('') : `<p class="subtitle">No activity recorded yet.</p>`}
    </div>
  `;
}

function renderSettings(container) {
  const settings = loadSettings();
  const species = getSpeciesPrefs();
  const snapshots = getSnapshots();

  container.innerHTML = `
    <div class="two-col">
      <div class="panel">
        <h2>Backend &amp; Proxy Endpoints</h2>
        <form id="settingsForm" style="display:flex;flex-direction:column;gap:10px;">
          <label>API Worker URL<br/><input id="setApiBase" value="${escapeHtml(settings.apiBase)}" placeholder="https://ccwi-api.your-subdomain.workers.dev" style="width:100%;" /></label>
          <label>Optional Shared Secret (X-CCWI-Token)<br/><input id="setApiToken" type="password" value="${escapeHtml(settings.apiToken)}" placeholder="Leave blank if API_TOKEN is unset" style="width:100%;" /></label>
          <label>TMDB Proxy URL<br/><input id="setTmdbProxy" value="${escapeHtml(settings.tmdbProxy)}" style="width:100%;" /></label>
          <label>DoesTheDogDie Proxy URL<br/><input id="setDtddProxy" value="${escapeHtml(settings.dtddProxy)}" style="width:100%;" /></label>
          <label>Manual Embed Domain Override (optional)<br/><input id="setCustomDomain" value="${escapeHtml(settings.customPlayerDomain)}" placeholder="e.g. vidfast.pro" style="width:100%;" /></label>
          <label class="chip"><input type="checkbox" id="setAutoSync" ${getAutoSync() ? 'checked' : ''} /> Auto-sync changes to Worker</label>
          <div style="display:flex;gap:8px;">
            <button type="submit" class="btn btn-primary">Save Settings</button>
            <button type="button" class="btn btn-soft" id="testHealthBtn">Test /health</button>
          </div>
        </form>
      </div>

      <div class="panel">
        <h2>Animal Safety Species Toggles</h2>
        <div class="chip-group" style="margin-bottom:16px;">
          ${SPECIES_LIST.map((sp) => `
            <label class="chip">
              <input type="checkbox" data-species="${sp}" ${species[sp] ? 'checked' : ''} /> ${sp}
            </label>
          `).join('')}
        </div>

        <h2>Backup, Import &amp; Snapshots</h2>
        <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:12px;">
          <button type="button" class="btn btn-soft btn-xs" id="exportJsonBtn">Export JSON</button>
          <label class="btn btn-soft btn-xs" style="cursor:pointer;">Import JSON<input type="file" id="importJsonInput" accept="application/json" hidden /></label>
          <label class="btn btn-soft btn-xs" style="cursor:pointer;">Import Letterboxd CSV<input type="file" id="importCsvInput" accept=".csv,text/csv" hidden /></label>
        </div>
        <div id="csvPreviewBox" class="hidden" style="margin-bottom:12px;"></div>
        <div class="media-meta">Rolling Snapshots (${snapshots.length}/5):</div>
        <ul style="padding-left:18px;font-size:0.85rem;">
          ${snapshots.map((s) => `<li>${escapeHtml(s.label)} — ${escapeHtml(s.saved_at)} <button type="button" class="btn btn-soft btn-xs" data-restore-snap="${s.id}">Restore</button></li>`).join('')}
        </ul>
      </div>
    </div>
  `;

  document.getElementById('settingsForm').onsubmit = (e) => {
    e.preventDefault();
    saveSettings({
      apiBase: document.getElementById('setApiBase').value.trim(),
      apiToken: document.getElementById('setApiToken').value.trim(),
      tmdbProxy: document.getElementById('setTmdbProxy').value.trim(),
      dtddProxy: document.getElementById('setDtddProxy').value.trim(),
      customPlayerDomain: document.getElementById('setCustomDomain').value.trim()
    });
    setAutoSync(document.getElementById('setAutoSync').checked);
    toast('Settings saved locally.');
  };

  document.getElementById('testHealthBtn').onclick = async () => {
    try {
      const res = await api.health();
      toast(`Healthy! auth_enabled=${res.auth_enabled}`);
    } catch (err) {
      toast(`Health check failed: ${err.message}`);
    }
  };

  container.querySelectorAll('[data-species]').forEach((cb) => {
    cb.onchange = () => {
      const current = getSpeciesPrefs();
      current[cb.dataset.species] = cb.checked;
      saveSpeciesPrefs(current);
      toast(`Saved ${cb.dataset.species} preference.`);
    };
  });

  document.getElementById('exportJsonBtn').onclick = () => {
    const blob = new Blob([JSON.stringify(appState, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `ccwi-backup-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
  };

  document.getElementById('importJsonInput').onchange = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const parsed = JSON.parse(await file.text());
      saveRollingSnapshot('Pre-JSON-import backup', appState);
      appState = { ...emptyState(), ...parsed };
      markDirty('Imported JSON into local draft.');
      render();
    } catch (err) {
      toast(`Invalid JSON: ${err.message}`);
    }
  };

  document.getElementById('importCsvInput').onchange = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const entries = parseLetterboxdCsv(await file.text());
    const box = document.getElementById('csvPreviewBox');
    box.classList.remove('hidden');
    box.innerHTML = `
      <div style="border:1.5px solid var(--border);border-radius:12px;padding:10px;background:var(--surface-soft);">
        <strong>Preview: ${entries.length} Letterboxd rows</strong>
        <div class="media-meta">${entries.slice(0, 3).map((x) => `${escapeHtml(x.title)} (${x.watched_date})`).join(', ')}${entries.length > 3 ? '...' : ''}</div>
        <button type="button" class="btn btn-primary btn-xs" id="confirmCsvMergeBtn" style="margin-top:8px;">Merge Import</button>
      </div>
    `;
    document.getElementById('confirmCsvMergeBtn').onclick = async () => {
      if (loadSettings().apiBase) {
        const res = await api.importLetterboxd(entries);
        toast(`Imported ${res.imported} (${res.skipped} skipped).`);
        await syncFromServer(false);
      } else {
        toast('Configure API URL in Settings to merge into D1.');
      }
    };
  };

  container.querySelectorAll('[data-restore-snap]').forEach((btn) => {
    btn.onclick = () => {
      const snap = getSnapshots().find((s) => String(s.id) === btn.dataset.restoreSnap);
      if (!snap) return;
      appState = JSON.parse(JSON.stringify(snap.state));
      markDirty('Restored rolling snapshot to local draft.');
      render();
    };
  });
}

// ---------- Search & Screening Room Modal ----------

async function handleGlobalSearch() {
  const q = document.getElementById('globalSearchInput').value.trim();
  if (!q) return;
  const body = document.getElementById('searchResultsBody');
  body.innerHTML = `<p>Searching TMDB for "${escapeHtml(q)}"...</p>`;
  document.getElementById('searchModal').classList.remove('hidden');

  try {
    const data = await tmdbSearch(q);
    const items = (data.results || []).filter((r) => r.media_type === 'movie' || r.media_type === 'tv').slice(0, 12);
    if (!items.length) {
      body.innerHTML = `<p>No results found.</p>`;
      return;
    }
    body.innerHTML = `
      <div class="card-grid">
        ${items.map((r) => {
          const name = r.title || r.name || 'Untitled';
          const year = (r.release_date || r.first_air_date || '').slice(0, 4);
          return `
            <article class="media-card">
              <img class="media-poster" src="${posterUrl(r.poster_path)}" alt="${escapeHtml(name)}" />
              <div class="media-body">
                <h3 class="media-title">${escapeHtml(name)}</h3>
                <div class="media-meta">${year || '—'} • ${r.media_type === 'tv' ? 'TV' : 'Movie'}</div>
                <div class="card-actions">
                  <button type="button" class="btn btn-primary btn-xs" data-pick-tmdb="${r.id}" data-media="${r.media_type}">Open</button>
                </div>
              </div>
            </article>
          `;
        }).join('')}
      </div>
    `;
    body.querySelectorAll('[data-pick-tmdb]').forEach((btn) => {
      btn.onclick = () => {
        document.getElementById('searchModal').classList.add('hidden');
        openTitleFromTmdb(btn.dataset.media, Number(btn.dataset.pickTmdb));
      };
    });
  } catch (err) {
    body.innerHTML = `<p>Search failed: ${escapeHtml(err.message)}</p>`;
  }
}

async function openTitleModalById(titleId) {
  const title = (appState.titles || []).find((t) => t.id === titleId);
  if (!title) return;
  openScreeningModal(title);
}

async function openTitleFromTmdb(mediaType, tmdbId) {
  try {
    const details = await tmdbDetails(mediaType, tmdbId);
    const payload = {
      tmdb_id: details.id,
      media_type: mediaType,
      title: details.title || details.name || 'Untitled',
      year: Number((details.release_date || details.first_air_date || '').slice(0, 4)) || null,
      runtime: details.runtime || (details.episode_run_time?.[0] ?? null),
      poster_path: details.poster_path || null,
      backdrop_path: details.backdrop_path || null,
      genres: (details.genres || []).map((g) => g.name),
      overview: details.overview || ''
    };
    let savedTitle = { id: Date.now(), ...payload, safety_status: 'unvetted', safety_summary: '' };
    if (loadSettings().apiBase) {
      const res = await api.upsertTitle(payload);
      savedTitle = res.title;
      const idx = appState.titles.findIndex((t) => t.id === savedTitle.id);
      if (idx >= 0) appState.titles[idx] = savedTitle;
      else appState.titles.unshift(savedTitle);
    }
    openScreeningModal(savedTitle, details);
  } catch (err) {
    toast(`Could not load title: ${err.message}`);
  }
}

function openScreeningModal(title) {
  const modal = document.getElementById('titleModal');
  const body = document.getElementById('titleModalBody');
  document.getElementById('titleModalHeading').textContent = `${title.title} (${title.year || '—'})`;

  const resume = (appState.resume_state || []).find((r) => r.title_id === title.id) || {
    season: 1,
    episode: 1,
    server_id: 'vidfast',
    timestamp_seconds: 0
  };
  const safety = getEffectiveSafety(title);
  const settings = loadSettings();
  const ewma = getServerEwma();

  let activeServer = resume.server_id || 'vidfast';
  let activeSeason = resume.season || 1;
  let activeEpisode = resume.episode || 1;
  let manualDomain = settings.customPlayerDomain || '';

  const getUrl = () => {
    const srv = EMBED_SERVERS.find((s) => s.id === activeServer) || EMBED_SERVERS[0];
    return title.media_type === 'tv'
      ? srv.tv(title.tmdb_id, activeSeason, activeEpisode, manualDomain)
      : srv.movie(title.tmdb_id, manualDomain);
  };

  body.innerHTML = `
    <div style="margin-bottom:10px;display:flex;flex-wrap:wrap;gap:8px;align-items:center;justify-content:space-between;">
      <div class="chip-group">
        ${EMBED_SERVERS.map((s) => `
          <button type="button" class="chip ${s.id === activeServer ? 'active' : ''}" data-srv="${s.id}">
            ${s.name} (${Math.round((ewma[s.id] ?? 0.8) * 100)}%)
          </button>
        `).join('')}
      </div>
      <div class="chip-group">
        <input id="playerDomainInput" placeholder="Manual domain override" value="${escapeHtml(manualDomain)}" style="width:170px;" />
        <button type="button" class="btn btn-soft btn-xs" id="copyPlayerUrlBtn">Copy URL</button>
        <a id="extPlayerLink" class="btn btn-soft btn-xs" href="${getUrl()}" target="_blank" rel="noopener">Open Tab</a>
      </div>
    </div>

    ${title.media_type === 'tv' ? `
      <div style="display:flex;gap:8px;align-items:center;margin-bottom:10px;">
        <label>Season <input id="tvSeasonInput" type="number" min="1" value="${activeSeason}" style="width:68px;" /></label>
        <label>Episode <input id="tvEpisodeInput" type="number" min="1" value="${activeEpisode}" style="width:68px;" /></label>
        <button type="button" class="btn btn-soft btn-xs" id="applyTvEpBtn">Load &amp; Save Resume</button>
      </div>
    ` : ''}

    <div class="player-frame-wrap">
      <iframe id="playerIframe" src="${getUrl()}" allowfullscreen referrerpolicy="no-referrer"></iframe>
    </div>

    <div class="two-col" style="margin-top:14px;">
      <div class="panel" style="margin:0;">
        <h3 style="margin-top:0;">Animal-Harm Safety Lock &amp; Skips</h3>
        <div style="display:flex;gap:8px;margin-bottom:8px;">
          <select id="safetyStatusSelect">
            <option value="unvetted" ${safety.status === 'unvetted' ? 'selected' : ''}>Unvetted</option>
            <option value="safe" ${safety.status === 'safe' ? 'selected' : ''}>Safe</option>
            <option value="caution" ${safety.status === 'caution' ? 'selected' : ''}>Caution</option>
            <option value="unsafe" ${safety.status === 'unsafe' ? 'selected' : ''}>Unsafe</option>
          </select>
          <button type="button" class="btn btn-soft btn-xs" id="dtddLookupBtn">Check DTDD</button>
        </div>
        <textarea id="safetyNoteInput" placeholder="Manual note or species warning...">${escapeHtml(safety.note || '')}</textarea>
        <label class="media-meta">Skip Timestamps (comma-separated, e.g. 12:10-12:45, 48:00-49:10)<br/>
          <input id="skipTimestampsInput" value="${escapeHtml((safety.skip_timestamps || []).join(', '))}" style="width:100%;" />
        </label>
        <button type="button" class="btn btn-primary btn-xs" id="saveSafetyBtn" style="margin-top:8px;">Save Safety Lock</button>
      </div>

      <div class="panel" style="margin:0;">
        <h3 style="margin-top:0;">Log Watch / Actions</h3>
        <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:10px;">
          <button type="button" class="btn btn-soft btn-xs" id="addToWatchlistBtn">+ Watchlist</button>
          <select id="addToListSelect">
            <option value="">Add to list...</option>
            ${(appState.lists || []).map((l) => `<option value="${l.id}">${escapeHtml(l.name)}</option>`).join('')}
          </select>
        </div>
        <form id="logDiaryForm" style="display:flex;flex-direction:column;gap:8px;">
          <input id="logDate" type="date" value="${new Date().toISOString().slice(0, 10)}" />
          <div style="display:flex;gap:8px;">
            <input id="logChelseaRating" type="number" step="0.5" min="0.5" max="5" placeholder="Chelsea (0.5-5)" style="width:50%;" />
            <input id="logHaronRating" type="number" step="0.5" min="0.5" max="5" placeholder="Haron (0.5-5)" style="width:50%;" />
          </div>
          <input id="logTags" placeholder="Tags (comma separated)" />
          <textarea id="logReview" placeholder="Review note..."></textarea>
          <div class="chip-group">
            <label class="chip"><input type="checkbox" id="logSpoiler" /> Spoiler</label>
            <label class="chip"><input type="checkbox" id="logRemoveWl" /> Remove from Watchlist</label>
          </div>
          <button type="submit" class="btn btn-primary btn-xs">Log to Diary</button>
        </form>
      </div>
    </div>
  `;

  modal.classList.remove('hidden');

  const reloadPlayer = () => {
    manualDomain = document.getElementById('playerDomainInput').value.trim();
    const url = getUrl();
    document.getElementById('playerIframe').src = url;
    document.getElementById('extPlayerLink').href = url;
    recordServerOutcome(activeServer, true);
  };

  body.querySelectorAll('[data-srv]').forEach((btn) => {
    btn.onclick = () => {
      activeServer = btn.dataset.srv;
      body.querySelectorAll('[data-srv]').forEach((b) => b.classList.toggle('active', b.dataset.srv === activeServer));
      reloadPlayer();
    };
  });

  document.getElementById('playerDomainInput').onchange = reloadPlayer;
  document.getElementById('copyPlayerUrlBtn').onclick = () => {
    navigator.clipboard?.writeText(getUrl());
    toast('Player URL copied!');
  };

  const tvBtn = document.getElementById('applyTvEpBtn');
  if (tvBtn) {
    tvBtn.onclick = async () => {
      activeSeason = Number(document.getElementById('tvSeasonInput').value) || 1;
      activeEpisode = Number(document.getElementById('tvEpisodeInput').value) || 1;
      reloadPlayer();
      if (loadSettings().apiBase) {
        await api.saveResume({ title_id: title.id, season: activeSeason, episode: activeEpisode, server_id: activeServer, timestamp_seconds: 0 });
        toast(`Saved resume S${activeSeason}E${activeEpisode}.`);
      }
    };
  }

  document.getElementById('dtddLookupBtn').onclick = async () => {
    toast('Checking DoesTheDogDie proxy...');
    const res = await dtddCheck(title.title, title.year);
    if (res) {
      toast('DTDD response received.');
      document.getElementById('safetyNoteInput').value = `DTDD lookup completed for ${title.title}.`;
    } else {
      toast('No DTDD match returned.');
    }
  };

  document.getElementById('saveSafetyBtn').onclick = async () => {
    const status = document.getElementById('safetyStatusSelect').value;
    const note = document.getElementById('safetyNoteInput').value.trim();
    const skip_timestamps = document.getElementById('skipTimestampsInput').value.split(',').map((s) => s.trim()).filter(Boolean);
    const existingIdx = appState.safety_overrides.findIndex((s) => s.title_id === title.id);
    const entry = { title_id: title.id, status, note, skip_timestamps, updated_by: getActor(), updated_at: new Date().toISOString() };
    if (existingIdx >= 0) appState.safety_overrides[existingIdx] = entry;
    else appState.safety_overrides.push(entry);
    title.safety_status = status;
    title.safety_summary = note;

    if (getAutoSync() && loadSettings().apiBase) {
      await api.saveSafety({ title_id: title.id, status, note, skip_timestamps });
      await syncFromServer(false);
    } else {
      markDirty();
    }
    toast(`Safety locked as ${status}.`);
    render();
  };

  document.getElementById('addToWatchlistBtn').onclick = async () => {
    if (!appState.watchlist.some((w) => w.title_id === title.id)) {
      appState.watchlist.unshift({ title_id: title.id, priority: 0, added_by: getActor(), notes: '', title });
    }
    if (getAutoSync() && loadSettings().apiBase) {
      await api.addWatchlist({ title_id: title.id, priority: 0, notes: '' });
      await syncFromServer(false);
    } else {
      markDirty();
    }
    toast('Added to Watchlist!');
    render();
  };

  document.getElementById('addToListSelect').onchange = async (e) => {
    const listId = Number(e.target.value);
    if (!listId) return;
    if (getAutoSync() && loadSettings().apiBase) {
      await api.updateList({ id: listId, add_title_id: title.id });
      await syncFromServer(false);
    } else {
      const list = appState.lists.find((l) => l.id === listId);
      if (list && !list.items.some((i) => i.title_id === title.id)) {
        list.items.push({ list_id: listId, title_id: title.id, rank_order: list.items.length + 1, note: '', title });
      }
      markDirty();
    }
    toast('Added to list.');
    e.target.value = '';
  };

  document.getElementById('logDiaryForm').onsubmit = async (e) => {
    e.preventDefault();
    const payload = {
      title_id: title.id,
      watched_date: document.getElementById('logDate').value,
      chelsea_rating: document.getElementById('logChelseaRating').value || null,
      haron_rating: document.getElementById('logHaronRating').value || null,
      tags: document.getElementById('logTags').value.split(',').map((t) => t.trim()).filter(Boolean),
      review_text: document.getElementById('logReview').value.trim(),
      spoiler: document.getElementById('logSpoiler').checked,
      remove_from_watchlist: document.getElementById('logRemoveWl').checked
    };
    if (getAutoSync() && loadSettings().apiBase) {
      await api.addDiary(payload);
      await syncFromServer(false);
    } else {
      appState.diary.unshift({ id: Date.now(), ...payload, rewatch: false, chelsea_like: false, haron_like: false, title });
      if (payload.remove_from_watchlist) {
        appState.watchlist = appState.watchlist.filter((w) => w.title_id !== title.id);
      }
      markDirty();
    }
    toast('Logged to Diary!');
    modal.classList.add('hidden');
    render();
  };
}

// ---------- Router & Boot ----------

function render() {
  const hash = location.hash.replace(/^#\/?/, '') || 'watchlist';
  currentRoute = ['watchlist', 'diary', 'lists', 'activity', 'stats', 'compare', 'pick', 'settings'].includes(hash)
    ? hash
    : 'watchlist';

  document.querySelectorAll('.nav-tab').forEach((tab) => {
    tab.classList.toggle('active', tab.dataset.route === currentRoute);
  });

  const main = document.getElementById('mainView');
  switch (currentRoute) {
    case 'watchlist': return renderWatchlist(main);
    case 'diary': return renderDiary(main);
    case 'lists': return renderLists(main);
    case 'activity': return renderActivity(main);
    case 'stats': return renderStats(main);
    case 'compare': return renderCompare(main);
    case 'pick': return renderPick(main);
    case 'settings': return renderSettings(main);
  }
}

function init() {
  // Theme
  const savedTheme = getTheme();
  document.documentElement.setAttribute('data-theme', savedTheme);
  const themeBtn = document.getElementById('themeToggleBtn');
  themeBtn.textContent = savedTheme === 'night-pink' ? 'Day Pink' : 'Night Pink';
  themeBtn.onclick = () => {
    const next = getTheme() === 'night-pink' ? 'light' : 'night-pink';
    setTheme(next);
    document.documentElement.setAttribute('data-theme', next);
    themeBtn.textContent = next === 'night-pink' ? 'Day Pink' : 'Night Pink';
  };

  // Actor toggle
  const applyActor = () => {
    const current = getActor();
    document.querySelectorAll('.actor-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.actor === current);
    });
  };
  applyActor();
  document.querySelectorAll('.actor-btn').forEach((btn) => {
    btn.onclick = () => {
      setActor(btn.dataset.actor);
      applyActor();
      toast(`Viewing as ${getActor()}`);
    };
  });

  // Search
  document.getElementById('globalSearchBtn').onclick = handleGlobalSearch;
  document.getElementById('globalSearchInput').onkeydown = (e) => {
    if (e.key === 'Enter') handleGlobalSearch();
  };

  // Sync controls
  document.getElementById('syncNowBtn').onclick = () => syncFromServer(true);
  document.getElementById('bannerSaveBtn').onclick = () => syncFromServer(true);
  document.getElementById('bannerDiffBtn').onclick = openDiffModal;

  // Close modals
  document.querySelectorAll('[data-close]').forEach((btn) => {
    btn.onclick = () => document.getElementById(btn.dataset.close)?.classList.add('hidden');
  });

  // Unsaved draft warning
  window.addEventListener('beforeunload', (e) => {
    if (dirty) {
      e.preventDefault();
      e.returnValue = '';
    }
  });

  window.addEventListener('hashchange', render);
  render();

  if (loadSettings().apiBase) {
    syncFromServer(false);
  }
}

init();
