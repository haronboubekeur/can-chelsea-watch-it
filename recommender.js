// Deterministic rules-based recommender (no probabilistic models or scoring magic)
export function pickRecommendations(state, opts = {}) {
  const maxRuntime = opts.maxRuntime || 120;
  const safeOnly = Boolean(opts.safeOnly);
  const preferredTag = (opts.genre || '').toLowerCase();

  const watchedIds = new Set((state.diary_entries || []).map(d => Number(d.tmdb_id)));
  const candidates = (state.watchlist || [])
    .map(w => {
      const film = (state.films || []).find(f => Number(f.tmdb_id) === Number(w.tmdb_id));
      return film ? { ...film, priority: w.priority || 0 } : null;
    })
    .filter(Boolean)
    .filter(f => !watchedIds.has(Number(f.tmdb_id)))
    .filter(f => !safeOnly || f.safety_status === 'safe')
    .filter(f => !f.runtime || f.runtime <= maxRuntime)
    .filter(f => {
      if (!preferredTag) return true;
      const genres = Array.isArray(f.genres) ? f.genres : [];
      return genres.some(g => String(g).toLowerCase().includes(preferredTag));
    });

  return candidates.sort((a, b) => {
    const safetyRank = s => (s === 'safe' ? 3 : s === 'unvetted' ? 2 : s === 'caution' ? 1 : 0);
    const diff = safetyRank(b.safety_status) - safetyRank(a.safety_status);
    if (diff !== 0) return diff;
    if ((b.priority || 0) !== (a.priority || 0)) return (b.priority || 0) - (a.priority || 0);
    return (a.runtime || 999) - (b.runtime || 999);
  });
}
