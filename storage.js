window.CCWIStorage = (function () {
  const KEYS = {
    watchlist: "ccwi_v3_watchlist",
    watched: "ccwi_v3_watched",
    sensitivity: "ccwi_v3_sensitivity"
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
    return {
      hideUnsafeInRecs: false,
      flagLowData: true,
      ...read(KEYS.sensitivity, {})
    };
  }

  function setSensitivity(patch) {
    const next = { ...getSensitivity(), ...patch };
    write(KEYS.sensitivity, next);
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
      flag: flag !== null ? flag : (existingWd?.flag || null), // "loved" | "dropped" | null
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
    if (!wd[k]) moveToWatched(item, flag);
    else {
      wd[k].flag = wd[k].flag === flag ? null : flag;
      saveWatched(wd);
    }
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

  function removeItem(item) {
    const k = itemKey(item);
    const wl = getWatchlist();
    const wd = getWatched();
    const prev = { wl: wl[k] || null, wd: wd[k] || null };
    delete wl[k];
    delete wd[k];
    saveWatchlist(wl);
    saveWatched(wd);
    return prev;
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
      sensitivity: getSensitivity()
    }, null, 2);
  }

  function importBackup(jsonText) {
    const data = JSON.parse(jsonText);
    if (!data || typeof data !== "object") throw new Error("Invalid backup JSON");
    if (data.watchlist && typeof data.watchlist === "object") saveWatchlist(data.watchlist);
    if (data.watched && typeof data.watched === "object") saveWatched(data.watched);
    if (data.sensitivity && typeof data.sensitivity === "object") setSensitivity(data.sensitivity);
  }

  return {
    itemKey,
    getWatchlist,
    getWatched,
    getSensitivity,
    setSensitivity,
    moveToWatchlist,
    moveToWatched,
    setWatchedFlag,
    setNote,
    toggleTag,
    removeItem,
    restoreSnapshot,
    exportBackup,
    importBackup
  };
})();