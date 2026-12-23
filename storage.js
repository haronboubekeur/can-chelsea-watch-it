/* Storage & Draft Buffer for Can Chelsea Watch It (v2)
 * Preserves existing ccwi_v3_* localStorage keys without wiping user data.
 */
window.CCWIStorage = (function () {
  const KEYS = {
    watchlist: 'ccwi_v3_watchlist',
    watched: 'ccwi_v3_watched',
    sensitivity: 'ccwi_v3_sensitivity',
    watchSite: 'ccwi_v3_watch_site_override',
    resume: 'ccwi_v3_resume',
    prefs: 'ccwi_v2_prefs',
    snapshots: 'ccwi_v2_snapshots',
    dtddCache: 'ccwi_v2_dtdd_cache',
    serverHealth: 'ccwi_v2_server_health'
  };

  const DEFAULT_SPECIES = {
    dogs: true,
    cats: true,
    horses: true,
    wildlife: true,
    other: true
  };

  const DEFAULT_PREFS = {
    species: { ...DEFAULT_SPECIES },
    shortlist: [],
    presets: [
      { id: 'comfort', name: 'Comfort High-Vote', minVotes: 400, runtimeCap: 120, hideSeen: true, language: '' },
      { id: 'horror-hv', name: 'High-Vote Horror', genre: 27, minVotes: 500, hideSeen: true, language: '' }
    ],
    searchHistory: [],
    safetyOverrides: {}, // { [key]: 'vetted_safe' | 'skip' }
    episodeChecks: {},   // { [tvKey]: ['1:1', '1:2'] }
    notes: {},           // { [key]: { text, updatedAt } }
    ratings: {},         // { [key]: { chelsea: null, partner: null, rewatch: false } }
    lastBackupAt: null
  };

  function canonicalKey(mediaType, id) {
    return `${mediaType === 'tv' ? 'tv' : 'movie'}:${Number(id)}`;
  }

  function safeParse(raw, fallback) {
    if (!raw) return fallback;
    try {
      const parsed = JSON.parse(raw);
      return parsed == null ? fallback : parsed;
    } catch {
      return fallback;
    }
  }

  function clone(obj) {
    return JSON.parse(JSON.stringify(obj));
  }

  function readPersistedState() {
    const prefsRaw = safeParse(localStorage.getItem(KEYS.prefs), {});
    const sensRaw = safeParse(localStorage.getItem(KEYS.sensitivity), null);
    const prefs = {
      ...clone(DEFAULT_PREFS),
      ...prefsRaw,
      species: { ...DEFAULT_SPECIES, ...(prefsRaw.species || {}), ...(sensRaw && sensRaw.species ? sensRaw.species : {}) }
    };
    return {
      watchlist: safeParse(localStorage.getItem(KEYS.watchlist), []),
      watched: safeParse(localStorage.getItem(KEYS.watched), []),
      resume: safeParse(localStorage.getItem(KEYS.resume), {}),
      watchSite: localStorage.getItem(KEYS.watchSite) || '',
      prefs
    };
  }

  let committed = readPersistedState();
  let draft = clone(committed);
  let dirty = false;

  function computeDiff(base, current) {
    const baseW = new Map(base.watchlist.map(i => [canonicalKey(i.media_type, i.id), i]));
    const currW = new Map(current.watchlist.map(i => [canonicalKey(i.media_type, i.id), i]));
    const baseD = new Map(base.watched.map(i => [canonicalKey(i.media_type, i.id), i]));
    const currD = new Map(current.watched.map(i => [canonicalKey(i.media_type, i.id), i]));

    const lines = [];
    let added = 0, removed = 0, edited = 0;

    currW.forEach((v, k) => { if (!baseW.has(k)) { added++; lines.push(`+ Watchlist: ${v.title || v.name || k}`); } });
    baseW.forEach((v, k) => { if (!currW.has(k)) { removed++; lines.push(`− Watchlist: ${v.title || v.name || k}`); } });
    currD.forEach((v, k) => { if (!baseD.has(k)) { added++; lines.push(`+ Watched: ${v.title || v.name || k}`); } });
    baseD.forEach((v, k) => { if (!currD.has(k)) { removed++; lines.push(`− Watched: ${v.title || v.name || k}`); } });

    if (JSON.stringify(base.prefs.species) !== JSON.stringify(current.prefs.species)) {
      edited++; lines.push('~ Updated per-species sensitivity toggles');
    }
    if (JSON.stringify(base.prefs.safetyOverrides) !== JSON.stringify(current.prefs.safetyOverrides)) {
      edited++; lines.push('~ Updated manual safety overrides');
    }
    if (JSON.stringify(base.prefs.ratings) !== JSON.stringify(current.prefs.ratings)) {
      edited++; lines.push('~ Updated ratings / rewatch flags');
    }
    if (JSON.stringify(base.prefs.notes) !== JSON.stringify(current.prefs.notes)) {
      edited++; lines.push('~ Updated personal notes');
    }
    if (JSON.stringify(base.prefs.episodeChecks) !== JSON.stringify(current.prefs.episodeChecks)) {
      edited++; lines.push('~ Updated episode watch checklist');
    }
    if (JSON.stringify(base.prefs.shortlist) !== JSON.stringify(current.prefs.shortlist)) {
      edited++; lines.push('~ Updated Tonight's Shortlist');
    }
    if (JSON.stringify(base.prefs.presets) !== JSON.stringify(current.prefs.presets)) {
      edited++; lines.push('~ Updated saved filter presets');
    }
    if (base.watchSite !== current.watchSite) {
      edited++; lines.push(`~ Watch site override: ${current.watchSite || '(default)'}`);
    }
    if (JSON.stringify(base.resume) !== JSON.stringify(current.resume)) {
      edited++; lines.push('~ Updated resume memory');
    }

    return { added, removed, edited, total: added + removed + edited, lines };
  }

  function refreshDirty() {
    const diff = computeDiff(committed, draft);
    dirty = diff.total > 0;
    return diff;
  }

  function getSnapshots() {
    return safeParse(localStorage.getItem(KEYS.snapshots), []);
  }

  function pushSnapshot(state, label) {
    const list = getSnapshots();
    list.unshift({
      id: `snap_${Date.now()}`,
      ts: new Date().toISOString(),
      label: label || 'Manual save',
      state: clone(state)
    });
    localStorage.setItem(KEYS.snapshots, JSON.stringify(list.slice(0, 5)));
  }

  function commitDraft(label = 'Manual save') {
    pushSnapshot(committed, `Before: ${label}`);
    localStorage.setItem(KEYS.watchlist, JSON.stringify(draft.watchlist));
    localStorage.setItem(KEYS.watched, JSON.stringify(draft.watched));
    localStorage.setItem(KEYS.resume, JSON.stringify(draft.resume));
    localStorage.setItem(KEYS.watchSite, draft.watchSite || '');
    localStorage.setItem(KEYS.prefs, JSON.stringify(draft.prefs));
    localStorage.setItem(KEYS.sensitivity, JSON.stringify({ species: draft.prefs.species }));
    committed = clone(draft);
    dirty = false;
    return true;
  }

  function discardDraft() {
    draft = clone(committed);
    dirty = false;
  }

  function rollbackSnapshot(snapshotId) {
    const snap = getSnapshots().find(s => s.id === snapshotId);
    if (!snap) return false;
    draft = clone(snap.state);
    refreshDirty();
    return true;
  }

  function validateImport(data) {
    if (!data || typeof data !== 'object') return { ok: false, error: 'JSON root must be an object.' };
    if (!Array.isArray(data.watchlist) || !Array.isArray(data.watched)) {
      return { ok: false, error: 'Missing watchlist or watched array.' };
    }
    const checkItem = i => i && (Number.isFinite(Number(i.id)) && (i.media_type === 'movie' || i.media_type === 'tv'));
    if (!data.watchlist.every(checkItem) || !data.watched.every(checkItem)) {
      return { ok: false, error: 'One or more entries are missing valid id or media_type.' };
    }
    return { ok: true };
  }

  function exportJSON() {
    const payload = {
      schema: 'ccwi_v2',
      exportedAt: new Date().toISOString(),
      ...clone(committed)
    };
    committed.prefs.lastBackupAt = payload.exportedAt;
    draft.prefs.lastBackupAt = payload.exportedAt;
    localStorage.setItem(KEYS.prefs, JSON.stringify(committed.prefs));
    return JSON.stringify(payload, null, 2);
  }

  function importJSON(rawText, mode = 'merge') {
    let data;
    try { data = JSON.parse(rawText); } catch { return { ok: false, error: 'Invalid JSON syntax.' }; }
    const v = validateImport(data);
    if (!v.ok) return v;

    if (mode === 'replace') {
      draft.watchlist = clone(data.watchlist);
      draft.watched = clone(data.watched);
      if (data.resume && typeof data.resume === 'object') draft.resume = clone(data.resume);
      if (typeof data.watchSite === 'string') draft.watchSite = data.watchSite;
      if (data.prefs && typeof data.prefs === 'object') {
        draft.prefs = { ...clone(DEFAULT_PREFS), ...clone(data.prefs), species: { ...DEFAULT_SPECIES, ...(data.prefs.species || {}) } };
      }
    } else {
      const mergeList = (target, incoming) => {
        const seen = new Map(target.map(i => [canonicalKey(i.media_type, i.id), i]));
        incoming.forEach(i => seen.set(canonicalKey(i.media_type, i.id), i));
        return Array.from(seen.values());
      };
      draft.watchlist = mergeList(draft.watchlist, data.watchlist);
      draft.watched = mergeList(draft.watched, data.watched);
      draft.resume = { ...draft.resume, ...(data.resume || {}) };
      if (data.prefs) {
        draft.prefs.safetyOverrides = { ...draft.prefs.safetyOverrides, ...(data.prefs.safetyOverrides || {}) };
        draft.prefs.ratings = { ...draft.prefs.ratings, ...(data.prefs.ratings || {}) };
        draft.prefs.notes = { ...draft.prefs.notes, ...(data.prefs.notes || {}) };
        draft.prefs.episodeChecks = { ...draft.prefs.episodeChecks, ...(data.prefs.episodeChecks || {}) };
        draft.prefs.shortlist = mergeList(draft.prefs.shortlist, data.prefs.shortlist || []);
      }
    }
    refreshDirty();
    return { ok: true, diff: computeDiff(committed, draft) };
  }

  // DTDD cache helpers
  function getDtddCache() {
    return safeParse(localStorage.getItem(KEYS.dtddCache), {});
  }
  function setDtddCacheEntry(key, entry) {
    const cache = getDtddCache();
    cache[key] = { ...entry, cachedAt: Date.now() };
    localStorage.setItem(KEYS.dtddCache, JSON.stringify(cache));
  }

  // EWMA server reliability tracking
  function getServerHealth() {
    return safeParse(localStorage.getItem(KEYS.serverHealth), {});
  }
  function recordServerOutcome(serverId, ok, alpha = 0.3) {
    const health = getServerHealth();
    const prev = health[serverId] || { score: 0.75, fails: 0, lastFailAt: 0 };
    const sample = ok ? 1 : 0;
    const score = alpha * sample + (1 - alpha) * prev.score;
    health[serverId] = {
      score: Number(score.toFixed(3)),
      fails: ok ? 0 : prev.fails + 1,
      lastFailAt: ok ? prev.lastFailAt : Date.now()
    };
    localStorage.setItem(KEYS.serverHealth, JSON.stringify(health));
    return health[serverId];
  }

  window.addEventListener('beforeunload', (e) => {
    if (dirty) {
      e.preventDefault();
      e.returnValue = '';
    }
  });

  return {
    KEYS,
    canonicalKey,
    getState: () => draft,
    isDirty: () => dirty,
    getDiff: () => computeDiff(committed, draft),
    touch: refreshDirty,
    save: commitDraft,
    discard: discardDraft,
    getSnapshots,
    rollbackSnapshot,
    exportJSON,
    importJSON,
    getDtddCache,
    setDtddCacheEntry,
    getServerHealth,
    recordServerOutcome
  };
})();
