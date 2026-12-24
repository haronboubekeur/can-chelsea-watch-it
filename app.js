/* Can Chelsea Watch It — v2 Frontend Controller (Complete)
 * Hash router: #/ , #/movie/{id} , #/tv/{id} , #/person/{id} , #/watchlist , #/watched , #/shortlist , #/pick , #/compare , #/settings
 */
(function () {
  const S = window.CCWIStorage;
  const R = window.CCWIRecommender;

  // Replace with your deployed Cloudflare Worker URLs
  const CONFIG = {
    TMDB_PROXY: 'https://ccwi-tmdb-proxy.haronboubekeur3.workers.dev',
    DTDD_PROXY: 'https://dtdd-proxy.haronboubekeur3.workers.dev',
    IMG_BASE: 'https://image.tmdb.org/t/p/w342'
  };

  const SERVERS = [
    { id: 'vidfast', name: 'VidFast', movie: id => `https://vidfast.pro/movie/${id}`, tv: (id, s, e) => `https://vidfast.pro/tv/${id}/${s}/${e}` },
    { id: 'vidsrc', name: 'VidSrc', movie: id => `https://vidsrc.to/embed/movie/${id}`, tv: (id, s, e) => `https://vidsrc.to/embed/tv/${id}/${s}/${e}` },
    { id: 'embedsu', name: 'Embed.su', movie: id => `https://embed.su/embed/movie/${id}`, tv: (id, s, e) => `https://embed.su/embed/tv/${id}/${s}/${e}` },
    { id: 'multiembed', name: 'MultiEmbed', movie: id => `https://multiembed.mov/?video_id=${id}&tmdb=1`, tv: (id, s, e) => `https://multiembed.mov/?video_id=${id}&tmdb=1&s=${s}&e=${e}` }
  ];

  const GENRES = [
    { id: 28, name: 'Action' }, { id: 35, name: 'Comedy' }, { id: 18, name: 'Drama' },
    { id: 27, name: 'Horror' }, { id: 9648, name: 'Mystery' }, { id: 10749, name: 'Romance' },
    { id: 878, name: 'Sci-Fi' }, { id: 53, name: 'Thriller' }, { id: 16, name: 'Animation' }
  ];

  const session = {
    catalog: [],
    shelfShown: new Set(),
    compareKeys: [],
    currentServerIdx: 0,
    circuitOpen: new Set(),
    forceServerId: null,
    filters: { genre: '', runtimeCap: '', language: '', decade: '', minVotes: '', hideSeen: false },
    vetoedKeys: new Set(),
    dtddQueue: new Set(),
    dtddInFlight: false
  };

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const toast = (msg) => {
    const el = $('#toast');
    el.textContent = msg;
    el.classList.remove('hidden');
    clearTimeout(toast._t);
    toast._t = setTimeout(() => el.classList.add('hidden'), 2600);
  };

  const getTitle = i => i.title || i.name || 'Untitled';
  const getYear = i => (i.release_date || i.first_air_date || '').slice(0, 4) || '—';
  const getMediaType = i => (i.media_type === 'tv' || i.first_air_date) ? 'tv' : 'movie';

  function buildEmbedUrl(server, mediaType, id, season = 1, ep = 1) {
    const override = (S.getState().watchSite || '').trim().replace(/\/+$/, '');
    if (override) {
      return mediaType === 'tv' ? `${override}/tv/${id}/${season}/${ep}` : `${override}/movie/${id}`;
    }
    return mediaType === 'tv' ? server.tv(id, season, ep) : server.movie(id);
  }

  function rankServers() {
    const health = S.getServerHealth();
    const list = SERVERS.map((s, idx) => ({
      ...s,
      idx,
      score: health[s.id] ? health[s.id].score : (idx === 0 ? 0.9 : 0.72),
      fails: health[s.id] ? health[s.id].fails : 0,
      tripped: session.circuitOpen.has(s.id) && session.forceServerId !== s.id
    }));
    // Keep tripped servers at the end unless manually forced
    return list.sort((a, b) => (Number(a.tripped) - Number(b.tripped)) || (b.score - a.score));
  }

  function computeDtddVerdict(key, rawEntry) {
    const override = S.getState().prefs.safetyOverrides[key];
    if (override === 'vetted_safe') return { label: 'Vetted Safe', cls: 'badge-safe', level: 'safe', locked: true };
    if (override === 'skip') return { label: 'Skip (Locked)', cls: 'badge-bad', level: 'bad', locked: true };
    if (!rawEntry || rawEntry.status === 'no_data') return { label: 'No Data', cls: 'badge-neutral', level: 'unknown' };

    const species = S.getState().prefs.species;
    let yesHits = 0, warnHits = 0;
    for (const t of (rawEntry.topics || [])) {
      const cat = (t.species || 'other').toLowerCase();
      if (species[cat] === false) continue;
      if (t.yes > t.no && t.yes >= 3) yesHits++;
      else if (t.yes > 0) warnHits++;
    }
    if (yesHits > 0) return { label: 'Unsafe', cls: 'badge-bad', level: 'bad' };
    if (warnHits > 0) return { label: 'Heads Up', cls: 'badge-warn', level: 'warn' };
    return { label: 'Safe', cls: 'badge-safe', level: 'safe' };
  }

  function extractTimestamps(comments = []) {
    const rx = /\b(?:\d{1,2}:)?\d{1,2}:\d{2}\b/g;
    const hits = [];
    for (const c of comments) {
      const text = typeof c === 'string' ? c : (c.comment || '');
      const matches = text.match(rx);
      if (matches) hits.push({ times: [...new Set(matches)], text: text.slice(0, 140) });
    }
    return hits.slice(0, 8);
  }

  function enqueueDtdd(item) {
    const key = S.canonicalKey(getMediaType(item), item.id);
    const cache = S.getDtddCache();
    if (cache[key] && Date.now() - cache[key].cachedAt < 7 * 86400 * 1000) return;
    if (session.dtddQueue.has(key)) return;
    session.dtddQueue.add(key);
    processDtddQueue();
  }

  async function processDtddQueue() {
    if (session.dtddInFlight || !session.dtddQueue.size) return;
    session.dtddInFlight = true;
    const key = session.dtddQueue.values().next().value;
    session.dtddQueue.delete(key);
    const [, id] = key.split(':');
    const item = findItemByKey(key);
    const title = item ? getTitle(item) : '';

    try {
      const res = await fetch(`${CONFIG.DTDD_PROXY}/check?title=${encodeURIComponent(title)}&tmdbId=${id}`);
      S.setDtddCacheEntry(key, res.ok ? await res.json() : { status: 'no_data', topics: [], comments: [] });
    } catch {
      S.setDtddCacheEntry(key, { status: 'no_data', topics: [], comments: [] });
    }
    updateDtddBadgesInDom(key);
    setTimeout(() => { session.dtddInFlight = false; processDtddQueue(); }, 450);
  }

  function updateDtddBadgesInDom(key) {
    const v = computeDtddVerdict(key, S.getDtddCache()[key]);
    $$(`[data-dtdd-key="${key}"]`).forEach(el => {
      el.className = `badge ${v.cls}`;
      el.textContent = v.label;
    });
  }

  async function tmdbFetch(path) {
    const res = await fetch(`${CONFIG.TMDB_PROXY}${path}`);
    if (!res.ok) throw new Error(`Proxy ${res.status}`);
    return res.json();
  }

  function updateChrome() {
    const st = S.getState();
    $('#watchlistCount').textContent = st.watchlist.length;
    $('#watchedCount').textContent = st.watched.length;
    $('#shortlistCount').textContent = st.prefs.shortlist.length;
    $('#compareCount').textContent = session.compareKeys.length;

    const dirty = S.isDirty();
    const diff = S.getDiff();
    $('#draftBadge').classList.toggle('hidden', !dirty);
    $('#saveBar').classList.toggle('hidden', !dirty);
    if (dirty) $('#saveBarSummary').textContent = `+${diff.added} added · −${diff.removed} removed · ~${diff.edited} edited`;

    const last = st.prefs.lastBackupAt;
    if (last) {
      const days = Math.floor((Date.now() - new Date(last).getTime()) / 86400000);
      $('#backupAgeLabel').textContent = `Last backup: ${days === 0 ? 'today' : `${days}d ago`}`;
    } else {
      $('#backupAgeLabel').textContent = 'No JSON backup exported yet';
    }
  }

  function inList(list, item) {
    const k = S.canonicalKey(getMediaType(item), item.id);
    return list.some(x => S.canonicalKey(getMediaType(x), x.id) === k);
  }

  function toggleInList(listName, item) {
    const st = S.getState();
    const key = S.canonicalKey(getMediaType(item), item.id);
    const list = listName === 'shortlist' ? st.prefs.shortlist : st[listName];
    const idx = list.findIndex(x => S.canonicalKey(getMediaType(x), x.id) === key);
    if (idx >= 0) {
      list.splice(idx, 1);
      toast(`Removed from ${listName}`);
    } else {
      list.push({
        id: item.id,
        media_type: getMediaType(item),
        title: getTitle(item),
        poster_path: item.poster_path || '',
        release_date: item.release_date || item.first_air_date || '',
        vote_average: item.vote_average || 0,
        vote_count: item.vote_count || 0,
        genre_ids: item.genre_ids || (item.genres ? item.genres.map(g => g.id) : []),
        runtime: item.runtime || 0,
        overview: (item.overview || '').slice(0, 300)
      });
      toast(`Added to ${listName}`);
    }
    S.touch(); updateChrome();
  }

  function toggleCompare(item) {
    const key = S.canonicalKey(getMediaType(item), item.id);
    const idx = session.compareKeys.indexOf(key);
    if (idx >= 0) session.compareKeys.splice(idx, 1);
    else { if (session.compareKeys.length >= 2) session.compareKeys.shift(); session.compareKeys.push(key); }
    updateChrome();
    toast(idx >= 0 ? 'Removed from Compare' : 'Added to Compare (max 2)');
  }

  function cardHtml(item) {
    const mt = getMediaType(item);
    const key = S.canonicalKey(mt, item.id);
    const st = S.getState();
    const v = computeDtddVerdict(key, S.getDtddCache()[key]);
    const poster = item.poster_path ? `${CONFIG.IMG_BASE}${item.poster_path}` : '';
    const isWL = inList(st.watchlist, item);
    const isWD = inList(st.watched, item);
    const isSL = inList(st.prefs.shortlist, item);

    return `
      <article class="card" tabindex="0" data-key="${key}" data-open-url="#/${mt}/${item.id}">
        <div class="card-poster-wrap" data-open="#/${mt}/${item.id}">
          ${poster ? `<img class="card-poster" src="${esc(poster)}" alt="${esc(getTitle(item))}" loading="lazy" />` : ''}
          <div class="card-badges">
            <span class="badge ${v.cls}" data-dtdd-key="${key}">${esc(v.label)}</span>
            ${isWD ? '<span class="badge badge-safe">Watched</span>' : (isWL ? '<span class="badge badge-neutral">Watchlist</span>' : '')}
          </div>
        </div>
        <div class="card-body">
          <div class="card-title" data-open="#/${mt}/${item.id}">${esc(getTitle(item))}</div>
          <div class="card-meta"><span>${getYear(item)}</span><span>★ ${(Number(item.vote_average) || 0).toFixed(1)}</span></div>
          <div class="card-actions">
            <button class="btn btn-sm" data-act="watchlist" data-key="${key}">${isWL ? '− WL' : '+ WL'}</button>
            <button class="btn btn-sm" data-act="watched" data-key="${key}">${isWD ? '✓ Seen' : 'Seen'}</button>
            <button class="btn btn-sm" data-act="shortlist" data-key="${key}">${isSL ? '− SL' : '+ SL'}</button>
            <button class="btn btn-sm" data-act="compare" data-key="${key}">⇄</button>
          </div>
        </div>
      </article>`;
  }

  function findItemByKey(key) {
    const st = S.getState();
    for (const p of [session.catalog, st.watchlist, st.watched, st.prefs.shortlist]) {
      const hit = p.find(i => S.canonicalKey(getMediaType(i), i.id) === key);
      if (hit) return hit;
    }
    return null;
  }

  function bindCards(root) {
    $$('[data-open]', root).forEach(el => el.addEventListener('click', () => { location.hash = el.dataset.open; }));
    $$('[data-act]', root).forEach(btn => btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const item = findItemByKey(btn.dataset.key);
      if (!item) return;
      if (btn.dataset.act === 'compare') toggleCompare(item);
      else toggleInList(btn.dataset.act, item);
      renderRoute();
    }));

    if ('IntersectionObserver' in window) {
      const io = new IntersectionObserver((entries) => {
        entries.forEach(en => {
          if (en.isIntersecting) {
            const item = findItemByKey(en.target.dataset.key);
            if (item) enqueueDtdd(item);
            io.unobserve(en.target);
          }
        });
      }, { rootMargin: '120px' });
      $$('.card', root).forEach(card => {
        io.observe(card);
        card.addEventListener('mouseenter', () => {
          const item = findItemByKey(card.dataset.key);
          if (item) enqueueDtdd(item);
        });
      });
    }
  }

  function applyFilters(list) {
    const f = session.filters;
    const st = S.getState();
    return list.filter(item => {
      const genres = item.genre_ids || (item.genres ? item.genres.map(g => g.id) : []);
      if (f.genre && !genres.includes(Number(f.genre))) return false;
      if (f.runtimeCap && item.runtime && Number(item.runtime) > Number(f.runtimeCap)) return false;
      if (f.language && (item.original_language || '') !== f.language) return false;
      if (f.decade) {
        const y = Number(getYear(item)), start = Number(f.decade);
        if (!y || y < start || y >= start + 10) return false;
      }
      if (f.minVotes && (Number(item.vote_count) || 0) < Number(f.minVotes)) return false;
      if (f.hideSeen && inList(st.watched, item)) return false;
      return true;
    });
  }

  async function ensureCatalog() {
    if (session.catalog.length) return;
    try {
      const [trend, recent] = await Promise.all([
        tmdbFetch('/trending'),
        tmdbFetch('/recent').catch(() => ({ results: [] }))
      ]);
      const combined = [...(trend.results || trend || []), ...(recent.results || recent || [])];
      const seen = new Set();
      session.catalog = combined.filter(i => {
        if (!i || !i.id) return false;
        const k = S.canonicalKey(getMediaType(i), i.id);
        if (seen.has(k)) return false;
        seen.add(k);
        return true;
      });
    } catch { session.catalog = []; }
  }

  async function renderHome() {
    await ensureCatalog();
    session.shelfShown.clear();
    const st = S.getState();
    const filtered = applyFilters(session.catalog);

    const takeUnique = (items, n) => {
      const out = [];
      for (const i of items) {
        const k = S.canonicalKey(getMediaType(i), i.id);
        if (session.shelfShown.has(k)) continue;
        session.shelfShown.add(k);
        out.push(i);
        if (out.length >= n) break;
      }
      return out;
    };

    const shelfA = takeUnique(filtered, 12);
    const shelfB = takeUnique(filtered.filter(i => (Number(i.vote_average) || 0) >= 7.0), 12);
    const presetsHtml = st.prefs.presets.map(p => `<button class="chip" data-preset="${esc(p.id)}">${esc(p.name)}</button>`).join('');

    $('#appMain').innerHTML = `
      <section class="section">
        <div class="section-header">
          <h2>Discover</h2>
          <button id="btnSavePreset" class="btn btn-sm">+ Save Current Preset</button>
        </div>
        <div class="chips">${presetsHtml}</div>
        <div class="filters-panel">
          <div class="field"><label>Genre</label>
            <select id="fGenre"><option value="">Any</option>${GENRES.map(g => `<option value="${g.id}" ${Number(session.filters.genre) === g.id ? 'selected' : ''}>${g.name}</option>`).join('')}</select>
          </div>
          <div class="field"><label>Max Runtime</label><input id="fRuntime" type="number" placeholder="120" value="${esc(session.filters.runtimeCap)}" style="width:90px" /></div>
          <div class="field"><label>Language</label><input id="fLang" type="text" placeholder="en, ja, fr" value="${esc(session.filters.language)}" style="width:90px" /></div>
          <div class="field"><label>Decade</label>
            <select id="fDecade"><option value="">Any</option>${[2020, 2010, 2000, 1990, 1980].map(d => `<option value="${d}" ${Number(session.filters.decade) === d ? 'selected' : ''}>${d}s</option>`).join('')}</select>
          </div>
          <div class="field"><label>Min Votes</label><input id="fVotes" type="number" placeholder="200" value="${esc(session.filters.minVotes)}" style="width:95px" /></div>
          <label style="display:flex;align-items:center;gap:6px;font-size:.86rem;padding-bottom:6px">
            <input id="fHideSeen" type="checkbox" ${session.filters.hideSeen ? 'checked' : ''} /> Hide Seen
          </label>
          <button id="btnClearFilters" class="btn btn-sm">Clear</button>
        </div>
      </section>

      <section class="section">
        <div class="section-header"><h2>Trending &amp; Recent</h2></div>
        <div class="grid">${shelfA.length ? shelfA.map(cardHtml).join('') : '<p class="muted">Connect your TMDB proxy in <code>app.js</code> or broaden your filters.</p>'}</div>
      </section>

      ${shelfB.length ? `
      <section class="section">
        <div class="section-header"><h2>High-Rated (No Repeats)</h2></div>
        <div class="grid">${shelfB.map(cardHtml).join('')}</div>
      </section>` : ''}
    `;

    const syncFilters = () => {
      session.filters = {
        genre: $('#fGenre').value,
        runtimeCap: $('#fRuntime').value,
        language: $('#fLang').value.trim().toLowerCase(),
        decade: $('#fDecade').value,
        minVotes: $('#fVotes').value,
        hideSeen: $('#fHideSeen').checked
      };
      renderHome();
    };
    ['#fGenre', '#fRuntime', '#fLang', '#fDecade', '#fVotes', '#fHideSeen'].forEach(sel => $(sel).addEventListener('change', syncFilters));
    $('#btnClearFilters').addEventListener('click', () => {
      session.filters = { genre: '', runtimeCap: '', language: '', decade: '', minVotes: '', hideSeen: false };
      renderHome();
    });
    $('#btnSavePreset').addEventListener('click', () => {
      const name = prompt('Preset name:');
      if (!name) return;
      st.prefs.presets.push({ id: `p_${Date.now()}`, name: name.trim(), ...session.filters });
      S.touch(); updateChrome(); renderHome();
    });
    $$('[data-preset]').forEach(btn => btn.addEventListener('click', () => {
      const p = st.prefs.presets.find(x => x.id === btn.dataset.preset);
      if (!p) return;
      session.filters = { genre: p.genre || '', runtimeCap: p.runtimeCap || '', language: p.language || '', decade: p.decade || '', minVotes: p.minVotes || '', hideSeen: !!p.hideSeen };
      renderHome();
    }));

    bindCards($('#appMain'));
  }

  function renderListPage(title, items, emptyMsg) {
    $('#appMain').innerHTML = `
      <section class="section">
        <div class="section-header"><h2>${esc(title)} (${items.length})</h2></div>
        ${items.length ? `<div class="grid">${items.map(cardHtml).join('')}</div>` : `<p class="muted">${esc(emptyMsg)}</p>`}
      </section>`;
    bindCards($('#appMain'));
  }

  async function renderPickPage() {
    await ensureCatalog();
    const st = S.getState();
    const wlKeys = new Set(st.watchlist.map(i => S.canonicalKey(getMediaType(i), i.id)));
    const pool = session.catalog.filter(i => !session.vetoedKeys.has(S.canonicalKey(getMediaType(i), i.id)));
    const picks = R.pickThree(pool, wlKeys, st.watched);
    const pair = R.pairDoubleFeature(st.watchlist.length >= 2 ? st.watchlist : session.catalog, 210);

    $('#appMain').innerHTML = `
      <section class="section">
        <div class="section-header">
          <h2>Pick For Us — Eliminate &amp; Narrow</h2>
          <button id="btnResetVetoes" class="btn btn-sm">Reset Vetoes</button>
        </div>
        <p class="muted">Strictly outside your Watchlist. Ranked with deterministic rules-based scoring (genre, keyword, cast, overview similarity, Bayesian rating, recency, MMR diversity).</p>
        <div class="grid grid-3">
          ${picks.length ? picks.map(p => `
            <div class="panel">
              <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px">
                <span class="badge badge-neutral">${esc(p.slot)}</span>
                <button class="btn btn-sm btn-danger" data-veto="${S.canonicalKey(getMediaType(p.item), p.item.id)}">Veto</button>
              </div>
              ${cardHtml(p.item)}
              <p class="muted" style="margin:8px 0 0">${esc(p.reason)}</p>
            </div>`).join('') : '<p class="muted">No eligible titles outside Watchlist.</p>'}
        </div>
      </section>

      <section class="panel">
        <h3>Double-Feature Runtime Budget</h3>
        <div style="display:flex;gap:8px;align-items:end;margin-bottom:10px">
          <div class="field"><label>Target evening (minutes)</label><input id="dfBudget" type="number" value="210" style="width:110px" /></div>
          <button id="btnCalcDf" class="btn btn-sm btn-primary">Pair Titles</button>
        </div>
        <div id="dfResult" class="muted">${pair ? `${esc(getTitle(pair.first))} (${pair.first.runtime}m) + ${esc(getTitle(pair.second))} (${pair.second.runtime}m) = <strong>${pair.totalMinutes} min</strong>` : 'Add runtime info on two titles to generate a pairing.'}</div>
      </section>`;

    $('#btnResetVetoes').addEventListener('click', () => { session.vetoedKeys.clear(); renderPickPage(); });
    $$('[data-veto]').forEach(btn => btn.addEventListener('click', () => { session.vetoedKeys.add(btn.dataset.veto); renderPickPage(); }));
    $('#btnCalcDf').addEventListener('click', () => {
      const budget = Number($('#dfBudget').value) || 210;
      const p = R.pairDoubleFeature(st.watchlist.length >= 2 ? st.watchlist : session.catalog, budget);
      $('#dfResult').innerHTML = p
        ? `${esc(getTitle(p.first))} (${p.first.runtime}m) + ${esc(getTitle(p.second))} (${p.second.runtime}m) = <strong>${p.totalMinutes} min</strong> (diff: ${p.diff}m)`
        : 'Not enough titles with runtime data.';
    });
    bindCards($('#appMain'));
  }

  function renderComparePage() {
    const items = session.compareKeys.map(findItemByKey).filter(Boolean);
    $('#appMain').innerHTML = `
      <section class="section">
        <div class="section-header"><h2>Side-by-Side Compare</h2><button id="btnClearCompare" class="btn btn-sm">Clear</button></div>
        ${items.length < 2 ? '<p class="muted">Click <code>⇄</code> on two cards anywhere in the app to compare them side by side.</p>' : `
        <table class="table">
          <thead><tr><th>Field</th><th>${esc(getTitle(items[0]))}</th><th>${esc(getTitle(items[1]))}</th></tr></thead>
          <tbody>
            <tr><td>Year</td><td>${getYear(items[0])}</td><td>${getYear(items[1])}</td></tr>
            <tr><td>Runtime</td><td>${items[0].runtime ? `${items[0].runtime} min` : '—'}</td><td>${items[1].runtime ? `${items[1].runtime} min` : '—'}</td></tr>
            <tr><td>TMDB Rating</td><td>${(Number(items[0].vote_average) || 0).toFixed(1)}</td><td>${(Number(items[1].vote_average) || 0).toFixed(1)}</td></tr>
            <tr><td>Animal-Harm Verdict</td>
              <td>${esc(computeDtddVerdict(S.canonicalKey(getMediaType(items[0]), items[0].id), S.getDtddCache()[S.canonicalKey(getMediaType(items[0]), items[0].id)]).label)}</td>
              <td>${esc(computeDtddVerdict(S.canonicalKey(getMediaType(items[1]), items[1].id), S.getDtddCache()[S.canonicalKey(getMediaType(items[1]), items[1].id)]).label)}</td>
            </tr>
          </tbody>
        </table>`}
      </section>`;
    $('#btnClearCompare').addEventListener('click', () => { session.compareKeys = []; updateChrome(); renderComparePage(); });
  }

  async function renderPerson(id) {
    let person = { name: `Person #${id}`, biography: '', combined_credits: { cast: [] } };
    try { person = await tmdbFetch(`/person?id=${id}`); } catch {}
    const credits = ((person.combined_credits && person.combined_credits.cast) || [])
      .filter(c => c.id && (c.media_type === 'movie' || c.media_type === 'tv'))
      .sort((a, b) => (b.vote_count || 0) - (a.vote_count || 0))
      .slice(0, 24);
    session.catalog = [...credits, ...session.catalog.filter(x => !credits.some(c => c.id === x.id && getMediaType(c) === getMediaType(x)))];

    $('#appMain').innerHTML = `
      <div class="detail-hero">
        <img class="detail-poster" src="${person.profile_path ? esc(CONFIG.IMG_BASE + person.profile_path) : ''}" alt="${esc(person.name || '')}" />
        <div>
          <h1 style="margin:0 0 6px">${esc(person.name || 'Person')}</h1>
          <p class="muted">${esc(person.known_for_department || '')} ${person.birthday ? `· Born ${esc(person.birthday)}` : ''}</p>
          <p>${esc((person.biography || 'No biography available.').slice(0, 900))}</p>
        </div>
      </div>
      <section class="section">
        <div class="section-header"><h2>Known For (${credits.length})</h2></div>
        <div class="grid">${credits.map(cardHtml).join('')}</div>
      </section>`;
    bindCards($('#appMain'));
  }

  async function renderDetail(mediaType, id) {
    const key = S.canonicalKey(mediaType, id);
    const st = S.getState();
    let item = findItemByKey(key);
    try {
      const fresh = await tmdbFetch(`/details?type=${mediaType}&id=${id}`);
      if (fresh && fresh.id) item = { ...item, ...fresh, media_type: mediaType };
    } catch {}
    if (!item) item = { id: Number(id), media_type: mediaType, title: `${mediaType.toUpperCase()} #${id}` };

    const dtdd = S.getDtddCache()[key];
    const verdict = computeDtddVerdict(key, dtdd);
    const timestamps = extractTimestamps(dtdd && dtdd.comments ? dtdd.comments : []);
    const resume = st.resume[key] || { serverId: 'vidfast', season: 1, episode: 1, note: '' };
    const servers = rankServers();
    const activeServer = servers[session.currentServerIdx % servers.length];
    const embedUrl = buildEmbedUrl(activeServer, mediaType, id, resume.season, resume.episode);

    // Trailer lookup from TMDB videos
    const videos = (item.videos && item.videos.results) || [];
    const trailer = videos.find(v => v.site === 'YouTube' && (v.type === 'Trailer' || v.type === 'Teaser'));

    // Real TMDB seasons & episode count
    const seasons = (item.seasons || []).filter(s => s.season_number >= 1);
    const activeSeasonObj = seasons.find(s => s.season_number === Number(resume.season)) || seasons[0];
    const epCount = activeSeasonObj && activeSeasonObj.episode_count ? activeSeasonObj.episode_count : 12;

    const cast = ((item.credits && item.credits.cast) || []).slice(0, 8);
    const ratingRec = st.prefs.ratings[key] || { chelsea: '', partner: '', rewatch: false };
    const noteRec = st.prefs.notes[key] || { text: '' };
    const isWatched = inList(st.watched, item);
    const checkedEps = new Set(st.prefs.episodeChecks[key] || []);

    const colParts = item.belongs_to_collection && Array.isArray(item.belongs_to_collection.parts) ? item.belongs_to_collection.parts : [];
    const colSeen = colParts.filter(p => st.watched.some(w => S.canonicalKey('movie', w.id) === S.canonicalKey('movie', p.id))).length;

    $('#appMain').innerHTML = `
      <div class="detail-hero">
        <img class="detail-poster" src="${item.poster_path ? esc(CONFIG.IMG_BASE + item.poster_path) : ''}" alt="${esc(getTitle(item))}" />
        <div>
          <h1 style="margin:0 0 6px">${esc(getTitle(item))} <span class="muted">(${getYear(item)})</span></h1>
          <p class="muted">${mediaType === 'tv' ? 'TV Series' : 'Movie'} · ${item.runtime ? `${item.runtime} min · ` : ''}★ ${(Number(item.vote_average) || 0).toFixed(1)}</p>
          <p>${esc(item.overview || 'No overview available.')}</p>

          <div class="dtdd-banner dtdd-${verdict.level}">
            <strong>Animal-Harm Safety: ${esc(verdict.label)}</strong>
            <div style="margin-top:6px;display:flex;flex-wrap:wrap;gap:6px">
              <button class="btn btn-sm" data-safety="vetted_safe">Lock: Vetted Safe</button>
              <button class="btn btn-sm" data-safety="skip">Lock: Skip</button>
              <button class="btn btn-sm" data-safety="">Clear Lock</button>
            </div>
          </div>

          <div style="display:flex;flex-wrap:wrap;gap:6px">
            <button id="dBtnWL" class="btn btn-sm">${inList(st.watchlist, item) ? '− Watchlist' : '+ Watchlist'}</button>
            <button id="dBtnWD" class="btn btn-sm btn-primary">${isWatched ? '✓ Watched' : 'Mark Watched'}</button>
            <button id="dBtnSL" class="btn btn-sm">${inList(st.prefs.shortlist, item) ? '− Shortlist' : '+ Shortlist'}</button>
            <button id="dBtnCmp" class="btn btn-sm">Compare</button>
            ${trailer ? `<button id="dBtnTrailer" class="btn btn-sm">Watch Trailer</button>` : ''}
          </div>
        </div>
      </div>

      <section class="panel">
        <h3>Player ${activeServer.tripped ? '<span class="badge badge-warn">Circuit Open</span>' : ''}</h3>
        <div class="player-controls">
          <select id="serverSelect">${servers.map((s, i) => `<option value="${i}" ${i === session.currentServerIdx % servers.length ? 'selected' : ''}>${esc(s.name)} (rel ${s.score}${s.tripped ? ' · tripped' : ''})</option>`).join('')}</select>
          <button id="btnSkipServer" class="btn btn-sm">Skip Server (S)</button>
          <button id="btnMarkServerOk" class="btn btn-sm">Works ✓</button>
          <button id="btnForceServer" class="btn btn-sm">${session.forceServerId === activeServer.id ? 'Clear Force' : 'Force Override'}</button>
          <input id="watchSiteInput" type="text" placeholder="Manual domain override" value="${esc(st.watchSite)}" style="padding:5px 8px;border-radius:6px;border:1px solid var(--border);min-width:190px" />
          <a id="btnOpenExt" class="btn btn-sm" href="${esc(embedUrl)}" target="_blank" rel="noopener">Open Tab ↗</a>
          <button id="btnCopyEmbed" class="btn btn-sm">Copy URL</button>
        </div>
        <div class="player-wrap"><iframe id="playerFrame" src="${esc(embedUrl)}" allowfullscreen loading="lazy"></iframe></div>

        <div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-top:8px">
          ${mediaType === 'tv' ? `
            <label class="muted">S <input id="resSeason" type="number" min="1" value="${resume.season}" style="width:54px" /></label>
            <label class="muted">E <input id="resEp" type="number" min="1" value="${resume.episode}" style="width:54px" /></label>` : ''}
          <input id="resNote" type="text" placeholder="Resume note (e.g. 42:15)" value="${esc(resume.note || '')}" style="flex:1;min-width:180px;padding:5px 8px;border-radius:6px;border:1px solid var(--border)" />
          <button id="btnSaveResume" class="btn btn-sm">Save Resume</button>
        </div>

        <div style="margin-top:12px">
          <strong>Timestamp Skip Sheet</strong>
          ${timestamps.length ? `<ul>${timestamps.map(t => `<li><code>${esc(t.times.join(', '))}</code> — ${esc(t.text)}</li>`).join('')}</ul>` : '<p class="muted" style="margin:4px 0 0">No DTDD timestamps reported yet.</p>'}
        </div>
      </section>

      ${mediaType === 'tv' ? `
      <section class="panel">
        <div class="section-header">
          <h3>Episode Watch Checklist (Season ${resume.season} · ${epCount} eps)</h3>
          <div style="display:flex;gap:6px">
            <button id="btnNextEp" class="btn btn-sm btn-primary">Next Unwatched</button>
            <button id="btnRandEp" class="btn btn-sm">Random Episode</button>
          </div>
        </div>
        <div class="episode-grid">
          ${Array.from({ length: epCount }, (_, idx) => {
            const ep = idx + 1;
            const epKey = `${resume.season}:${ep}`;
            const done = checkedEps.has(epKey);
            return `<label class="ep-item ${done ? 'done' : ''} ${ep === Number(resume.episode) ? 'active' : ''}">
              <input type="checkbox" data-ep="${epKey}" ${done ? 'checked' : ''} /> S${resume.season}E${ep}
            </label>`;
          }).join('')}
        </div>
      </section>` : ''}

      ${cast.length ? `
      <section class="panel">
        <h3>Top Cast</h3>
        <div class="cast-grid">
          ${cast.map(c => `
            <div class="cast-card" data-person="${c.id}">
              <img src="${c.profile_path ? esc(CONFIG.IMG_BASE + c.profile_path) : ''}" alt="${esc(c.name)}" loading="lazy" />
              <div style="font-weight:700;margin-top:4px">${esc(c.name)}</div>
              <div class="muted" style="font-size:.76rem">${esc(c.character || '')}</div>
            </div>`).join('')}
        </div>
      </section>` : ''}

      <section class="panel">
        <h3>Ratings &amp; Spoiler-Gated Notes</h3>
        <div style="display:flex;flex-wrap:wrap;gap:12px;align-items:end;margin-bottom:10px">
          <div class="field"><label>Chelsea (1–10)</label><input id="rateChelsea" type="number" min="1" max="10" value="${esc(ratingRec.chelsea)}" style="width:80px" /></div>
          <div class="field"><label>Partner (1–10)</label><input id="ratePartner" type="number" min="1" max="10" value="${esc(ratingRec.partner)}" style="width:80px" /></div>
          <label style="display:flex;align-items:center;gap:6px;padding-bottom:6px"><input id="rateRewatch" type="checkbox" ${ratingRec.rewatch ? 'checked' : ''} /> Would Rewatch</label>
          <button id="btnSaveRatings" class="btn btn-sm">Save Ratings</button>
        </div>
        <div>
          <button id="btnToggleNote" class="btn btn-sm">${isWatched ? 'Edit Personal Note' : 'Reveal Spoiler-Gated Note'}</button>
          <div id="noteWrap" class="${isWatched ? '' : 'hidden'}" style="margin-top:8px">
            <textarea id="noteText" rows="3" style="width:100%;padding:8px;border-radius:8px;border:1px solid var(--border)" placeholder="Personal notes (hidden until watched or revealed)...">${esc(noteRec.text)}</textarea>
            <button id="btnSaveNote" class="btn btn-sm" style="margin-top:6px">Save Note</button>
          </div>
        </div>
      </section>

      ${colParts.length ? `
      <section class="panel">
        <h3>Franchise Progress: ${colSeen} of ${colParts.length}</h3>
        <div class="chips">${colParts.map(p => `<a class="chip" href="#/movie/${p.id}">${esc(p.title)}</a>`).join('')}</div>
      </section>` : ''}
    `;

    $('#dBtnWL').addEventListener('click', () => { toggleInList('watchlist', item); renderDetail(mediaType, id); });
    $('#dBtnWD').addEventListener('click', () => { toggleInList('watched', item); renderDetail(mediaType, id); });
    $('#dBtnSL').addEventListener('click', () => { toggleInList('shortlist', item); renderDetail(mediaType, id); });
    $('#dBtnCmp').addEventListener('click', () => toggleCompare(item));
    if (trailer && $('#dBtnTrailer')) {
      $('#dBtnTrailer').addEventListener('click', () => {
        $('#modalTitle').textContent = `${getTitle(item)} — Trailer`;
        $('#modalBody').innerHTML = `<div class="player-wrap"><iframe src="https://www.youtube-nocookie.com/embed/${encodeURIComponent(trailer.key)}" allowfullscreen></iframe></div>`;
        $('#modalFooter').innerHTML = `<button class="btn btn-sm" id="tClose">Close</button>`;
        $('#modalBackdrop').classList.remove('hidden');
        $('#tClose').addEventListener('click', () => { $('#modalBody').innerHTML = ''; $('#modalBackdrop').classList.add('hidden'); });
      });
    }

    $$('[data-person]').forEach(el => el.addEventListener('click', () => { location.hash = `#/person/${el.dataset.person}`; }));
    $$('[data-safety]').forEach(b => b.addEventListener('click', () => {
      if (b.dataset.safety) st.prefs.safetyOverrides[key] = b.dataset.safety;
      else delete st.prefs.safetyOverrides[key];
      S.touch(); updateChrome(); renderDetail(mediaType, id);
    }));

    $('#serverSelect').addEventListener('change', (e) => { session.currentServerIdx = Number(e.target.value); renderDetail(mediaType, id); });
    $('#btnSkipServer').addEventListener('click', () => {
      const h = S.recordServerOutcome(activeServer.id, false, 'user_skip');
      if (h.fails >= 3) session.circuitOpen.add(activeServer.id);
      session.currentServerIdx++;
      toast(`Skipped ${activeServer.name}${h.fails >= 3 ? ' (circuit opened)' : ''}`);
      renderDetail(mediaType, id);
    });
    $('#btnMarkServerOk').addEventListener('click', () => {
      S.recordServerOutcome(activeServer.id, true, 'ok');
      session.circuitOpen.delete(activeServer.id);
      toast(`Recorded success for ${activeServer.name}`);
      renderDetail(mediaType, id);
    });
    $('#btnForceServer').addEventListener('click', () => {
      session.forceServerId = session.forceServerId === activeServer.id ? null : activeServer.id;
      toast(session.forceServerId ? `Forced ${activeServer.name}` : 'Cleared server force');
      renderDetail(mediaType, id);
    });
    $('#watchSiteInput').addEventListener('change', (e) => { st.watchSite = e.target.value.trim(); S.touch(); updateChrome(); renderDetail(mediaType, id); });
    $('#btnCopyEmbed').addEventListener('click', async () => {
      try { await navigator.clipboard.writeText(embedUrl); toast('Embed URL copied'); } catch { toast('Copy failed'); }
    });
    $('#btnSaveResume').addEventListener('click', () => {
      st.resume[key] = {
        serverId: activeServer.id,
        season: $('#resSeason') ? Number($('#resSeason').value) || 1 : 1,
        episode: $('#resEp') ? Number($('#resEp').value) || 1 : 1,
        note: $('#resNote').value.trim()
      };
      S.touch(); updateChrome(); renderDetail(mediaType, id);
    });

    if (mediaType === 'tv') {
      $$('[data-ep]').forEach(cb => cb.addEventListener('change', () => {
        const list = new Set(st.prefs.episodeChecks[key] || []);
        if (cb.checked) list.add(cb.dataset.ep); else list.delete(cb.dataset.ep);
        st.prefs.episodeChecks[key] = [...list];
        S.touch(); updateChrome();
        if (cb.checked) {
          const [s, e] = cb.dataset.ep.split(':').map(Number);
          if (e < epCount && confirm(`Up Next: Jump to S${s}E${e + 1}?`)) {
            st.resume[key] = { ...resume, season: s, episode: e + 1 };
            S.touch(); renderDetail(mediaType, id);
          }
        }
      }));
      $('#btnNextEp').addEventListener('click', () => {
        for (let ep = 1; ep <= epCount; ep++) {
          if (!checkedEps.has(`${resume.season}:${ep}`)) {
            st.resume[key] = { ...resume, episode: ep };
            S.touch(); renderDetail(mediaType, id); return;
          }
        }
        toast('All episodes in this season are checked!');
      });
      $('#btnRandEp').addEventListener('click', () => {
        const ep = 1 + Math.floor(Math.random() * epCount);
        st.resume[key] = { ...resume, episode: ep };
        S.touch(); renderDetail(mediaType, id);
      });
    }

    $('#btnSaveRatings').addEventListener('click', () => {
      st.prefs.ratings[key] = { chelsea: $('#rateChelsea').value, partner: $('#ratePartner').value, rewatch: $('#rateRewatch').checked };
      S.touch(); updateChrome(); toast('Ratings saved to draft');
    });
    $('#btnToggleNote').addEventListener('click', () => $('#noteWrap').classList.toggle('hidden'));
    $('#btnSaveNote').addEventListener('click', () => {
      st.prefs.notes[key] = { text: $('#noteText').value, updatedAt: new Date().toISOString() };
      S.touch(); updateChrome(); toast('Note saved to draft');
    });
  }

  function renderSettings() {
    const st = S.getState();
    const snaps = S.getSnapshots();
    $('#appMain').innerHTML = `
      <section class="panel">
        <h2>Per-Species Animal Safety Toggles</h2>
        <p class="muted">Changing these immediately recalculates cached animal-harm verdicts.</p>
        <div style="display:flex;flex-wrap:wrap;gap:14px">
          ${Object.keys(st.prefs.species).map(sp => `
            <label style="display:flex;align-items:center;gap:6px;text-transform:capitalize">
              <input type="checkbox" data-species="${sp}" ${st.prefs.species[sp] ? 'checked' : ''} /> ${sp}
            </label>`).join('')}
        </div>
      </section>

      <section class="panel">
        <h2>Backup, Import &amp; Rolling Snapshots</h2>
        <div style="display:flex;flex-wrap:wrap;gap:8px;margin-bottom:12px">
          <button id="btnExport" class="btn btn-primary">Export JSON Backup</button>
          <select id="importMode"><option value="merge">Import Mode: Merge</option><option value="replace">Import Mode: Replace</option></select>
          <input id="importFile" type="file" accept="application/json" />
        </div>
        <h3>Rolling Local Snapshots (Last 5)</h3>
        ${snaps.length ? `<ul>${snaps.map(s => `<li style="margin-bottom:6px">${esc(s.label)} <span class="muted">(${esc(s.ts.slice(0, 19).replace('T', ' '))})</span> <button class="btn btn-sm" data-rollback="${s.id}">Rollback to Draft</button></li>`).join('')}</ul>` : '<p class="muted">Snapshots are created automatically every time you click Save Changes.</p>'}
      </section>`;

    $$('[data-species]').forEach(cb => cb.addEventListener('change', () => {
      st.prefs.species[cb.dataset.species] = cb.checked;
      S.touch(); updateChrome();
      Object.keys(S.getDtddCache()).forEach(updateDtddBadgesInDom);
    }));

    $('#btnExport').addEventListener('click', () => {
      const blob = new Blob([S.exportJSON()], { type: 'application/json' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `ccwi-backup-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      updateChrome();
    });

    $('#importFile').addEventListener('change', (e) => {
      const file = e.target.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        const res = S.importJSON(String(reader.result), $('#importMode').value);
        if (!res.ok) toast(`Import failed: ${res.error}`);
        else { updateChrome(); toast(`Imported into draft (+${res.diff.added} / −${res.diff.removed} / ~${res.diff.edited})`); renderSettings(); }
      };
      reader.readAsText(file);
    });

    $$('[data-rollback]').forEach(btn => btn.addEventListener('click', () => {
      if (S.rollbackSnapshot(btn.dataset.rollback)) { updateChrome(); toast('Snapshot loaded into draft buffer'); }
    }));
  }

  function openDiffModal() {
    const diff = S.getDiff();
    $('#modalTitle').textContent = 'Draft Diff Preview';
    $('#modalBody').innerHTML = diff.lines.length ? `<ul>${diff.lines.map(l => `<li><code>${esc(l)}</code></li>`).join('')}</ul>` : '<p class="muted">No unsaved changes.</p>';
    $('#modalFooter').innerHTML = `<button class="btn btn-sm" id="mClose">Close</button>`;
    $('#modalBackdrop').classList.remove('hidden');
    $('#mClose').addEventListener('click', () => $('#modalBackdrop').classList.add('hidden'));
  }

  function renderRoute() {
    updateChrome();
    const h = location.hash || '#/';
    const m = h.match(/^#\/(movie|tv)\/(\d+)/);
    if (m) return renderDetail(m[1], m[2]);
    const p = h.match(/^#\/person\/(\d+)/);
    if (p) return renderPerson(p[1]);
    if (h === '#/watchlist') return renderListPage('Watchlist', S.getState().watchlist, 'Your Watchlist is empty.');
    if (h === '#/watched') return renderListPage('Watched', S.getState().watched, 'Nothing marked watched yet.');
    if (h === '#/shortlist') return renderListPage("Tonight's Shortlist", S.getState().prefs.shortlist, 'Add contenders with + SL for quick narrowing tonight.');
    if (h === '#/pick') return renderPickPage();
    if (h === '#/compare') return renderComparePage();
    if (h === '#/settings') return renderSettings();
    return renderHome();
  }

  // Search + history
  const searchInput = $('#searchInput');
  const histMenu = $('#searchHistoryMenu');
  function showHistory() {
    const hist = S.getState().prefs.searchHistory || [];
    if (!hist.length) { histMenu.classList.add('hidden'); return; }
    histMenu.innerHTML = hist.slice(0, 6).map(q => `<div class="dropdown-item" data-q="${esc(q)}">${esc(q)}</div>`).join('');
    histMenu.classList.remove('hidden');
    $$('[data-q]', histMenu).forEach(el => el.addEventListener('mousedown', () => { searchInput.value = el.dataset.q; runSearch(el.dataset.q); }));
  }
  async function runSearch(q) {
    q = q.trim();
    if (!q) return;
    const hist = S.getState().prefs.searchHistory;
    const idx = hist.indexOf(q);
    if (idx >= 0) hist.splice(idx, 1);
    hist.unshift(q);
    if (hist.length > 10) hist.pop();
    S.touch(); updateChrome();
    histMenu.classList.add('hidden');

    try {
      const data = await tmdbFetch(`/search?q=${encodeURIComponent(q)}`);
      const results = (Array.isArray(data) ? data : (data.results || [])).filter(r => r.media_type !== 'person');
      session.catalog = [...results, ...session.catalog.filter(c => !results.some(r => r.id === c.id && getMediaType(r) === getMediaType(c)))];
      renderListPage(`Search: "${q}"`, results, 'No matches found.');
    } catch {
      const local = session.catalog.filter(i => `${getTitle(i)} ${i.original_title || ''} ${i.original_name || ''}`.toLowerCase().includes(q.toLowerCase()));
      renderListPage(`Local Search: "${q}"`, local, 'Offline or proxy unreachable.');
    }
  }
  searchInput.addEventListener('focus', showHistory);
  searchInput.addEventListener('blur', () => setTimeout(() => histMenu.classList.add('hidden'), 150));
  searchInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') runSearch(searchInput.value); });

  $$('[data-nav]').forEach(btn => btn.addEventListener('click', () => { location.hash = btn.dataset.nav === 'home' ? '#/' : `#/${btn.dataset.nav}`; }));
  $('#btnDiffPreview').addEventListener('click', openDiffModal);
  $('#btnSaveDraft').addEventListener('click', () => { S.save('Manual save'); updateChrome(); toast('Changes saved to localStorage'); });
  $('#btnDiscardDraft').addEventListener('click', () => { S.discard(); updateChrome(); renderRoute(); toast('Draft changes discarded'); });
  $('#modalClose').addEventListener('click', () => { $('#modalBody').innerHTML = ''; $('#modalBackdrop').classList.add('hidden'); });

  // Command bar + keyboard navigation (arrows/Enter on cards)
  const commands = [
    { label: 'Go: Discover', run: () => { location.hash = '#/'; } },
    { label: 'Go: Watchlist', run: () => { location.hash = '#/watchlist'; } },
    { label: 'Go: Watched', run: () => { location.hash = '#/watched'; } },
    { label: "Go: Tonight's Shortlist", run: () => { location.hash = '#/shortlist'; } },
    { label: 'Go: Pick For Us', run: () => { location.hash = '#/pick'; } },
    { label: 'Go: Compare', run: () => { location.hash = '#/compare'; } },
    { label: 'Go: Safety & Backup', run: () => { location.hash = '#/settings'; } },
    { label: 'Action: Save Draft Changes', run: () => { S.save('Command bar save'); updateChrome(); toast('Saved'); } }
  ];
  function renderCmds(filter = '') {
    const hits = commands.filter(c => c.label.toLowerCase().includes(filter.toLowerCase()));
    $('#cmdResults').innerHTML = hits.map((c, i) => `<div class="dropdown-item" data-cmd="${i}">${esc(c.label)}</div>`).join('');
    $$('[data-cmd]').forEach((el, i) => el.addEventListener('click', () => { $('#cmdBarBackdrop').classList.add('hidden'); hits[i].run(); }));
  }
  $('#cmdInput').addEventListener('input', (e) => renderCmds(e.target.value));

  document.addEventListener('keydown', (e) => {
    const tag = (e.target.tagName || '').toLowerCase();
    const typing = tag === 'input' || tag === 'textarea' || tag === 'select';
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      $('#cmdBarBackdrop').classList.remove('hidden');
      $('#cmdInput').value = '';
      renderCmds('');
      $('#cmdInput').focus();
      return;
    }
    if (e.key === 'Escape') {
      $('#modalBody').innerHTML = '';
      $('#modalBackdrop').classList.add('hidden');
      $('#cmdBarBackdrop').classList.add('hidden');
      histMenu.classList.add('hidden');
      return;
    }
    if (typing) return;
    if (e.key === '/') { e.preventDefault(); searchInput.focus(); return; }
    if (e.key.toLowerCase() === 's' && $('#btnSkipServer')) { $('#btnSkipServer').click(); return; }

    // Arrow / Enter navigation across cards
    const cards = $$('.card');
    if (cards.length && (e.key === 'ArrowRight' || e.key === 'ArrowLeft' || e.key === 'Enter')) {
      const idx = cards.indexOf(document.activeElement);
      if (e.key === 'ArrowRight') { e.preventDefault(); cards[(idx + 1) % cards.length].focus(); }
      else if (e.key === 'ArrowLeft') { e.preventDefault(); cards[(idx - 1 + cards.length) % cards.length].focus(); }
      else if (e.key === 'Enter' && idx >= 0 && cards[idx].dataset.openUrl) { location.hash = cards[idx].dataset.openUrl; }
    }
  });

  window.addEventListener('hashchange', renderRoute);
  renderRoute();
})();
