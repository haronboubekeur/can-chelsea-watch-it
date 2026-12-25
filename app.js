import {
  loadPrefs, savePrefs, saveDraft, loadDraft, clearDraft, pushSnapshot, getSnapshots,
  recordServerResult, getServerReliability, apiRequest, tmdbRequest, dtddCheck,
} from './api.js';
import { pickForUs, planDoubleFeature } from './recommender.js';

const IMG = 'https://image.tmdb.org/t/p/w342';
const GENRES = [[16, 'Animation'], [10749, 'Romance'], [35, 'Comedy'], [9648, 'Mystery'], [10751, 'Comfort'], [878, 'Sci-Fi']];
const SERVERS = [
  { name: 'VidFast', base: 'https://vidfast.pro', movie: (b, id) => `${b}/movie/${id}`, tv: (b, id, s, e) => `${b}/tv/${id}/${s}/${e}` },
  { name: 'VidSrc', base: 'https://vidsrc.to', movie: (b, id) => `${b}/embed/movie/${id}`, tv: (b, id, s, e) => `${b}/embed/tv/${id}/${s}/${e}` },
  { name: 'EmbedSu', base: 'https://embed.su', movie: (b, id) => `${b}/embed/movie/${id}`, tv: (b, id, s, e) => `${b}/embed/tv/${id}/${s}/${e}` },
  { name: 'MultiEmbed', base: 'https://multiembed.mov', movie: (b, id) => `${b}/?video_id=${id}&tmdb=1`, tv: (b, id, s, e) => `${b}/?video_id=${id}&tmdb=1&s=${s}&e=${e}` },
];

let prefs = loadPrefs();
let state = { watchlist: [], diary: [], lists: [], list_items: [], safety_overrides: [], resume_state: [], episode_progress: [], activity: [] };
let dirty = false;

const $ = (s) => document.querySelector(s);
const esc = (v = '') => String(v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const arr = (v) => { try { const x = JSON.parse(v || '[]'); return Array.isArray(x) ? x : []; } catch { return []; } };

function toast(msg) {
  const el = $('#toast');
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => el.classList.add('hidden'), 2400);
}

function applyChrome() {
  document.documentElement.dataset.theme = prefs.theme || 'day';
  $('#theme-toggle').textContent = prefs.theme === 'night' ? '☀️' : '🌙';
  document.querySelectorAll('.actor-btn').forEach((b) => b.classList.toggle('active', b.dataset.actor === prefs.actor));
}

function safetyOf(id, type, fallback = 'Unvetted') {
  return state.safety_overrides.find((o) => Number(o.tmdb_id) === Number(id) && o.media_type === type)?.status || fallback;
}

function skipsOf(id, type) {
  return arr(state.safety_overrides.find((o) => Number(o.tmdb_id) === Number(id) && o.media_type === type)?.skip_timestamps);
}

function metaOf(item, type, id) {
  return {
    tmdb_id: Number(id || item.tmdb_id || item.id),
    media_type: type || item.media_type || (item.first_air_date ? 'tv' : 'movie'),
    title: item.title || item.name || 'Untitled',
    poster_path: item.poster_path || null,
    backdrop_path: item.backdrop_path || null,
    year: item.year || (item.release_date || item.first_air_date || '').slice(0, 4),
    runtime: item.runtime || null,
    genres: item.genres || [],
    vote_average: item.vote_average || null,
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
    ...state.watchlist.filter((w) => w.pinned).slice(0, 4).map((p) => ({ ...p, tag: 'Pinned' })),
  ];
  if (!items.length) return strip.classList.add('hidden');
  strip.classList.remove('hidden');
  strip.innerHTML = `<div class="up-next-row">${items.map((i) => `<div class="up-next-pill" data-open="${i.media_type}:${i.tmdb_id}">${i.poster_path ? `<img src="${IMG + i.poster_path}" alt="" />` : ''}<strong>${esc(i.title)}</strong> <small>${i.tag}</small></div>`).join('')}</div>`;
  strip.querySelectorAll('[data-open]').forEach((el) => el.addEventListener('click', () => { const [t, id] = el.dataset.open.split(':'); openDetail(t, Number(id)); }));
}

function cardHTML(item) {
  const type = item.media_type || (item.first_air_date ? 'tv' : 'movie');
  const id = item.tmdb_id || item.id;
  const title = item.title || item.name || 'Untitled';
  const year = item.year || (item.release_date || item.first_air_date || '').slice(0, 4);
  const safety = safetyOf(id, type, item.safety_status || 'Unvetted');
  return `<article class="media-card" data-type="${type}" data-id="${id}">
    <div class="poster-wrap" data-open="${type}:${id}">
      ${item.poster_path ? `<img src="${IMG + item.poster_path}" loading="lazy" alt="${esc(title)}" />` : ''}
      <span class="badge badge-${safety} poster-badge">${safety}</span>
      <div class="card-actions">
        <button data-act="watch">▶</button><button data-act="wl">+WL</button><button data-act="log">Log</button><button data-act="safe">🛡</button>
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
    const type = card.dataset.type, id = Number(card.dataset.id);
    const meta = metaOf(map.get(`${type}:${id}`) || { title: card.querySelector('.card-title').textContent }, type, id);
    try {
      if (btn.dataset.act === 'watch') return openDetail(type, id, true);
      if (btn.dataset.act === 'wl') { await apiRequest('/api/watchlist', { method: 'POST', body: JSON.stringify(meta) }); toast('Saved to Watchlist'); refresh(); }
      if (btn.dataset.act === 'log') return openLog(meta);
      if (btn.dataset.act === 'safe') {
        const next = safetyOf(id, type) === 'Safe' ? 'Caution' : safetyOf(id, type) === 'Caution' ? 'Unsafe' : 'Safe';
        await apiRequest('/api/safety-override', { method: 'POST', body: JSON.stringify({ ...meta, status: next }) });
        toast(`Safety: ${next}`); await refresh(); route();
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
const IMG_BACKDROP = 'https://image.tmdb.org/t/p/w1280';

const CATALOGS = [
  { key: 'trending', title: '✨ Trending This Week', path: '/trending', params: { type: 'all', window: 'week' }, type: 'mixed' },
  { key: 'now_playing', title: '🎀 Now Playing in Theaters', path: '/recent', params: { type: 'movie' }, type: 'movie' },
  { key: 'on_air', title: '📺 On Air TV Shows', path: '/recent', params: { type: 'tv' }, type: 'tv' },
  { key: 'top_movies', title: '🏆 Top Rated Movies', path: '/discover', params: { type: 'movie', sort_by: 'vote_average.desc', 'vote_count.gte': '400' }, type: 'movie' },
  { key: 'anime', title: '🌸 Animation & Anime', path: '/discover', params: { type: 'tv', with_genres: '16', sort_by: 'popularity.desc' }, type: 'tv' },
  { key: 'romance', title: '💕 Cozy Romance', path: '/discover', params: { type: 'movie', with_genres: '10749', sort_by: 'popularity.desc' }, type: 'movie' },
  { key: 'comedy', title: '😄 Feel-Good Comedy', path: '/discover', params: { type: 'movie', with_genres: '35', sort_by: 'popularity.desc' }, type: 'movie' },
  { key: 'mystery', title: '🕵️ Mystery & Thrillers', path: '/discover', params: { type: 'movie', with_genres: '9648', sort_by: 'popularity.desc' }, type: 'movie' },
  { key: 'scifi', title: '🚀 Sci-Fi & Fantasy', path: '/discover', params: { type: 'movie', with_genres: '878,14', sort_by: 'popularity.desc' }, type: 'movie' },
  { key: 'comfort', title: '🍵 Comfort & Family', path: '/discover', params: { type: 'movie', with_genres: '10751', sort_by: 'popularity.desc' }, type: 'movie' },
];

async function viewBrowse() {
  $('#app').innerHTML = `
    <div id="hero-slot"></div>
    <div class="chip-row" id="genre-chips">
      <button class="chip active" data-cat="">Home</button>
      <button class="chip" data-cat="movies">Movies</button>
      <button class="chip" data-cat="tv">TV Shows</button>
      ${GENRES.map(([id, n]) => `<button class="chip" data-g="${id}">${n}</button>`).join('')}
    </div>
    <div class="filter-bar panel">
      <select id="f-type"><option value="movie">Movies</option><option value="tv">TV</option></select>
      <input id="f-y1" type="number" placeholder="Year from" style="width:95px" />
      <input id="f-y2" type="number" placeholder="Year to" style="width:95px" />
      <input id="f-r" type="number" step="0.5" placeholder="Min ★" style="width:85px" />
      <select id="f-sort">
        <option value="popularity.desc">Popular</option>
        <option value="vote_average.desc">Top Rated</option>
        <option value="primary_release_date.desc">Newest</option>
      </select>
      <button id="f-go" class="btn-primary">Discover</button>
    </div>
    <div id="shelves"><div class="panel">Loading catalogs...</div></div>`;

  const shelves = $('#shelves');
  const map = new Map();

  // Helper: render a full paginated catalog grid ("See All" or Discover)
  const openCatalogGrid = async (title, path, baseParams, forcedType) => {
    let page = 1;
    let items = [];
    const drawGrid = () => {
      const m = new Map();
      items.forEach((i) => {
        const t = forcedType === 'mixed' ? (i.media_type || (i.first_air_date ? 'tv' : 'movie')) : forcedType;
        m.set(`${t}:${i.id}`, { ...i, media_type: t });
      });
      shelves.innerHTML = `
        <section class="shelf">
          <div class="shelf-head">
            <h2>${esc(title)}</h2>
            <button class="see-all-btn" id="cat-back">← Back to Home</button>
          </div>
          <div class="grid-cards">${items.map((i) => {
            const t = forcedType === 'mixed' ? (i.media_type || (i.first_air_date ? 'tv' : 'movie')) : forcedType;
            return cardHTML({ ...i, media_type: t });
          }).join('')}</div>
          <div class="load-more-wrap"><button id="cat-more" class="btn-primary">Load More</button></div>
        </section>`;
      bindCards(shelves, m);
      $('#cat-back').addEventListener('click', viewBrowse);
      $('#cat-more').addEventListener('click', async () => {
        page += 1;
        try {
          const next = await tmdbRequest(path, { ...baseParams, page });
          items = [...items, ...(next.results || [])];
          drawGrid();
        } catch (err) { toast(err.message); }
      });
    };
    try {
      const data = await tmdbRequest(path, { ...baseParams, page });
      items = data.results || [];
      drawGrid();
    } catch (err) { toast(err.message); }
  };

  // Load all streaming catalog rows in parallel
  try {
    const responses = await Promise.all(
      CATALOGS.map((c) => tmdbRequest(c.path, c.params).catch(() => ({ results: [] })))
    );

    // Build Hero Spotlight from the #1 trending item with a backdrop
    const trendingItems = (responses[0]?.results || []).filter((i) => i.backdrop_path);
    const hero = trendingItems[0];
    if (hero) {
      const hType = hero.media_type || (hero.first_air_date ? 'tv' : 'movie');
      const hTitle = hero.title || hero.name;
      const hYear = (hero.release_date || hero.first_air_date || '').slice(0, 4);
      const hScore = hero.vote_average ? Number(hero.vote_average).toFixed(1) : '—';
      const hSafety = safetyOf(hero.id, hType, 'Unvetted');
      $('#hero-slot').innerHTML = `
        <section class="hero-banner" style="background-image:url('${IMG_BACKDROP}${hero.backdrop_path}')">
          <div class="hero-content">
            <span class="hero-kicker">Featured #1 This Week</span>
            <h1 class="hero-title">${esc(hTitle)}</h1>
            <div class="hero-meta">${hType.toUpperCase()} • ${hYear || '—'} • ★ ${hScore} • <span class="badge badge-${hSafety}">${hSafety}</span></div>
            <p class="hero-overview">${esc(hero.overview || '')}</p>
            <div class="hero-actions">
              <button class="btn-primary" id="hero-play">▶ Play Now</button>
              <button class="btn-soft" id="hero-info">Details</button>
              <button class="btn-soft" id="hero-wl">+ Watchlist</button>
            </div>
          </div>
        </section>`;
      $('#hero-play').addEventListener('click', () => openDetail(hType, hero.id, true));
      $('#hero-info').addEventListener('click', () => openDetail(hType, hero.id, false));
      $('#hero-wl').addEventListener('click', async () => {
        try {
          await apiRequest('/api/watchlist', { method: 'POST', body: JSON.stringify(metaOf(hero, hType, hero.id)) });
          toast('Added to Watchlist');
          refresh();
        } catch (err) { toast(err.message); }
      });
    }

    // Build personal shelves + TMDB catalog rows
    let html = '';
    const shortCozy = state.watchlist.filter((w) => w.runtime && w.runtime <= 95);
    const safePicks = state.watchlist.filter((w) => w.safety_status === 'Safe');
    if (state.resume_state.length) {
      state.resume_state.forEach((i) => map.set(`${i.media_type}:${i.tmdb_id}`, i));
      html += `<section class="shelf"><div class="shelf-head"><h2>▶ Continue Watching</h2></div><div class="carousel">${state.resume_state.map(cardHTML).join('')}</div></section>`;
    }
    if (shortCozy.length) {
      shortCozy.forEach((i) => map.set(`${i.media_type}:${i.tmdb_id}`, i));
      html += `<section class="shelf"><div class="shelf-head"><h2>🍵 Short & Cozy (≤ 95m)</h2></div><div class="carousel">${shortCozy.map(cardHTML).join('')}</div></section>`;
    }
    if (safePicks.length) {
      safePicks.forEach((i) => map.set(`${i.media_type}:${i.tmdb_id}`, i));
      html += `<section class="shelf"><div class="shelf-head"><h2>🛡 Safe Picks</h2></div><div class="carousel">${safePicks.map(cardHTML).join('')}</div></section>`;
    }

    CATALOGS.forEach((cat, idx) => {
      const list = (responses[idx]?.results || []).slice(0, 16);
      if (!list.length) return;
      list.forEach((i) => {
        const t = cat.type === 'mixed' ? (i.media_type || (i.first_air_date ? 'tv' : 'movie')) : cat.type;
        map.set(`${t}:${i.id}`, { ...i, media_type: t });
      });
      html += `
        <section class="shelf">
          <div class="shelf-head">
            <h2>${cat.title}</h2>
            <button class="see-all-btn" data-see="${cat.key}">See All →</button>
          </div>
          <div class="carousel">${list.map((i) => {
            const t = cat.type === 'mixed' ? (i.media_type || (i.first_air_date ? 'tv' : 'movie')) : cat.type;
            return cardHTML({ ...i, media_type: t });
          }).join('')}</div>
        </section>`;
    });

    shelves.innerHTML = html || `<div class="panel">No catalog items loaded yet.</div>`;
    bindCards(shelves, map);

    shelves.querySelectorAll('[data-see]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const cat = CATALOGS.find((c) => c.key === btn.dataset.see);
        if (cat) openCatalogGrid(cat.title, cat.path, cat.params, cat.type);
      });
    });
  } catch (err) {
    shelves.innerHTML = `<div class="panel">Could not load catalogs: ${esc(err.message)}</div>`;
  }

  // Discover bar & chips
  $('#f-go').addEventListener('click', () => {
    const type = $('#f-type').value;
    openCatalogGrid(`💖 Discover ${type === 'tv' ? 'TV Shows' : 'Movies'}`, '/discover', {
      type,
      sort_by: $('#f-sort').value,
      'vote_average.gte': $('#f-r').value,
      'primary_release_date.gte': $('#f-y1').value ? `${$('#f-y1').value}-01-01` : '',
      'primary_release_date.lte': $('#f-y2').value ? `${$('#f-y2').value}-12-31` : '',
    }, type);
  });

  $('#genre-chips').querySelectorAll('.chip').forEach((c) => c.addEventListener('click', () => {
    $('#genre-chips').querySelectorAll('.chip').forEach((x) => x.classList.remove('active'));
    c.classList.add('active');
    if (c.dataset.cat === 'movies') return openCatalogGrid('🎬 Popular Movies', '/discover', { type: 'movie', sort_by: 'popularity.desc' }, 'movie');
    if (c.dataset.cat === 'tv') return openCatalogGrid('📺 Popular TV Shows', '/discover', { type: 'tv', sort_by: 'popularity.desc' }, 'tv');
    if (c.dataset.g) return openCatalogGrid(`✨ ${c.textContent}`, '/discover', { type: $('#f-type').value, with_genres: c.dataset.g, sort_by: 'popularity.desc' }, $('#f-type').value);
    viewBrowse();
  }));
}
  const discover = async (gid = '') => {
    const type = $('#f-type').value;
    const data = await tmdbRequest('/discover', { type, with_genres: gid, sort_by: $('#f-sort').value, 'vote_average.gte': $('#f-r').value, 'primary_release_date.gte': $('#f-y1').value && `${$('#f-y1').value}-01-01`, 'primary_release_date.lte': $('#f-y2').value && `${$('#f-y2').value}-12-31` });
    const list = (data.results || []).map((i) => ({ ...i, media_type: type }));
    const m = new Map(); list.forEach((i) => m.set(`${type}:${i.id}`, i));
    shelves.innerHTML = `<section class="shelf"><h2>💖 Discover</h2><div class="grid-cards">${list.map(cardHTML).join('')}</div></section>`;
    bindCards(shelves, m);
  };
  $('#f-go').addEventListener('click', () => discover(''));
  $('#genre-chips').querySelectorAll('.chip').forEach((c) => c.addEventListener('click', () => {
    $('#genre-chips').querySelectorAll('.chip').forEach((x) => x.classList.remove('active'));
    c.classList.add('active');
    c.dataset.g ? discover(c.dataset.g) : viewBrowse();
  }));
}

function viewWatchlist() {
  $('#app').innerHTML = `<div class="panel filter-bar"><strong>Watchlist (${prefs.actor})</strong><label><input type="checkbox" id="wl-s"/> Safe</label><label><input type="checkbox" id="wl-c"/> ≤ 95m</label><label><input type="checkbox" id="wl-u"/> Unvetted</label><select id="wl-sort"><option value="priority">Priority</option><option value="title">Title</option><option value="runtime">Runtime</option></select><button id="wl-shuf" class="btn-primary">🎲 Shuffle</button></div><div id="wl-g" class="grid-cards"></div>`;
  const draw = () => {
    let items = state.watchlist.filter((w) => w.actor === prefs.actor);
    if ($('#wl-s').checked) items = items.filter((w) => w.safety_status === 'Safe');
    if ($('#wl-c').checked) items = items.filter((w) => w.runtime && w.runtime <= 95);
    if ($('#wl-u').checked) items = items.filter((w) => w.safety_status === 'Unvetted');
    const s = $('#wl-sort').value;
    if (s === 'title') items.sort((a, b) => a.title.localeCompare(b.title));
    else if (s === 'runtime') items.sort((a, b) => (a.runtime || 999) - (b.runtime || 999));
    else items.sort((a, b) => (b.pinned - a.pinned) || (b.priority - a.priority));
    const m = new Map(); items.forEach((i) => m.set(`${i.media_type}:${i.tmdb_id}`, i));
    $('#wl-g').innerHTML = items.map(cardHTML).join('') || '<div class="panel">Empty.</div>';
    bindCards($('#wl-g'), m);
  };
  ['wl-s', 'wl-c', 'wl-u', 'wl-sort'].forEach((id) => $(`#${id}`).addEventListener('change', draw));
  $('#wl-shuf').addEventListener('click', () => { const items = state.watchlist.filter((w) => w.actor === prefs.actor); if (items.length) { const p = items[Math.floor(Math.random() * items.length)]; openDetail(p.media_type, p.tmdb_id); } });
  draw();
}

function viewDiary() {
  const rows = state.diary.filter((d) => d.actor === prefs.actor);
  const tags = [...new Set(rows.flatMap((e) => arr(e.tags)))];
  $('#app').innerHTML = `<div class="panel"><h2>📔 Diary (${prefs.actor})</h2><div class="chip-row" id="d-tags"><button class="chip active" data-t="">All</button>${tags.map((t) => `<button class="chip" data-t="${esc(t)}">#${esc(t)}</button>`).join('')}</div></div><div id="d-list"></div>`;
  const draw = (tag = '') => {
    const groups = {};
    rows.filter((e) => !tag || arr(e.tags).includes(tag)).forEach((e) => (groups[(e.watched_date || '').slice(0, 7)] ||= []).push(e));
    $('#d-list').innerHTML = Object.entries(groups).sort((a, b) => b[0].localeCompare(a[0])).map(([m, list]) => `<div class="panel"><h3>${m}</h3>${list.map((e) => `<div style="display:flex;justify-content:space-between;padding:8px 0;border-bottom:1px solid var(--border)"><div><strong>${esc(e.title)}</strong> <small>${e.watched_date}</small> ${e.rewatch ? '<span class="badge badge-Safe">Rewatch</span>' : ''} ${e.liked ? '❤️' : ''} ${e.rating ? `${e.rating}★` : ''} ${e.review ? `<p class="${e.spoiler ? 'spoiler-blur' : ''}" onclick="this.classList.add('revealed')">${esc(e.review)}</p>` : ''}</div><button class="btn-soft" data-del="${e.id}">Delete</button></div>`).join('')}</div>`).join('') || '<div class="panel">No entries.</div>';
    document.querySelectorAll('[data-del]').forEach((b) => b.addEventListener('click', async () => { await apiRequest(`/api/diary/${b.dataset.del}`, { method: 'DELETE' }); await refresh(); viewDiary(); }));
  };
  $('#d-tags').querySelectorAll('.chip').forEach((c) => c.addEventListener('click', () => { $('#d-tags').querySelectorAll('.chip').forEach((x) => x.classList.remove('active')); c.classList.add('active'); draw(c.dataset.t); }));
  draw();
}

function viewLists() {
  $('#app').innerHTML = `<div class="panel"><h2>📚 Lists</h2><div class="filter-bar"><input id="ln" placeholder="Name"/><input id="ld" placeholder="Description" style="flex:1"/><label><input type="checkbox" id="lr"/> Ranked</label><button id="lc" class="btn-primary">Create</button></div></div><div id="lo"></div>`;
  $('#lc').addEventListener('click', async () => {
    if (!$('#ln').value.trim()) return;
    await apiRequest('/api/lists', { method: 'POST', body: JSON.stringify({ name: $('#ln').value.trim(), description: $('#ld').value, is_ranked: $('#lr').checked }) });
    await refresh(); viewLists();
  });
  $('#lo').innerHTML = state.lists.map((l) => {
    const items = state.list_items.filter((i) => i.list_id === l.id).sort((a, b) => a.position - b.position);
    return `<div class="panel"><div style="display:flex;justify-content:space-between"><strong>${esc(l.name)}</strong><button class="btn-soft" data-dl="${l.id}">Delete</button></div>${items.map((it, idx) => `<div style="display:flex;justify-content:space-between;padding:6px 0;border-bottom:1px solid var(--border)"><span>${l.is_ranked ? `#${idx + 1} ` : ''}${esc(it.title)}</span><span>${l.is_ranked ? `<button class="btn-soft" data-mv="${l.id}:${idx}:-1">↑</button><button class="btn-soft" data-mv="${l.id}:${idx}:1">↓</button>` : ''}<button class="btn-soft" data-ri="${it.id}">✕</button></span></div>`).join('')}</div>`;
  }).join('');
  document.querySelectorAll('[data-dl]').forEach((b) => b.addEventListener('click', async () => { await apiRequest(`/api/lists/${b.dataset.dl}`, { method: 'DELETE' }); await refresh(); viewLists(); }));
  document.querySelectorAll('[data-ri]').forEach((b) => b.addEventListener('click', async () => { await apiRequest(`/api/list-items/${b.dataset.ri}`, { method: 'DELETE' }); await refresh(); viewLists(); }));
  document.querySelectorAll('[data-mv]').forEach((b) => b.addEventListener('click', async () => {
    const [lid, idx, d] = b.dataset.mv.split(':').map(Number);
    const items = state.list_items.filter((i) => i.list_id === lid).sort((a, b) => a.position - b.position);
    const t = idx + d; if (t < 0 || t >= items.length) return;
    [items[idx], items[t]] = [items[t], items[idx]];
    await apiRequest(`/api/lists/${lid}/reorder`, { method: 'POST', body: JSON.stringify({ item_ids: items.map((i) => i.id) }) });
    await refresh(); viewLists();
  }));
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
  const avg = rated.length ? (rated.reduce((s, e) => s + e.rating, 0) / rated.length).toFixed(2) : '—';
  $('#app').innerHTML = `<div class="panel"><h2>📊 Stats (${prefs.actor})</h2><div class="stats-grid"><div class="stat-box"><div class="stat-val">${rows.length}</div><div>Logged</div></div><div class="stat-box"><div class="stat-val">${hours}h</div><div>Hours</div></div><div class="stat-box"><div class="stat-val">${avg}</div><div>Avg ★</div></div></div></div>`;
}

function viewActivity() {
  $('#app').innerHTML = `<div class="panel"><h2>🕒 Activity</h2>${state.activity.map((a) => `<div style="padding:8px 0;border-bottom:1px solid var(--border)">${esc(a.summary)} <small>${a.created_at}</small></div>`).join('') || 'None.'}</div>`;
}

function viewSettings() {
  $('#app').innerHTML = `
    <div class="panel">
      <h2>⚙️ Preferences</h2>
      <label>Player Domain Override<br/><input id="sd" value="${esc(prefs.domainOverride)}" style="width:100%;max-width:420px"/></label>
      <div style="margin:10px 0">${Object.keys(prefs.speciesFilters).map((s) => `<label style="margin-right:10px"><input type="checkbox" data-sp="${s}" ${prefs.speciesFilters[s] ? 'checked' : ''}/> ${s}</label>`).join('')}</div>
      <button id="ss" class="btn-primary">Save</button>
    </div>
    <div class="panel">
      <h3>💾 Backups & CSV</h3>
      <div class="filter-bar">
        <button id="exp" class="btn-soft">Export JSON</button>
        <label class="btn-soft" style="cursor:pointer">Import JSON <input type="file" id="imp-j" accept=".json" hidden/></label>
        <label class="btn-soft" style="cursor:pointer">Import CSV <input type="file" id="imp-c" accept=".csv" hidden/></label>
      </div>
      <small>Snapshots: ${getSnapshots().length}/5</small>
    </div>`;
  $('#ss').addEventListener('click', () => { prefs.domainOverride = $('#sd').value.trim(); document.querySelectorAll('[data-sp]').forEach((c) => { prefs.speciesFilters[c.dataset.sp] = c.checked; }); savePrefs(prefs); toast('Saved'); });
  $('#exp').addEventListener('click', async () => { const d = await apiRequest('/api/export'); const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([JSON.stringify(d, null, 2)], { type: 'application/json' })); a.download = 'ccwi-backup.json'; a.click(); });
  $('#imp-j').addEventListener('change', async (e) => { if (!e.target.files[0]) return; await apiRequest('/api/import', { method: 'POST', body: await e.target.files[0].text() }); toast('Imported'); refresh(); });
  $('#imp-c').addEventListener('change', async (e) => {
    const f = e.target.files[0]; if (!f) return;
    const lines = (await f.text()).trim().split(/\r?\n/).slice(1);
    for (const line of lines.slice(0, 100)) {
      const m = line.match(/(".*?"|[^",\s]+)(?=\s*,|\s*$)/g) || [];
      const title = (m[1] || '').replace(/^"|"$/g, ''); if (!title) continue;
      await apiRequest('/api/diary', { method: 'POST', body: JSON.stringify({ tmdb_id: Math.abs([...title].reduce((h, c) => ((h << 5) - h + c.charCodeAt(0)) | 0, 0)) || 1, media_type: 'movie', title, watched_date: m[0] || new Date().toISOString().slice(0, 10), rating: m[4] ? +m[4] : null }) });
    }
    toast('CSV imported'); refresh();
  });
}

function openModal(html) { $('#modal-content').innerHTML = html; $('#modal-root').classList.remove('hidden'); }
function closeModal() { $('#modal-root').classList.add('hidden'); $('#modal-card').classList.remove('theater'); $('#modal-content').innerHTML = ''; }

async function openDetail(type, id, auto = false) {
  openModal('<p>Loading...</p>');
  const d = await tmdbRequest('/details', { type, id });
  const title = d.title || d.name, year = (d.release_date || d.first_air_date || '').slice(0, 4);
  const dtdd = await dtddCheck(title);
  const safety = safetyOf(id, type, dtdd.status || 'Unvetted');
  const skips = skipsOf(id, type);
  const res = state.resume_state.find((r) => Number(r.tmdb_id) === id && r.media_type === type) || { season: 1, episode: 1, preferred_server: 'VidFast' };
  let srvName = res.preferred_server, s = res.season, e = res.episode;

  const draw = () => {
    const srv = SERVERS.find((x) => x.name === srvName) || SERVERS[0];
    const base = prefs.domainOverride || srv.base;
    const url = type === 'tv' ? srv.tv(base, id, s, e) : srv.movie(base, id);
    const rel = getServerReliability();
    openModal(`
      <h2>${esc(title)} <small>(${year})</small> <span class="badge badge-${safety}">${safety}</span></h2>
      <p>${esc(d.overview || '')}</p>
      <div class="pill-row">
        <button id="m-wl" class="btn-soft">+ Watchlist</button>
        <button id="m-log" class="btn-primary">Log</button>
        <button id="m-th" class="btn-soft">🎭 Theater</button>
        <button id="m-cp" class="btn-soft">Copy URL</button>
        <a href="${url}" target="_blank" rel="noopener" class="btn-soft" style="text-decoration:none">Open</a>
      </div>
      <div class="pill-row">${SERVERS.map((x) => `<button class="chip ${srvName === x.name ? 'active' : ''}" data-s="${x.name}">${x.name}${rel[x.name] ? ` ${Math.round(rel[x.name].score * 100)}%` : ''}</button>`).join('')}</div>
      <div class="player-wrap"><iframe src="${url}" allowfullscreen allow="autoplay; encrypted-media"></iframe></div>
      ${type === 'tv' ? `<div class="filter-bar"><input id="ts" type="number" min="1" value="${s}" style="width:65px"/><input id="te" type="number" min="1" value="${e}" style="width:65px"/><button id="tgo" class="btn-soft">Load</button><button id="tn" class="btn-primary">Next →</button></div>` : ''}
      <div class="panel">
        <strong>🛡 Safety Override & Skips</strong>
        <div class="filter-bar" style="margin-top:6px"><select id="ss">${['Safe', 'Caution', 'Unsafe', 'Unvetted'].map((st) => `<option ${safety === st ? 'selected' : ''}>${st}</option>`).join('')}</select><input id="sn" placeholder="Note" style="flex:1"/><button id="sv" class="btn-primary">Save</button></div>
        <div class="filter-bar" style="margin:0"><input id="k1" placeholder="12:10" style="width:75px"/><input id="k2" placeholder="12:45" style="width:75px"/><input id="k3" placeholder="Skip note" style="flex:1"/><button id="ka" class="btn-soft">+ Skip</button></div>
        ${skips.map((k) => `<div>⏩ ${esc(k.start)}–${esc(k.end)} — ${esc(k.note)}</div>`).join('')}
      </div>`);
    $('#m-th').addEventListener('click', () => $('#modal-card').classList.toggle('theater'));
    $('#m-cp').addEventListener('click', () => { navigator.clipboard.writeText(url); toast('Copied'); });
    $('#m-wl').addEventListener('click', async () => { await apiRequest('/api/watchlist', { method: 'POST', body: JSON.stringify(metaOf(d, type, id)) }); toast('Watchlisted'); refresh(); });
    $('#m-log').addEventListener('click', () => openLog(metaOf(d, type, id)));
    $('#modal-content').querySelectorAll('[data-s]').forEach((b) => b.addEventListener('click', () => { srvName = b.dataset.s; recordServerResult(srvName, true); draw(); }));
    if (type === 'tv') {
      const saveR = () => apiRequest('/api/resume', { method: 'POST', body: JSON.stringify({ ...metaOf(d, type, id), season: s, episode: e, preferred_server: srvName }) }).then(refresh);
      $('#tgo').addEventListener('click', () => { s = +$('#ts').value; e = +$('#te').value; saveR(); draw(); });
      $('#tn').addEventListener('click', () => { e += 1; saveR(); draw(); });
    }
    $('#sv').addEventListener('click', async () => { await apiRequest('/api/safety-override', { method: 'POST', body: JSON.stringify({ ...metaOf(d, type, id), status: $('#ss').value, note: $('#sn').value, skip_timestamps: skips }) }); toast('Saved'); refresh(); });
    $('#ka').addEventListener('click', async () => {
      const next = [...skips, { start: $('#k1').value, end: $('#k2').value, note: $('#k3').value }];
      await apiRequest('/api/safety-override', { method: 'POST', body: JSON.stringify({ ...metaOf(d, type, id), status: $('#ss').value, note: $('#sn').value, skip_timestamps: next }) });
      skips.push(next.at(-1)); toast('Skip added'); draw();
    });
    if (auto) recordServerResult(srvName, true);
  };
  draw();
}

function openLog(meta) {
  openModal(`<h2>📔 Log "${esc(meta.title)}"</h2><div style="display:grid;gap:10px;max-width:460px"><input id="ld" type="date" value="${new Date().toISOString().slice(0, 10)}"/><input id="lr" type="number" step="0.5" min="0.5" max="5" placeholder="Rating"/><label><input id="ll" type="checkbox"/> Liked</label><input id="lt" placeholder="Tags"/><textarea id="lv" rows="3" placeholder="Review"></textarea><label><input id="ls" type="checkbox"/> Spoilers</label><label><input id="lw" type="checkbox" checked/> Remove from Watchlist</label><button id="lsave" class="btn-primary">Save</button></div>`);
  $('#lv').addEventListener('input', () => { dirty = true; saveDraft({ title: meta.title }); $('#unsaved-banner').classList.remove('hidden'); });
  $('#lsave').addEventListener('click', async () => {
    await apiRequest('/api/diary', { method: 'POST', body: JSON.stringify({ ...meta, watched_date: $('#ld').value, rating: $('#lr').value ? +$('#lr').value : null, liked: $('#ll').checked, tags: $('#lt').value.split(',').map((x) => x.trim()).filter(Boolean), review: $('#lv').value, spoiler: $('#ls').checked, remove_from_watchlist: $('#lw').checked }) });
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
    const data = await tmdbRequest('/search', { q });
    const items = (data.results || []).slice(0, 8);
    $('#search-dropdown').innerHTML = items.map((i) => `<div class="search-item" data-x="${i.media_type}:${i.id}">${i.poster_path || i.profile_path ? `<img src="${IMG + (i.poster_path || i.profile_path)}" alt=""/>` : ''}<div><strong>${esc(i.title || i.name)}</strong><div style="font-size:.75rem;color:var(--muted)">${i.media_type.toUpperCase()}</div></div></div>`).join('');
    $('#search-dropdown').classList.remove('hidden');
    $('#search-dropdown').querySelectorAll('[data-x]').forEach((el) => el.addEventListener('click', () => { const [t, id] = el.dataset.x.split(':'); $('#search-dropdown').classList.add('hidden'); if (t !== 'person') openDetail(t, Number(id)); }));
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
