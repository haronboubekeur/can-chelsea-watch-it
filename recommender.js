/* Deterministic rules-based ranking engine (no AI/ML).
 * Uses genre, keyword & cast overlap, lightweight TF-IDF overview similarity,
 * recency weighting, Bayesian rating smoothing, MMR diversity, and an exploration slot.
 */
window.CCWIRecommender = (function () {
  const STOP = new Set(['the','a','an','of','to','in','and','for','on','with','as','by','at','is','it','from','his','her','their','that','this','are','be','who','into']);

  function tokenize(text = '') {
    return String(text).toLowerCase().replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter(w => w.length > 2 && !STOP.has(w));
  }

  function bayesianRating(voteAvg, voteCount, priorMean = 6.8, priorWeight = 250) {
    const v = Math.max(0, Number(voteCount) || 0);
    const r = Math.max(0, Number(voteAvg) || 0);
    return (v / (v + priorWeight)) * r + (priorWeight / (v + priorWeight)) * priorMean;
  }

  function jaccard(aIds, bIds) {
    if (!aIds.length || !bIds.length) return 0;
    const setA = new Set(aIds);
    let inter = 0;
    for (const id of bIds) if (setA.has(id)) inter++;
    return inter / (setA.size + bIds.length - inter);
  }

  function cosineMaps(a, b) {
    let dot = 0, na = 0, nb = 0;
    a.forEach((v, k) => { na += v * v; if (b.has(k)) dot += v * b.get(k); });
    b.forEach(v => { nb += v * v; });
    return (na && nb) ? dot / (Math.sqrt(na) * Math.sqrt(nb)) : 0;
  }

  function buildProfile(watched) {
    const genreCounts = new Map();
    const keywordSet = new Set();
    const castSet = new Set();
    const termFreq = new Map();
    const recentYears = [];

    for (const item of watched) {
      const genres = item.genre_ids || (item.genres ? item.genres.map(g => g.id) : []);
      for (const g of genres) genreCounts.set(g, (genreCounts.get(g) || 0) + 1);
      for (const kw of (item.keywords || [])) keywordSet.add(typeof kw === 'object' ? kw.id : kw);
      for (const c of (item.cast_ids || [])) castSet.add(c);
      for (const t of tokenize(item.overview || '')) termFreq.set(t, (termFreq.get(t) || 0) + 1);
      const y = Number((item.release_date || item.first_air_date || '').slice(0, 4));
      if (y > 1900) recentYears.push(y);
    }

    const maxG = Math.max(1, ...genreCounts.values());
    const genreWeights = new Map();
    genreCounts.forEach((c, g) => genreWeights.set(g, c / maxG));
    const avgYear = recentYears.length ? recentYears.reduce((a, b) => a + b, 0) / recentYears.length : 2016;
    return { genreWeights, keywordSet, castSet, termFreq, avgYear };
  }

  function scoreCandidate(item, profile) {
    const genres = item.genre_ids || (item.genres ? item.genres.map(g => g.id) : []);
    const genreScore = genres.length && profile.genreWeights.size
      ? genres.reduce((acc, g) => acc + (profile.genreWeights.get(g) || 0), 0) / genres.length
      : 0;

    const kwIds = (item.keywords || []).map(k => typeof k === 'object' ? k.id : k);
    const kwScore = kwIds.length && profile.keywordSet.size ? jaccard(kwIds, [...profile.keywordSet]) : 0;

    const castIds = item.cast_ids || [];
    const castScore = castIds.length && profile.castSet.size ? jaccard(castIds, [...profile.castSet]) : 0;

    const itemTf = new Map();
    for (const t of tokenize(item.overview || '')) itemTf.set(t, (itemTf.get(t) || 0) + 1);
    const textScore = (itemTf.size && profile.termFreq.size) ? cosineMaps(itemTf, profile.termFreq) : 0;

    const year = Number((item.release_date || item.first_air_date || '').slice(0, 4)) || profile.avgYear;
    const recencyWeight = Math.max(0, 1 - Math.abs(year - profile.avgYear) / 40);
    const bayes = bayesianRating(item.vote_average, item.vote_count) / 10;

    const score = 0.35 * genreScore + 0.10 * kwScore + 0.05 * castScore + 0.10 * textScore + 0.28 * bayes + 0.12 * recencyWeight;
    return { score, genres, breakdown: { genreScore, kwScore, castScore, textScore, bayes, recencyWeight } };
  }

  function mmrSelect(scored, k = 3, lambda = 0.72) {
    const chosen = [];
    const pool = [...scored];
    while (chosen.length < k && pool.length) {
      let bestIdx = 0, bestVal = -Infinity;
      for (let i = 0; i < pool.length; i++) {
        const cand = pool[i];
        const maxSim = chosen.length ? Math.max(...chosen.map(c => jaccard(cand.genres, c.genres))) : 0;
        const val = lambda * cand.score - (1 - lambda) * maxSim;
        if (val > bestVal) { bestVal = val; bestIdx = i; }
      }
      chosen.push(pool.splice(bestIdx, 1)[0]);
    }
    return chosen;
  }

  // Strictly outside Watchlist: Match, Crowd-Pleaser, Wildcard
  function pickThree(candidates, watchlistSet, watched) {
    const profile = buildProfile(watched);
    const eligible = candidates.filter(c => !watchlistSet.has(window.CCWIStorage.canonicalKey(c.media_type, c.id)));
    if (!eligible.length) return [];

    const scored = eligible.map(item => ({ item, ...scoreCandidate(item, profile) }));
    scored.sort((a, b) => b.score - a.score);

    const match = scored[0];
    const crowdSorted = [...eligible]
      .filter(i => i.id !== match.item.id)
      .sort((a, b) => bayesianRating(b.vote_average, b.vote_count) - bayesianRating(a.vote_average, a.vote_count));
    const crowd = crowdSorted[0] ? { item: crowdSorted[0], reason: 'Highest Bayesian-smoothed audience rating' } : null;

    const usedIds = new Set([match.item.id, crowd ? crowd.item.id : -1]);
    const remaining = scored.filter(s => !usedIds.has(s.item.id));
    const mmr = mmrSelect(remaining, 1, 0.45);
    const wildcard = mmr[0] || remaining[Math.floor(remaining.length / 2)] || null;

    const out = [{ item: match.item, slot: 'Match', reason: 'Best genre, overview & rating fit' }];
    if (crowd) out.push({ item: crowd.item, slot: 'Crowd-Pleaser', reason: crowd.reason });
    if (wildcard) out.push({ item: wildcard.item, slot: 'Wildcard', reason: 'Exploration pick via MMR diversity' });
    return out;
  }

  function pairDoubleFeature(items, targetMinutes = 210) {
    const withRuntime = items.filter(i => (Number(i.runtime) || 0) >= 60);
    if (withRuntime.length < 2) return null;
    let best = null, bestDiff = Infinity;
    for (let i = 0; i < withRuntime.length; i++) {
      for (let j = i + 1; j < withRuntime.length; j++) {
        const total = Number(withRuntime[i].runtime) + Number(withRuntime[j].runtime);
        const diff = Math.abs(targetMinutes - total);
        if (diff < bestDiff) { bestDiff = diff; best = { first: withRuntime[i], second: withRuntime[j], totalMinutes: total, diff }; }
      }
    }
    return best;
  }

  return { bayesianRating, buildProfile, scoreCandidate, pickThree, pairDoubleFeature };
})();
