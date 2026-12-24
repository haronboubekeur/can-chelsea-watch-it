export function parseGenres(genres) {
  if (Array.isArray(genres)) return genres.map((g) => (typeof g === 'string' ? g : g.name));
  try { return JSON.parse(genres || '[]').map((g) => (typeof g === 'string' ? g : g.name)); } catch { return []; }
}

export function pickForUs(watchlist, { safeOnly = true, maxRuntime = 120, genre = '' } = {}) {
  return watchlist
    .filter((i) => (!safeOnly || i.safety_status === 'Safe') && (!maxRuntime || !i.runtime || i.runtime <= maxRuntime) && (!genre || parseGenres(i.genres).some((g) => g.toLowerCase().includes(genre.toLowerCase()))))
    .map((i) => ({
      ...i,
      score: (i.pinned ? 50 : 0) + (i.priority || 0) * 10 + (i.safety_status === 'Safe' ? 25 : 0) + (i.runtime && i.runtime <= 95 ? 15 : 0) + (i.vote_average || 0) * 2,
    }))
    .sort((a, b) => b.score - a.score);
}

export function planDoubleFeature(watchlist, maxTotal = 210) {
  const pool = watchlist.filter((i) => i.runtime > 0 && i.safety_status !== 'Unsafe');
  const pairs = [];
  for (let i = 0; i < pool.length; i++) {
    for (let j = i + 1; j < pool.length; j++) {
      const a = pool[i], b = pool[j];
      if (a.tmdb_id === b.tmdb_id && a.media_type === b.media_type) continue;
      const total = Number(a.runtime) + Number(b.runtime);
      if (total <= maxTotal) pairs.push({ a, b, total, score: (a.pinned ? 20 : 0) + (b.pinned ? 20 : 0) });
    }
  }
  return pairs.sort((x, y) => y.score - x.score || y.total - x.total).slice(0, 12);
}