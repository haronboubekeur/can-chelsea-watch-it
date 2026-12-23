window.CCWIStorage = (function () {
  const KEYS = {
    chelsea: "ccwi_v2_history_chelsea",
    shared: "ccwi_v2_history_shared",
    prefs: "ccwi_v2_prefs",
    detailsCache: "ccwi_v2_details_cache"
  };

  let syncHook = null;

  function readJson(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch (_) {
      return fallback;
    }
  }

  function writeJson(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch (_) {}
  }

  function namespacedKey(item) {
    const type = item.media_type === "tv" ? "tv" : "movie";
    return `${type}:${Number(item.id)}`;
  }

  function defaultPrefs() {
    return {
      blend: 0.5,
      mood: "balanced",
      rewatchMode: false,
      workerUrl: "https://ccwi-tmdb-proxy.haronboubekeur3.workers.dev"
    };
  }

  function getPrefs() {
    return { ...defaultPrefs(), ...readJson(KEYS.prefs, {}) };
  }

  function setPrefs(patch) {
    const next = { ...getPrefs(), ...patch };
    writeJson(KEYS.prefs, next);
    if (syncHook) syncHook("prefs", next);
    return next;
  }

  function getProfileMap(profile) {
    const key = profile === "chelsea" ? KEYS.chelsea : KEYS.shared;
    return readJson(key, {});
  }

  function saveProfileMap(profile, map) {
    const key = profile === "chelsea" ? KEYS.chelsea : KEYS.shared;
    writeJson(key, map);
    if (syncHook) syncHook(profile, map);
  }

  function setSignal(item, state, options = {}) {
    const profile = options.profile === "chelsea" ? "chelsea" : "shared";
    const key = namespacedKey(item);
    const map = getProfileMap(profile);
    const prev = map[key] || null;

    if (state === null) {
      delete map[key];
      saveProfileMap(profile, map);
      return { prev, current: null };
    }

    const tags = Array.isArray(options.tags)
      ? options.tags
      : (prev && Array.isArray(prev.tags) ? prev.tags : []);

    const record = {
      key,
      id: Number(item.id),
      media_type: item.media_type === "tv" ? "tv" : "movie",
      title: item.title || (prev && prev.title) || "",
      poster_path: item.poster_path || (prev && prev.poster_path) || "",
      release_date: item.release_date || (prev && prev.release_date) || "",
      vote_average: Number(item.vote_average ?? (prev && prev.vote_average) ?? 0),
      popularity: Number(item.popularity ?? (prev && prev.popularity) ?? 0),
      genre_ids: Array.isArray(item.genre_ids) && item.genre_ids.length
        ? item.genre_ids
        : ((prev && prev.genre_ids) || []),
      state, // "watchlist" | "watched" | "loved" | "dropped"
      tags,
      note: options.note !== undefined ? String(options.note).slice(0, 160) : ((prev && prev.note) || ""),
      updatedAt: Date.now()
    };

    map[key] = record;
    saveProfileMap(profile, map);
    return { prev, current: record };
  }

  function toggleTag(item, tag, profile = "shared") {
    const key = namespacedKey(item);
    const map = getProfileMap(profile);
    const rec = map[key];
    if (!rec) return null;
    const set = new Set(rec.tags || []);
    if (set.has(tag)) set.delete(tag);
    else set.add(tag);
    rec.tags = Array.from(set);
    rec.updatedAt = Date.now();
    map[key] = rec;
    saveProfileMap(profile, map);
    return rec;
  }

  function getMergedHistory() {
    const chelsea = getProfileMap("chelsea");
    const shared = getProfileMap("shared");
    const keys = new Set([...Object.keys(chelsea), ...Object.keys(shared)]);
    const out = [];
    for (const k of keys) {
      const s = shared[k];
      const c = chelsea[k];
      out.push({ ...(c || {}), ...(s || {}), key: k });
    }
    return out.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  }

  function getDetailsCache() {
    return readJson(KEYS.detailsCache, {});
  }

  function setDetailsCache(key, detail) {
    const cache = getDetailsCache();
    cache[key] = { data: detail, cachedAt: Date.now() };
    writeJson(KEYS.detailsCache, cache);
  }

  function registerSyncHook(fn) {
    syncHook = typeof fn === "function" ? fn : null;
  }

  return {
    namespacedKey,
    getPrefs,
    setPrefs,
    getProfileMap,
    setSignal,
    toggleTag,
    getMergedHistory,
    getDetailsCache,
    setDetailsCache,
    registerSyncHook
  };
})();