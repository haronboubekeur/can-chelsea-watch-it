window.CCWIStorage = (function () {
  const KEYS = {
    watchlist: "ccwi_v3_watchlist",
    watched: "ccwi_v3_watched",
    sensitivity: "ccwi_v3_sensitivity",
    resume: "ccwi_v3_resume",
    v2Prefs: "ccwi_v3_v2_prefs"
  };

  function read(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch (_) {
      return fallback;
    }
  }

  function write(key, val) {
    try { localStorage.setItem(key, JSON.stringify(val)); } catch (_) {}
  }

  function itemKey(item) {
    return `${item.media_type === "tv" ? "tv" : "movie"}:${Number(item.id)}`;
  }

  function getWatchlist() { return read(KEYS.watchlist, {}); }
  function getWatched() { return read(KEYS.watched, {}); }
  function saveWatchlist(map) { write(KEYS.watchlist, map); }
  function saveWatched(map) { write(KEYS.watched, map); }

  function getSensitivity() {
    return { hideUnsafeInRecs: false, flagLowData: true, ...read(KEYS.sensitivity, {}) };
  }

  function setSensitivity(patch) {
    const next = { ...getSensitivity(), ...patch };
    write(KEYS.sensitivity, next);
    return next;
  }

  function getResumeMap() { return read(KEYS.resume, {}); }
  function getResume(key) { return getResumeMap()[key] || null; }
  function setResume(key, data) {
    const map = getResumeMap();
    map[key] = { ...(map[key] || {}), ...data, key, updatedAt: Date.now() };
    write(KEYS.resume, map);
  }

  function getV2Prefs() {
    return { hideQueued: false, hideWatched: false, allowRewatchPick: false, ...read(KEYS.v2Prefs, {}) };
  }
  function setV2Prefs(patch) {
    const next = { ...getV2Prefs(), ...patch };
    write(KEYS.v2Prefs, next);
    return next;
  }

  function moveToWatchlist(item) {
    const k = itemKey(item);
    const wl = getWatchlist();
    const wd = getWatched();
    const prev = { wl: wl[k] || null, wd: wd[k] || null };
    delete wd[k];
    wl[k] = {
      key: k,
      id: Number(item.id),
      media_type: item.media_type === "tv" ? "tv" : "movie",
      title: item.title || prev.wl?.title || prev.wd?.title || "",
      poster_path: item.poster_path || prev.wl?.poster_path || prev.wd?.poster_path || "",
      release_date: item.release_date || prev.wl?.release_date || prev.wd?.release_date || "",
      vote_average: Number(item.vote_average ?? prev.wl?.vote_average ?? prev.wd?.vote_average ?? 0),
      popularity: Number(item.popularity ?? prev.wl?.popularity ?? prev.wd?.popularity ?? 0),
      genre_ids: item.genre_ids?.length ? item.genre_ids : (prev.wl?.genre_ids || prev.wd?.genre_ids || []),
      tags: prev.wl?.tags || [],
      note: prev.wl?.note || prev.wd?.note || "",
      rewatches: prev.wd?.rewatches || 0,
      addedAt: Date.now()
    };
    saveWatchlist(wl);
    saveWatched(wd);
    return prev;
  }

  function moveToWatched(item, flag = null) {
    const k = itemKey(item);
    const wl = getWatchlist();
    const wd = getWatched();
    const prev = { wl: wl[k] || null, wd: wd[k] || null };
    delete wl[k];
    const existingWd = wd[k];
    wd[k] = {
      key: k,
      id: Number(item.id),
      media_type: item.media_type === "tv" ? "tv" : "movie",
      title: item.title || prev.wl?.title || existingWd?.title || "",
      poster_path: item.poster_path || prev.wl?.poster_path || existingWd?.poster_path || "",
      release_date: item.release_date || prev.wl?.release_date || existingWd?.release_date || "",
      vote_average: Number(item.vote_average ?? prev.wl?.vote_average ?? existingWd?.vote_average ?? 0),
      popularity: Number(item.popularity ?? prev.wl?.popularity ?? existingWd?.popularity ?? 0),
      genre_ids: item.genre_ids?.length ? item.genre_ids : (prev.wl?.genre_ids || existingWd?.genre_ids || []),
      flag: flag !== null ? flag : (existingWd?.flag || null),
      note: prev.wl?.note || existingWd?.note || "",
      rewatches: existingWd ? (existingWd.rewatches || 1) + 1 : 1,
      watchedAt: Date.now()
    };
    saveWatchlist(wl);
    saveWatched(wd);
    return prev;
  }

  function setWatchedFlag(item, flag) {
    const k = itemKey(item);
    const wd = getWatched();
    if (!wd[k]) {
      moveToWatched(item, flag);
      return;
    }
    wd[k].flag = wd[k].flag === flag ? null : flag;
    saveWatched(wd);
  }

  function setNote(item, note) {
    const k = itemKey(item);
    const clean = String(note || "").slice(0, 240);
    const wl = getWatchlist();
    const wd = getWatched();
    if (wl[k]) { wl[k].note = clean; saveWatchlist(wl); }
    if (wd[k]) { wd[k].note = clean; saveWatched(wd); }
  }

  function toggleTag(item, tag) {
    const k = itemKey(item);
    const wl = getWatchlist();
    if (!wl[k]) return;
    const set = new Set(wl[k].tags || []);
    if (set.has(tag)) set.delete(tag);
    else set.add(tag);
    wl[k].tags = Array.from(set);
    saveWatchlist(wl);
  }

  function restoreSnapshot(key, prev) {
    const wl = getWatchlist();
    const wd = getWatched();
    if (prev.wl) wl[key] = prev.wl; else delete wl[key];
    if (prev.wd) wd[key] = prev.wd; else delete wd[key];
    saveWatchlist(wl);
    saveWatched(wd);
  }

  function exportBackup() {
    return JSON.stringify({
      version: 3,
      exportedAt: new Date().toISOString(),
      watchlist: getWatchlist(),
      watched: getWatched(),
      sensitivity: getSensitivity(),
      resume: getResumeMap()
    }, null, 2);
  }

  function importBackup(jsonText) {
    const data = JSON.parse(jsonText);
    const isMap = (v) => v && typeof v === "object" && !Array.isArray(v);
    if (!isMap(data)) throw new Error("Invalid backup root");
    if (data.version !== undefined && data.version !== 3 && data.version !== 2) {
      throw new Error("Unsupported backup version");
    }
    if (data.watchlist !== undefined) {
      if (!isMap(data.watchlist)) throw new Error("Invalid watchlist bucket");
      saveWatchlist(data.watchlist);
    }
    if (data.watched !== undefined) {
      if (!isMap(data.watched)) throw new Error("Invalid watched bucket");
      saveWatched(data.watched);
    }
    if (isMap(data.sensitivity)) setSensitivity(data.sensitivity);
    if (isMap(data.resume)) write(KEYS.resume, data.resume);
  }

  return {
    itemKey,
    getWatchlist,
    getWatched,
    getSensitivity,
    setSensitivity,
    getResumeMap,
    getResume,
    setResume,
    getV2Prefs,
    setV2Prefs,
    moveToWatchlist,
    moveToWatched,
    setWatchedFlag,
    setNote,
    toggleTag,
    restoreSnapshot,
    exportBackup,
    importBackup
  };
})();
