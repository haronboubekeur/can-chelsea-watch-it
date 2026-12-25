import {
  loadPrefs, savePrefs, saveDraft, loadDraft, clearDraft, pushSnapshot, getSnapshots,
  recordServerResult, getServerReliability, apiRequest, tmdbRequest, dtddCheck,
} from './api.js';
import { pickForUs, planDoubleFeature } from './recommender.js';

const IMG = 'https://image.tmdb.org/t/p/w342';
const IMG_BACKDROP = 'https://image.tmdb.org/t/p/w1280';

const GENRES = [
  [16, 'Animation'], [10749, 'Romance'], [35, 'Comedy'],
  [9648, 'Mystery'], [10751, 'Comfort'], [878, 'Sci-Fi'],
];

const DTDD_CATEGORIES = ['Animals', 'General', 'Violence', 'Sexual Content', 'Substance Use', 'Mental Health', 'Sensory'];

const CATALOGS = [
  { key: 'trending', title: '✨ Trending This Week', path: '/trending', params: { type: 'all', window: 'week' }, type: 'mixed' },
  { key: 'now_playing', title: '🎀 Now Playing in Theaters', path: '/recent', params: { type: 'movie' }, type: 'movie' },
  { key: 'on_air', title: '📺 On Air TV Shows', path: '/recent', params: { type: 'tv' }, type: 'tv' },
  { key: 'top_movies', title: '🏆 Top Rated Movies', path: '/discover', params: { type: 'movie', sort_by: 'vote_average.desc', 'vote_count.gte': '400' }, type: 'movie' },
  { key: 'anime', title: '🌸 Animation & Anime', path: '/discover', params: { type: 'tv', with_genres: '16', sort_by: 'popularity.desc' }, type: 'tv' },
  { key: 'romance', title: '💕 Cozy Romance', path: '/discover', params: { type: 'movie', with_genres: '10749', sort_by: 'popularity.desc' }, type: 'movie' },
  { key: 'comedy', title: '😄 Feel-Good Comedy', path: '/discover', params: { type: 'movie', with_genres: '35', sort_by: 'popularity.desc' }, type: 'movie' },
];

const SERVERS = [
  { name: 'VidFast', base: 'https://vidfast.pro', movie: (b, id) => `${b}/movie/${id}`, tv: (b, id, s, e) => `${b}/tv/${id}/${s}/${e}` },
  { name: 'VidSrc', base: 'https://vidsrc.to', movie: (b, id) => `${b}/embed/movie/${id}`, tv: (b, id, s, e) => `${b}/embed/tv/${id}/${s}/${e}` },
  { name: 'EmbedSu', base: 'https://embed.su', movie: (b, id) => `${b}/embed/movie/${id}`, tv: (b, id, s, e) => `${b}/embed/tv/${id}/${s}/${e}` },
  { name: 'MultiEmbed', base: 'https://multiembed.mov', movie: (b, id) => `${b}/?video_id=${id}&tmdb=1`, tv: (b, id, s, e) => `${b}/?video_id=${id}&tmdb=1&s=${s}&e=${e}` },
];

let prefs = loadPrefs();
let state = { watchlist: [], diary: [], lists: [], list_items: [], safety_overrides: [], resume_state: [], episode_progress: [], activity: [] };
let dirty = false;
let undoTimer = null;

const $ = (s) => document.querySelector(s);
const esc = (v = '') => String(v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const arr = (v) => { try { const x = JSON.parse(v || '[]'); return Array.isArray(x) ? x : []; } catch { return []; } };

function toast(msg) {
  const el = $('#toast');
  if (!el) return;
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(undoTimer);
  undoTimer = setTimeout(() => el.classList.add('hidden'), 2400);
}

function showUndo(msg, onUndo) {
  const el = $('#toast');
  if (!el) return;
  el.innerHTML = `${esc(msg)} <button id="toast-undo-btn" type="button">Undo</button>`;
  el.classList.remove('hidden');
  clearTimeout(undoTimer);
  $('#toast-undo-btn').addEventListener('click', async () => {
    clearTimeout(undoTimer);
    el.classList.add('hidden');
    await onUndo();
  });
  undoTimer = setTimeout(() => el.classList.add('hidden'), 6000);
}

function applyChrome() {
  document.documentElement.dataset.theme = prefs.theme || 'day';
  $('#theme-toggle').textContent = prefs.theme === 'night' ? '☀️' : '🌙';
  document.querySelectorAll('.actor-btn').forEach((b) => b.classList.toggle('active', b.dataset.actor === prefs.actor));
}

function ruleForCategory(cat) {
  if (prefs.dtddRules?.[cat]) return prefs.dtddRules[cat];
  return cat === 'Animals' ? 'Block' : 'Off';
}

function safetyOf(id, type, fallback = 'Unknown') {
  const ov = state.safety_overrides.find((o) => Number(o.tmdb_id) === Number(id) && o.media_type === type);
  if (ov?.status) return ov.status;
  return fallback === 'Unvetted' ? 'Unknown' : fallback;
}

function skipsOf(id, type) {
  return arr(state.safety_overrides.find((o) => Number(o.tmdb_id) === Number(id) && o.media_type === type)?.skip_timestamps);
}

function isInWatchlist(id, type) {
  return state.watchlist.some((w) => w.actor === prefs.actor && Number(w.tmdb_id) === Number(id) && w.media_type === type);
}

function metaOf(item, type, id) {
  const region = prefs.region || 'DZ';
  const flat = item?.['watch/providers']?.results?.[region]?.flatrate || [];
  return {
    tmdb_id: Number(id || item?.tmdb_id || item?.id),
    media_type: type || item?.media_type || (item?.first_air_date ? 'tv' : 'movie'),
    title: item?.title || item?.name || 'Untitled',
    poster_path: item?.poster_path || null,
    backdrop_path: item?.backdrop_path || null,
    year: item?.year || (item?.release_date || item?.first_air_date || '').slice(0, 4),
    runtime: item?.runtime || item?.episode_run_time?.[0] || null,
    genres: item?.genres || [],
    providers: flat.map((p) => p.provider_name),
    vote_average: item?.vote_average || null,
  };
}

async function refresh() {
  try {
    state = await apiRequest('/api/bootstrap');
    pushSnapshot(state);
    renderUpNext();
  } catch {}
}

function renderUpNext() {
  const strip = $('#up-next-strip');
  const items = [
    ...state.resume_state.slice(0, 4).map((r) => ({ ...r, tag: `S${r.season}E${r.episode}` })),
    ...state.watchlist.filter((w) => w.actor === prefs.actor && w.pinned).slice(0, 4).map((p) => ({ ...p, tag: 'Pinned' })),
  ];
  if (!items.length) return strip.classList.add('hidden');
  strip.classList.remove('hidden');
  strip.innerHTML = `<div class="up-next-row">${items.map((i) => `<div class="up-next-pill" data-open="${i.media_type}:${i.tmdb_id}">${i.poster_path ? `<img src="${IMG + i.poster_path}" alt="" />` : ''}<strong>${esc(i.title)}</strong> <small>${i.tag}</small></div>`).join('')}</div>`;
  strip.querySelectorAll('[data-open]').forEach((el) => el.addEventListener('click', () => {
    const [t, id] = el.dataset.open.split(':');
    openDetail(t, Number(id));
  }));
}

function cardHTML(item) {
  const type = item.media_type || (item.first_air_date ? 'tv' : 'movie');
  const id = item.tmdb_id || item.id;
  const title = item.title || item.name || 'Untitled';
  const year = item.year || (item.release_date || item.first_air_date || '').slice(0, 4);
  const safety = safetyOf(id, type, item.safety_status || 'Unknown');
  const saved = isInWatchlist(id, type);
  return `<article class="media-card" data-type="${type}" data-id="${id}">
    <div class="poster-wrap" data-open="${type}:${id}">
      ${item.poster_path ? `<img src="${IMG + item.poster_path}" loading="lazy" alt="${esc(title)}" />` : ''}
      <span class="badge badge-${safety} poster-badge">${safety}</span>
      <div class="card-actions">
        <button data-act="watch">▶</button>
        <button data-act="wl">${saved ? '✓WL' : '+WL'}</button>
        <button data-act="log">Log</button>
      </div>
    </div>
    <div class="card-body"><div class="card-title">${esc(title)}</div><div class="card-meta"><span>${year || '—'}</span><span>${type.toUpperCase()}</span></div></div>
  </article>`;
}

function bindCards(root, map) {
  root.querySelectorAll('[data-open]').forEach((el) => el.addEventListener('click', (e) => {
    if (e.target.closest('.card-actions')) return;
    const [t, id] = el.dataset.open.split(':');
    openDetail(t, Number(id));
  }));
  root.querySelectorAll('.card-actions button').forEach((btn) => btn.addEventListener('click', async (e) => {
    e.stopPropagation();
    const card = btn.closest('.media-card');
    const type = card.dataset.type;
    const id = Number(card.dataset.id);
    const meta = metaOf(map.get(`${type}:${id}`) || { title: card.querySelector('.card-title').textContent }, type, id);
    try {
      if (btn.dataset.act === 'watch') return openDetail(type, id, true);
      if (btn.dataset.act === 'log') return openLog(meta);
      if (btn.dataset.act === 'wl') {
        const existing = state.watchlist.find((w) => w.actor === prefs.actor && Number(w.tmdb_id) === id && w.media_type === type);
        if (existing) {
          await apiRequest(`/api/watchlist/${existing.id}`, { method: 'DELETE' });
          await refresh();
          route();
          showUndo(`Removed "${meta.title}"`, async () => {
            await apiRequest('/api/watchlist', { method: 'POST', body: JSON.stringify(existing) });
            await refresh();
            route();
          });
        } else {
          await apiRequest('/api/watchlist', { method: 'POST', body: JSON.stringify(meta) });
          toast('Saved to Watchlist');
          await refresh();
          route();
        }
      }
    } catch (err) { toast(err.message); }
  }));
}

async function route() {
  const name = (location.hash || '#/browse').replace(/^#\//, '').split('?')[0] || 'browse';
  document.querySelectorAll('.sub-nav a').forEach((a) => a.classList.toggle('active', a.dataset.route === name));
  const views = { browse: viewBrowse, watchlist: viewWatchlist, diary: viewDiary, lists: viewLists, pick: viewPick, compare: viewCompare, stats: viewStats, activity: viewActivity, settings: viewSettings };
  return (views[name] || viewBrowse)();
}

async function viewBrowse() {
  $('#app').innerHTML = `
    <div id="hero-slot"></div>
    <div class="chip-row" id="genre-chips">
      <button class="chip active" data-cat="">Home</button>
      <button class="chip" data-cat="movies">Movies</button>
      <button class="chip" data-cat="tv">TV Shows</button>
      ${GENRES.map(([id, n]) => `<button class="chip" data-g="${id}">${n}</button>`).join('')}
    </div>
    <div id="shelves"><div class="panel">Loading catalogs...</div></div>`;
  const shelves = $('#shelves');
  const map = new Map();

  const openCatalogGrid = async (title, path, baseParams, forcedType) => {
    let page = 1;
    let items = [];
    const drawGrid = () => {
      const m = new Map();
      items.forEach((i) => {
        const t = forcedType === 'mixed' ? (i.media_type || (i.first_air_date ? 'tv' : 'movie')) : forcedType;
        m.set(`${t}:${i.id}`, { ...i, media_type: t });
      });
      shelves.innerHTML = `<section class="shelf"><div class="shelf-head"><h2>${esc(title)}</h2><button class="see-all-btn" id="cat-back">← Back</button></div><div class="grid-cards">${items.map((i) => cardHTML({ ...i, media_type: forcedType === 'mixed' ? (i.media_type || (i.first_air_date ? 'tv' : 'movie')) : forcedType })).join('')}</div><div class="load-more-wrap"><button id="cat-more" class="btn-primary">Load More</button></div></section>`;
      bindCards(shelves, m);
      $('#cat-back').addEventListener('click', viewBrowse);
      $('#cat-more').addEventListener('click', async () => {
        page += 1;
        const next = await tmdbRequest(path, { ...baseParams, page });
        items = [...items, ...(next.results || [])];
        drawGrid();
      });
    };
    const data = await tmdbRequest(path, { ...baseParams, page });
    items = data.results || [];
    drawGrid();
  };

  try {
    const responses = await Promise.all(CATALOGS.map((c) => tmdbRequest(c.path, c.params).catch(() => ({ results: [] }))));
    const hero = (responses[0]?.results || []).find((i) => i.backdrop_path);
    if (hero) {
      const hType = hero.media_type || (hero.first_air_date ? 'tv' : 'movie');
      const hSafety = safetyOf(hero.id, hType, 'Unknown');
      $('#hero-slot').innerHTML = `<section class="hero-banner" style="background-image:url('${IMG_BACKDROP}${hero.backdrop_path}')"><div class="hero-content"><span class="hero-kicker">Featured #1</span><h1 class="hero-title">${esc(hero.title || hero.name)}</h1><div class="hero-meta">${hType.toUpperCase()} • ★ ${hero.vote_average ? Number(hero.vote_average).toFixed(1) : '—'} • <span class="badge badge-${hSafety}">${hSafety}</span></div><p class="hero-overview">${esc(hero.overview || '')}</p><div class="hero-actions"><button class="btn-primary" id="hero-play">▶ Play</button><button class="btn-soft" id="hero-info">Details</button><button class="btn-soft" id="hero-wl">${isInWatchlist(hero.id, hType) ? '✓ Watchlist' : '+ Watchlist'}</button></div></div></section>`;
      $('#hero-play').addEventListener('click', () => openDetail(hType, hero.id, true));
      $('#hero-info').addEventListener('click', () => openDetail(hType, hero.id, false));
      $('#hero-wl').addEventListener('click', async () => {
        await apiRequest('/api/watchlist', { method: 'POST', body: JSON.stringify(metaOf(hero, hType, hero.id)) });
        toast('Saved to Watchlist');
        await refresh();
        route();
      });
    }

    let html = '';
    CATALOGS.forEach((cat, idx) => {
      const list = (responses[idx]?.results || []).slice(0, 16);
      if (!list.length) return;
      list.forEach((i) => {
        const t = cat.type === 'mixed' ? (i.media_type || (i.first_air_date ? 'tv' : 'movie')) : cat.type;
        map.set(`${t}:${i.id}`, { ...i, media_type: t });
      });
      html += `<section class="shelf"><div class="shelf-head"><h2>${cat.title}</h2><button class="see-all-btn" data-see="${cat.key}">See All →</button></div><div class="carousel">${list.map((i) => cardHTML({ ...i, media_type: cat.type === 'mixed' ? (i.media_type || (i.first_air_date ? 'tv' : 'movie')) : cat.type })).join('')}</div></section>`;
    });
    shelves.innerHTML = html || `<div class="panel">Add <code>TMDB_API_KEY</code> to your Worker secrets to load shelves.</div>`;
    bindCards(shelves, map);
    shelves.querySelectorAll('[data-see]').forEach((b) => b.addEventListener('click', () => {
      const cat = CATALOGS.find((c) => c.key === b.dataset.see);
      if (cat) openCatalogGrid(cat.title, cat.path, cat.params, cat.type);
    }));
  } catch (err) {
    shelves.innerHTML = `<div class="panel">Could not load catalogs: ${esc(err.message)}</div>`;
  }

  $('#genre-chips').querySelectorAll('.chip').forEach((c) => c.addEventListener('click', () => {
    $('#genre-chips').querySelectorAll('.chip').forEach((x) => x.classList.remove('active'));
    c.classList.add('active');
    if (c.dataset.cat === 'movies') return openCatalogGrid('🎬 Movies', '/discover', { type: 'movie', sort_by: 'popularity.desc' }, 'movie');
    if (c.dataset.cat === 'tv') return openCatalogGrid('📺 TV Shows', '/discover', { type: 'tv', sort_by: 'popularity.desc' }, 'tv');
    if (c.dataset.g) return openCatalogGrid(`✨ ${c.textContent}`, '/discover', { type: 'movie', with_genres: c.dataset.g, sort_by: 'popularity.desc' }, 'movie');
    viewBrowse();
  }));
}

function viewWatchlist() {
  const region = prefs.region || 'DZ';
  const myItems = () => state.watchlist.filter((w) => w.actor === prefs.actor);
  const allGenres = [...new Set(myItems().flatMap((w) => arr(w.genres).map((g) => (typeof g === 'string' ? g : g.name))))].filter(Boolean).sort();
  const allDecades = [...new Set(myItems().map((w) => (w.year ? `${String(w.year).slice(0, 3)}0s` : '')).filter(Boolean))].sort().reverse();
  const allProviders = [...new Set(myItems().flatMap((w) => arr(w.providers)))].filter(Boolean).sort();

  $('#app').innerHTML = `
    <div class="panel">
      <div class="shelf-head">
        <h2>🎀 Watchlist (${prefs.actor})</h2>
        <div style="display:flex;gap:6px">
          <button id="wl-view-toggle" class="btn-soft">${prefs.wlView === 'list' ? '▦ Grid' : '☰ List'}</button>
          <button id="wl-shuf" class="btn-primary">🎲 Pick for us</button>
        </div>
      </div>
      <div class="filter-bar">
        <input id="wl-q" type="search" placeholder="Search watchlist..." style="flex:1;min-width:150px" />
        <select id="wl-type"><option value="">All types</option><option value="movie">Movies</option><option value="tv">TV</option></select>
        <select id="wl-genre"><option value="">All genres</option>${allGenres.map((g) => `<option>${esc(g)}</option>`).join('')}</select>
        <select id="wl-dec"><option value="">All decades</option>${allDecades.map((d) => `<option>${d}</option>`).join('')}</select>
        <select id="wl-rt"><option value="">Any runtime</option><option value="90">≤ 90m</option><option value="120">≤ 120m</option><option value="150">≤ 150m</option></select>
        ${allProviders.length ? `<select id="wl-prov"><option value="">Any service (${region})</option>${allProviders.map((p) => `<option>${esc(p)}</option>`).join('')}</select>` : ''}
        <select id="wl-safe"><option value="">Any safety</option><option value="Safe">Safe</option><option value="no-unsafe">Hide Unsafe</option><option value="Unknown">Unknown</option></select>
        <select id="wl-sort"><option value="added">Date added</option><option value="release">Release date</option><option value="title">Title</option><option value="score">TMDB score</option><option value="runtime">Runtime</option></select>
      </div>
    </div>
    <div id="wl-out"></div>`;

  const getFiltered = () => {
    const q = $('#wl-q').value.trim().toLowerCase();
    const type = $('#wl-type').value, genre = $('#wl-genre').value, dec = $('#wl-dec').value;
    const maxRt = Number($('#wl-rt').value || 0), prov = $('#wl-prov')?.value || '', safe = $('#wl-safe').value, sort = $('#wl-sort').value;
    let items = myItems().filter((w) => {
      if (q && !(w.title || '').toLowerCase().includes(q) && !(w.note || '').toLowerCase().includes(q)) return false;
      if (type && w.media_type !== type) return false;
      if (genre && !arr(w.genres).some((g) => (typeof g === 'string' ? g : g.name) === genre)) return false;
      if (dec && (!w.year || `${String(w.year).slice(0, 3)}0s` !== dec)) return false;
      if (maxRt && w.runtime && w.runtime > maxRt) return false;
      if (prov && !arr(w.providers).includes(prov)) return false;
      const st = safetyOf(w.tmdb_id, w.media_type, w.safety_status || 'Unknown');
      if (safe === 'Safe' && st !== 'Safe') return false;
      if (safe === 'no-unsafe' && st === 'Unsafe') return false;
      if (safe === 'Unknown' && st !== 'Unknown' && st !== 'Unvetted') return false;
      return true;
    });
    items.sort((a, b) => {
      if (b.pinned !== a.pinned) return (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0);
      if (sort === 'title') return (a.title || '').localeCompare(b.title || '');
      if (sort === 'release') return String(b.year || '').localeCompare(String(a.year || ''));
      if (sort === 'score') return Number(b.vote_average || 0) - Number(a.vote_average || 0);
      if (sort === 'runtime') return Number(a.runtime || 9999) - Number(b.runtime || 9999);
      return String(b.added_at || '').localeCompare(String(a.added_at || ''));
    });
    return items;
  };

  const draw = () => {
    const items = getFiltered();
    const out = $('#wl-out');
    if (!items.length) {
      out.innerHTML = `<div class="panel" style="text-align:center">Your watchlist is empty or no titles match those filters.</div>`;
      return;
    }
    if (prefs.wlView === 'list') {
      out.innerHTML = `<div class="watchlist-list">${items.map((w) => {
        const st = safetyOf(w.tmdb_id, w.media_type, w.safety_status || 'Unknown');
        return `<div class="wl-row" data-open="${w.media_type}:${w.tmdb_id}">${w.poster_path ? `<img src="${IMG + w.poster_path}" alt="" />` : ''}<div class="wl-row-body"><div class="wl-row-title">${w.pinned ? '📌 ' : ''}${esc(w.title)} <span class="badge badge-${st}">${st}</span></div><div class="wl-row-meta">${w.year || '—'} • ${w.media_type.toUpperCase()} • ${w.runtime ? `${w.runtime}m` : '—'} • ★ ${w.vote_average ? Number(w.vote_average).toFixed(1) : '—'}${w.note ? ` • “${esc(w.note)}”` : ''}</div></div><div class="wl-row-actions"><button class="btn-soft" data-pin="${w.id}:${w.pinned ? 0 : 1}">${w.pinned ? 'Unpin' : 'Pin'}</button><button class="btn-soft" data-rm="${w.id}">Remove</button></div></div>`;
      }).join('')}</div>`;
      out.querySelectorAll('[data-open]').forEach((el) => el.addEventListener('click', (e) => { if (!e.target.closest('.wl-row-actions')) { const [t, id] = el.dataset.open.split(':'); openDetail(t, Number(id)); } }));
      out.querySelectorAll('[data-pin]').forEach((b) => b.addEventListener('click', async () => { const [id, pin] = b.dataset.pin.split(':'); await apiRequest(`/api/watchlist/${id}`, { method: 'PATCH', body: JSON.stringify({ pinned: Boolean(Number(pin)) }) }); await refresh(); draw(); }));
      out.querySelectorAll('[data-rm]').forEach((b) => b.addEventListener('click', async () => {
        const item = items.find((x) => String(x.id) === b.dataset.rm);
        await apiRequest(`/api/watchlist/${b.dataset.rm}`, { method: 'DELETE' });
        await refresh(); draw();
        if (item) showUndo(`Removed "${item.title}"`, async () => { await apiRequest('/api/watchlist', { method: 'POST', body: JSON.stringify(item) }); await refresh(); draw(); });
      }));
    } else {
      const m = new Map(); items.forEach((i) => m.set(`${i.media_type}:${i.tmdb_id}`, i));
      out.innerHTML = `<div class="grid-cards">${items.map(cardHTML).join('')}</div>`;
      bindCards(out, m);
    }
  };

  $('#wl-view-toggle').addEventListener('click', () => { prefs.wlView = prefs.wlView === 'list' ? 'grid' : 'list'; savePrefs(prefs); viewWatchlist(); });
  $('#wl-shuf').addEventListener('click', () => { const items = getFiltered(); if (!items.length) return toast('No matching titles'); const pick = items[Math.floor(Math.random() * items.length)]; openDetail(pick.media_type, pick.tmdb_id); });
  ['wl-q', 'wl-type', 'wl-genre', 'wl-dec', 'wl-rt', 'wl-prov', 'wl-safe', 'wl-sort'].forEach((id) => { const el = $(`#${id}`); if (el) el.addEventListener(id === 'wl-q' ? 'input' : 'change', draw); });
  draw();
}

function viewDiary() {
  const rows = state.diary.filter((d) => d.actor === prefs.actor);
  const tags = [...new Set(rows.flatMap((e) => arr(e.tags)))];
  $('#app').innerHTML = `<div class="panel"><h2>📔 Diary (${prefs.actor})</h2><div class="chip-row" id="d-tags"><button class="chip active" data-t="">All</button>${tags.map((t) => `<button class="chip" data-t="${esc(t)}">#${esc(t)}</button>`).join('')}</div></div><div id="d-list"></div>`;
  const draw = (tag = '') => {
    const groups = {};
    rows.filter((e) => !tag || arr(e.tags).includes(tag)).forEach((e) => (groups[(e.watched_date || '').slice(0, 7)] ||= []).push(e));
    $('#d-list').innerHTML = Object.entries(groups).sort((a, b) => b[0].localeCompare(a[0])).map(([m, list]) => `<div class="panel"><h3>${m}</h3>${list.map((e) => {
      const t = arr(e.tags);
      const sent = t.find((x) => x.startsWith('sentiment:'))?.replace('sentiment:', '') || '';
      return `<div style="display:flex;justify-content:space-between;padding:8px 0;border-bottom:1px solid var(--border)"><div><strong>${esc(e.title)}</strong> <small>${e.watched_date}</small> ${e.rewatch ? '<span class="badge badge-Safe">Rewatch</span>' : ''} ${sent ? `<span class="chip">${esc(sent)}</span>` : ''} ${e.liked ? '❤️' : ''} ${e.rating ? `${e.rating}★` : ''} ${e.review ? `<p class="${e.spoiler ? 'spoiler-blur' : ''}" onclick="this.classList.add('revealed')">${esc(e.review)}</p>` : ''}</div><button class="btn-soft" data-del="${e.id}">Delete</button></div>`;
    }).join('')}</div>`).join('') || '<div class="panel">No diary entries yet.</div>';
    document.querySelectorAll('[data-del]').forEach((b) => b.addEventListener('click', async () => { await apiRequest(`/api/diary/${b.dataset.del}`, { method: 'DELETE' }); await refresh(); viewDiary(); }));
  };
  $('#d-tags').querySelectorAll('.chip').forEach((c) => c.addEventListener('click', () => { $('#d-tags').querySelectorAll('.chip').forEach((x) => x.classList.remove('active')); c.classList.add('active'); draw(c.dataset.t); }));
  draw();
}

function viewLists() {
  $('#app').innerHTML = `<div class="panel"><h2>📚 Lists</h2><div class="filter-bar"><input id="ln" placeholder="Name (e.g. Date night)"/><input id="ld" placeholder="Description" style="flex:1"/><label><input type="checkbox" id="lr"/> Ranked</label><button id="lc" class="btn-primary">Create</button></div></div><div id="lo"></div>`;
  $('#lc').addEventListener('click', async () => { if (!$('#ln').value.trim()) return; await apiRequest('/api/lists', { method: 'POST', body: JSON.stringify({ name: $('#ln').value.trim(), description: $('#ld').value, is_ranked: $('#lr').checked }) }); await refresh(); viewLists(); });
  $('#lo').innerHTML = state.lists.map((l) => {
    const items = state.list_items.filter((i) => i.list_id === l.id).sort((a, b) => a.position - b.position);
    return `<div class="panel"><div style="display:flex;justify-content:space-between"><strong>${esc(l.name)}</strong><button class="btn-soft" data-dl="${l.id}">Delete</button></div>${items.map((it, idx) => `<div style="display:flex;justify-content:space-between;padding:6px 0;border-bottom:1px solid var(--border)"><span>${l.is_ranked ? `#${idx + 1} ` : ''}${esc(it.title)}</span><span>${l.is_ranked ? `<button class="btn-soft" data-mv="${l.id}:${idx}:-1">↑</button><button class="btn-soft" data-mv="${l.id}:${idx}:1">↓</button>` : ''}<button class="btn-soft" data-ri="${it.id}">✕</button></span></div>`).join('')}</div>`;
  }).join('');
  document.querySelectorAll('[data-dl]').forEach((b) => b.addEventListener('click', async () => { await apiRequest(`/api/lists/${b.dataset.dl}`, { method: 'DELETE' }); await refresh(); viewLists(); }));
  document.querySelectorAll('[data-ri]').forEach((b) => b.addEventListener('click', async () => { await apiRequest(`/api/list-items/${b.dataset.ri}`, { method: 'DELETE' }); await refresh(); viewLists(); }));
  document.querySelectorAll('[data-mv]').forEach((b) => b.addEventListener('click', async () => { const [lid, idx, d] = b.dataset.mv.split(':').map(Number); const items = state.list_items.filter((i) => i.list_id === lid).sort((a, b) => a.position - b.position); const t = idx + d; if (t < 0 || t >= items.length) return; [items[idx], items[t]] = [items[t], items[idx]]; await apiRequest(`/api/lists/${lid}/reorder`, { method: 'POST', body: JSON.stringify({ item_ids: items.map((i) => i.id) }) }); await refresh(); viewLists(); }));
}

function viewPick() {
  $('#app').innerHTML = `<div class="panel"><h2>🎀 Pick for Us</h2><div class="filter-bar"><label><input type="checkbox" id="ps" checked/> Safe</label><input id="pm" type="number" value="120" style="width:85px"/> min <input id="pg" placeholder="Genre"/><button id="pgo" class="btn-primary">Pick</button></div><div id="po"></div></div><div class="panel"><h3>🍿 Double Feature</h3><input id="dm" type="number" value="210" style="width:90px"/> <button id="dgo" class="btn-soft">Pair</button><div id="do"></div></div>`;
  const run = () => { const r = pickForUs(state.watchlist, { safeOnly: $('#ps').checked, maxRuntime: +$('#pm').value, genre: $('#pg').value }); $('#po').innerHTML = r.slice(0, 6).map((x, i) => `<div>#${i + 1} <strong>${esc(x.title)}</strong> (${x.runtime || '?'}m)</div>`).join('') || 'No matches.'; };
  $('#pgo').addEventListener('click', run);
  $('#dgo').addEventListener('click', () => { const p = planDoubleFeature(state.watchlist, +$('#dm').value); $('#do').innerHTML = p.map((x) => `<div>🎬 ${esc(x.a.title)} + ${esc(x.b.title)} = ${x.total}m</div>`).join('') || 'No pairs.'; });
  run();
}

function viewCompare() {
  const mapA = new Map(state.diary.filter((d) => d.actor === 'Profile A' && d.rating != null).map((d) => [`${d.media_type}:${d.tmdb_id}`, d]));
  const shared = state.diary.filter((d) => d.actor === 'Profile B' && d.rating != null && mapA.has(`${d.media_type}:${d.tmdb_id}`)).map((b) => ({ title: b.title, a: mapA.get(`${b.media_type}:${b.tmdb_id}`).rating, b: b.rating }));
  const compat = shared.length ? Math.round((1 - shared.reduce((s, x) => s + Math.abs(x.a - x.b), 0) / (shared.length * 4.5)) * 100) : 0;
  $('#app').innerHTML = `<div class="panel"><h2>💞 Compare</h2><div class="stats-grid"><div class="stat-box"><div class="stat-val">${shared.length}</div><div>Shared</div></div><div class="stat-box"><div class="stat-val">${compat}%</div><div>Match</div></div></div>${shared.map((s) => `<div style="display:flex;justify-content:space-between;padding:6px 0;border-bottom:1px solid var(--border)"><span>${esc(s.title)}</span><span>A ${s.a}★ • B ${s.b}★</span></div>`).join('')}</div>`;
}

function viewStats() {
  const rows = state.diary.filter((d) => d.actor === prefs.actor);
  const hours = Math.round(rows.reduce((s, e) => s + (e.runtime || 95), 0) / 60);
  const rated = rows.filter((e) => e.rating != null);
  const avg = rated.length ? (rated.reduce((s, e) => s + Number(e.rating), 0) / rated.length).toFixed(2) : '—';
  const genreCounts = {};
  rows.forEach((r) => arr(r.genres).forEach((g) => { const n = typeof g === 'string' ? g : g.name; if (n) genreCounts[n] = (genreCounts[n] || 0) + 1; }));
  const topGenres = Object.entries(genreCounts).sort((a, b) => b[1] - a[1]).slice(0, 5);
  const favs = prefs.favorites?.[prefs.actor] || [];
  $('#app').innerHTML = `
    <div class="panel"><h2>📊 Profile & Stats (${prefs.actor})</h2><div class="stats-grid"><div class="stat-box"><div class="stat-val">${rows.length}</div><div>Titles Watched</div></div><div class="stat-box"><div class="stat-val">${hours}h</div><div>Hours</div></div><div class="stat-box"><div class="stat-val">${avg}</div><div>Avg ★</div></div></div><h3>Top Genres</h3><div class="pill-row">${topGenres.map(([g, n]) => `<span class="chip">${esc(g)} (${n})</span>`).join('') || '<small>Log titles to see genres.</small>'}</div></div>
    <div class="panel"><h3>💖 Four Favorites</h3><div class="grid-cards">${favs.length ? favs.map(cardHTML).join('') : '<small>Open any title and tap ☆ Favorite to pin up to 4 favorites.</small>'}</div></div>`;
}

function viewActivity() {
  $('#app').innerHTML = `<div class="panel"><h2>🕒 Activity</h2>${state.activity.map((a) => `<div style="padding:8px 0;border-bottom:1px solid var(--border)">${esc(a.summary)} <small>${a.created_at}</small></div>`).join('') || 'None.'}</div>`;
}

function viewSettings() {
  $('#app').innerHTML = `
    <div class="panel">
      <h2>⚙️ Preferences</h2>
      <div class="filter-bar">
        <label>Region <input id="sr" value="${esc(prefs.region || 'DZ')}" style="width:80px"/></label>
        <label>Player Override <input id="sd" value="${esc(prefs.domainOverride)}" style="width:260px"/></label>
        <label><input type="checkbox" id="sa" ${prefs.autoSave ? 'checked' : ''}/> Auto-Save</label>
      </div>
      <h3>🛡 DTDD Content Warning Rules</h3>
      <div class="filter-bar">${DTDD_CATEGORIES.map((cat) => `<label>${cat} <select data-cat="${cat}">${['Block', 'Warn', 'Off'].map((r) => `<option ${ruleForCategory(cat) === r ? 'selected' : ''}>${r}</option>`).join('')}</select></label>`).join('')}</div>
      <button id="ss" class="btn-primary">Save</button>
    </div>
    <div class="panel">
      <h3>💾 Backup (JSON)</h3>
      <div class="filter-bar">
        <button id="exp" class="btn-soft">Export JSON</button>
        <label class="btn-soft" style="cursor:pointer">Import JSON <input type="file" id="imp-j" accept=".json" hidden/></label>
      </div>
      <small>Snapshots: ${getSnapshots().length}/5</small>
    </div>`;
  $('#ss').addEventListener('click', () => {
    prefs.region = ($('#sr').value.trim() || 'DZ').toUpperCase();
    prefs.domainOverride = $('#sd').value.trim();
    prefs.autoSave = $('#sa').checked;
    document.querySelectorAll('[data-cat]').forEach((sel) => { prefs.dtddRules[sel.dataset.cat] = sel.value; });
    savePrefs(prefs);
    toast('Saved');
  });
  $('#exp').addEventListener('click', async () => { const d = await apiRequest('/api/export'); const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([JSON.stringify(d, null, 2)], { type: 'application/json' })); a.download = 'ccwi-backup.json'; a.click(); });
  $('#imp-j').addEventListener('change', async (e) => { if (!e.target.files[0]) return; await apiRequest('/api/import', { method: 'POST', body: await e.target.files[0].text() }); toast('Imported'); await refresh(); route(); });
}

function openModal(html) { $('#modal-content').innerHTML = html; $('#modal-root').classList.remove('hidden'); }
function closeModal() { $('#modal-root').classList.add('hidden'); $('#modal-card').classList.remove('theater'); $('#modal-content').innerHTML = ''; }

async function openDetail(type, id, auto = false) {
  openModal('<p>Loading...</p>');
  try {
    const d = await tmdbRequest('/details', { type, id });
    const meta = metaOf(d, type, id);
    const title = meta.title;
    const imdbId = d.external_ids?.imdb_id || '';
    const dtdd = await dtddCheck(title, { year: meta.year, imdb: imdbId, tmdb: String(id) });
    const safety = safetyOf(id, type, dtdd.status || 'Unknown');
    const skips = skipsOf(id, type);
    const res = state.resume_state.find((r) => Number(r.tmdb_id) === id && r.media_type === type) || { season: 1, episode: 1, preferred_server: 'VidFast' };
    let srvName = res.preferred_server, s = res.season, e = res.episode;

    const favs = prefs.favorites?.[prefs.actor] || [];
    const isFav = favs.some((f) => Number(f.tmdb_id) === id && f.media_type === type);

    const draw = () => {
      const srv = SERVERS.find((x) => x.name === srvName) || SERVERS[0];
      const base = prefs.domainOverride || srv.base;
      const url = type === 'tv' ? srv.tv(base, id, s, e) : srv.movie(base, id);
      const rel = getServerReliability();
      const triggersHtml = (dtdd.triggers || []).slice(0, 12).map((t) => {
        const rule = ruleForCategory(t.category);
        return `<div><strong>${esc(t.topic)}</strong> <small>(${esc(t.category)} • ${rule})</small> — Yes ${t.yes} / No ${t.no}</div>`;
      }).join('');

      openModal(`
        <h2>${esc(title)} <small>(${meta.year || '—'})</small> <span class="badge badge-${safety}">${safety}</span></h2>
        <p>${esc(d.overview || '')}</p>
        <div class="pill-row">
          <button id="m-wl" class="btn-soft">${isInWatchlist(id, type) ? '✓ Watchlist' : '+ Watchlist'}</button>
          <button id="m-fav" class="btn-soft">${isFav ? '💖 Favorited' : '☆ Favorite'}</button>
          <button id="m-log" class="btn-primary">Log</button>
          <button id="m-th" class="btn-soft">🎭 Theater</button>
          <a href="${url}" target="_blank" rel="noopener" class="btn-soft" style="text-decoration:none">Open</a>
        </div>
        <div class="pill-row">${SERVERS.map((x) => `<button class="chip ${srvName === x.name ? 'active' : ''}" data-s="${x.name}">${x.name}${rel[x.name] ? ` ${Math.round(rel[x.name].score * 100)}%` : ''}</button>`).join('')}</div>
        <div class="player-wrap"><iframe src="${url}" allowfullscreen allow="autoplay; encrypted-media"></iframe></div>
        ${type === 'tv' ? `<div class="filter-bar"><input id="ts" type="number" min="1" value="${s}" style="width:65px"/><input id="te" type="number" min="1" value="${e}" style="width:65px"/><button id="tgo" class="btn-soft">Mark Episode Watched</button><button id="tn" class="btn-primary">Next Episode →</button></div>` : ''}
        <div class="panel">
          <strong>🛡 DoesTheDogDie (${dtdd.matched ? esc(dtdd.name || title) : 'No match — Unknown'})</strong>
          <div style="margin:6px 0">${triggersHtml || '<small>No confident votes yet (Unknown).</small>'}</div>
          <div class="filter-bar" style="margin-top:8px"><select id="ss">${['Unknown', 'Safe', 'Caution', 'Unsafe'].map((st) => `<option ${safety === st ? 'selected' : ''}>${st}</option>`).join('')}</select><input id="sn" placeholder="Override note" style="flex:1"/><button id="sv" class="btn-primary">Save</button></div>
          <div class="filter-bar" style="margin:0"><input id="k1" placeholder="12:10" style="width:75px"/><input id="k2" placeholder="12:45" style="width:75px"/><input id="k3" placeholder="Skip note" style="flex:1"/><button id="ka" class="btn-soft">+ Skip</button></div>
          ${skips.map((k) => `<div>⏩ ${esc(k.start)}–${esc(k.end)} — ${esc(k.note)}</div>`).join('')}
        </div>`);

      $('#m-th').addEventListener('click', () => $('#modal-card').classList.toggle('theater'));
      $('#m-wl').addEventListener('click', async () => { await apiRequest('/api/watchlist', { method: 'POST', body: JSON.stringify(meta) }); toast('Saved to Watchlist'); await refresh(); draw(); });
      $('#m-fav').addEventListener('click', () => {
        const cur = [...(prefs.favorites?.[prefs.actor] || [])];
        const idx = cur.findIndex((f) => Number(f.tmdb_id) === id && f.media_type === type);
        if (idx >= 0) cur.splice(idx, 1);
        else { if (cur.length >= 4) cur.pop(); cur.unshift(meta); }
        prefs.favorites[prefs.actor] = cur;
        savePrefs(prefs);
        toast(idx >= 0 ? 'Removed favorite' : 'Pinned to Favorites');
        draw();
      });
      $('#m-log').addEventListener('click', () => openLog(meta));
      $('#modal-content').querySelectorAll('[data-s]').forEach((b) => b.addEventListener('click', () => { srvName = b.dataset.s; recordServerResult(srvName, true); draw(); }));
      if (type === 'tv') {
        const saveEp = async () => {
          await apiRequest('/api/episode-progress', { method: 'POST', body: JSON.stringify({ tmdb_id: id, season: s, episode: e, watched: true }) });
          await apiRequest('/api/resume', { method: 'POST', body: JSON.stringify({ title_meta: meta, tmdb_id: id, media_type: 'tv', season: s, episode: e, preferred_server: srvName }) });
          await refresh();
          toast(`Continue Watching: S${s}E${e}`);
        };
        $('#tgo').addEventListener('click', async () => { s = +$('#ts').value; e = +$('#te').value; await saveEp(); draw(); });
        $('#tn').addEventListener('click', async () => { e += 1; await saveEp(); draw(); });
      }
      $('#sv').addEventListener('click', async () => { await apiRequest('/api/safety-override', { method: 'POST', body: JSON.stringify({ ...meta, status: $('#ss').value, note: $('#sn').value, skip_timestamps: skips }) }); toast('Saved'); await refresh(); });
      $('#ka').addEventListener('click', async () => {
        const next = [...skips, { start: $('#k1').value, end: $('#k2').value, note: $('#k3').value }];
        await apiRequest('/api/safety-override', { method: 'POST', body: JSON.stringify({ ...meta, status: $('#ss').value, note: $('#sn').value, skip_timestamps: next }) });
        skips.push(next.at(-1)); toast('Skip added'); draw();
      });
      if (auto) recordServerResult(srvName, true);
    };
    draw();
  } catch (err) {
    openModal(`<p>Could not load title: ${esc(err.message)}</p>`);
  }
}

function openLog(meta, opts = {}) {
  const isCompleted = Boolean(opts.completed);
  openModal(`
    <h2>📔 Log "${esc(meta.title)}"</h2>
    <div style="display:grid;gap:10px;max-width:460px">
      <label>Watch date <input id="ld" type="date" value="${new Date().toISOString().slice(0, 10)}" /></label>
      <div class="pill-row">
        <button type="button" class="chip" data-sent="loved">💖 Loved</button>
        <button type="button" class="chip" data-sent="meh">😐 Meh</button>
        <button type="button" class="chip" data-sent="skip">⏭ Skip</button>
      </div>
      <label>Rating (0.5–5★) <input id="lr" type="number" step="0.5" min="0.5" max="5" placeholder="Optional" /></label>
      <label><input id="ll" type="checkbox" /> Liked</label>
      <label><input id="lrw" type="checkbox" /> Rewatch</label>
      <label><input id="lcomp" type="checkbox" ${isCompleted ? 'checked' : ''} /> Mark ${meta.media_type === 'tv' ? 'whole show' : 'movie'} Completed</label>
      <input id="lt" placeholder="Tags (comma-separated)" />
      <textarea id="lv" rows="3" placeholder="Optional review"></textarea>
      <label><input id="ls" type="checkbox" /> Spoilers</label>
      <label id="lrm-wrap" class="${isCompleted ? '' : 'hidden'}"><input id="lw" type="checkbox" /> Remove from Watchlist</label>
      <button id="lsave" class="btn-primary">${prefs.autoSave ? 'Save (Auto-Save on)' : 'Save'}</button>
    </div>`);

  let sentiment = '';
  $('#modal-content').querySelectorAll('[data-sent]').forEach((b) => b.addEventListener('click', () => {
    sentiment = sentiment === b.dataset.sent ? '' : b.dataset.sent;
    $('#modal-content').querySelectorAll('[data-sent]').forEach((x) => x.classList.toggle('active', x.dataset.sent === sentiment));
  }));
  $('#lcomp').addEventListener('change', () => $('#lrm-wrap').classList.toggle('hidden', !$('#lcomp').checked));
  $('#lv').addEventListener('input', () => { dirty = true; saveDraft({ title: meta.title, review: $('#lv').value }); $('#unsaved-banner').classList.remove('hidden'); });
  $('#lsave').addEventListener('click', async () => {
    const tags = $('#lt').value.split(',').map((x) => x.trim()).filter(Boolean);
    if (sentiment) tags.push(`sentiment:${sentiment}`);
    if ($('#lcomp').checked) tags.push('status:completed');
    await apiRequest('/api/diary', {
      method: 'POST',
      body: JSON.stringify({
        ...meta,
        watched_date: $('#ld').value,
        rating: $('#lr').value ? +$('#lr').value : null,
        liked: $('#ll').checked,
        rewatch: $('#lrw').checked,
        tags,
        review: $('#lv').value,
        spoiler: $('#ls').checked,
        remove_from_watchlist: $('#lcomp').checked && $('#lw').checked,
      }),
    });
    dirty = false; clearDraft(); $('#unsaved-banner').classList.add('hidden');
    toast('Logged'); closeModal(); await refresh(); route();
  });
}

$('#theme-toggle').addEventListener('click', () => { prefs.theme = prefs.theme === 'night' ? 'day' : 'night'; savePrefs(prefs); applyChrome(); });
document.querySelectorAll('.actor-btn').forEach((b) => b.addEventListener('click', () => { prefs.actor = b.dataset.actor; savePrefs(prefs); applyChrome(); route(); }));
$('#modal-close').addEventListener('click', closeModal);
$('#modal-backdrop').addEventListener('click', closeModal);
$('#btn-discard-draft').addEventListener('click', () => { dirty = false; clearDraft(); $('#unsaved-banner').classList.add('hidden'); });
$('#btn-diff-preview').addEventListener('click', () => toast(loadDraft()?.draft?.title || 'No draft'));

let st;
$('#global-search').addEventListener('input', () => {
  clearTimeout(st);
  const q = $('#global-search').value.trim();
  if (!q) return $('#search-dropdown').classList.add('hidden');
  st = setTimeout(async () => {
    try {
      const data = await tmdbRequest('/search', { q });
      const items = (data.results || []).slice(0, 8);
      $('#search-dropdown').innerHTML = items.map((i) => `<div class="search-item" data-x="${i.media_type}:${i.id}">${i.poster_path || i.profile_path ? `<img src="${IMG + (i.poster_path || i.profile_path)}" alt=""/>` : ''}<div><strong>${esc(i.title || i.name)}</strong><div style="font-size:.75rem;color:var(--muted)">${(i.media_type || '').toUpperCase()}</div></div></div>`).join('');
      $('#search-dropdown').classList.remove('hidden');
      $('#search-dropdown').querySelectorAll('[data-x]').forEach((el) => el.addEventListener('click', () => {
        const [t, id] = el.dataset.x.split(':');
        $('#search-dropdown').classList.add('hidden');
        if (t !== 'person') openDetail(t, Number(id));
      }));
    } catch {}
  }, 250);
});
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') { $('#search-dropdown').classList.add('hidden'); closeModal(); } });
document.addEventListener('click', (e) => { if (!$('#search-wrap').contains(e.target)) $('#search-dropdown').classList.add('hidden'); });
window.addEventListener('hashchange', route);

(async () => {
  applyChrome();
  if (loadDraft()) $('#unsaved-banner').classList.remove('hidden');
  await refresh();
  route();
})();
