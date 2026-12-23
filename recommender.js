/* Deterministic rules-based ranking engine (no AI/ML).
 * Uses genre/keyword overlap, recency weighting, Bayesian rating smoothing,
 * MMR diversity selection, and an exploration slot.
 */
window.CCWIRecommender = (function () {
  function bayesianRating(voteAvg, voteCount, priorMean = 6.8, priorWeight = 250) {
    const v = Math.max(0, Number(voteCount) || 0);
    const r = Math.max(0, Number(voteAvg) || 0);
    return (v / (v + priorWeight)) * r + (priorWeight / (v + priorWeight)) * priorMean;
  }

  function jaccardOverlap(aIds, bIds) {
    if (!aIds.length || !bIds.length) return 0;
    const setA = new Set(aIds);
    let inter = 0;
    for (const id of bIds) if (setA.has(id)) inter++;
    return inter / (setA.size + bIds.length - inter);
  }

  function buildProfile(watched) {
    const genreCounts = new Map();
    const recentYears = [];
    for (const item of watched) {
      const genres = item.genre_ids || (item.genres ? item.genres.map(g => g.id) : []);
      for (const g of genres) genreCounts.set(g, (genreCounts.get(g) || 0) + 1);
      const y = Number((item.release_date || item.first_air_date || '').slice(0, 4));
      if (y > 1900) recentYears.push(y);
    }
    const maxG = Math.max(1, ...genreCounts.values());
    const genreWeights = new Map();
    genreCounts.forEach((c, g) => genreWeights.set(g, c / maxG));
    const avgYear = recentYears.length ? recentYears.reduce((a, b) => a + b, 0) / recentYears.length : 2016;
    return { genreWeights, avgYear, topGenres: [...genreWeights.keys()] };
  }

  function scoreCandidate(item, profile) {
    const genres = item.genre_ids || (item.genres ? item.genres.map(g => g.id) : []);
    let genreScore = 0;
    if (genres.length && profile.genreWeights.size) {
      const sum = genres.reduce((acc, g) => acc + (profile.genreWeights.get(g) || 0), 0);
      genreScore = sum / genres.length;
    }
    const year = Number((item.release_date || item.first_air_date || '').slice(0, 4)) || profile.avgYear;
    const recencyWeight = Math.max(0, 1 - Math.abs(year - profile.avgYear) / 40);
    const bayes = bayesianRating(item.vote_average, item.vote_count) / 10;

    return {
      score: 0.45 * genreScore + 0.35 * bayes + 0.20 * recencyWeight,
      genres
    };
  }

  // MMR reranking to avoid three nearly identical picks
  function mmrSelect(scored, k = 3, lambda = 0.72) {
    const chosen = [];
    const pool = [...scored];
    while (chosen.length < k && pool.length) {
      let bestIdx = 0;
      let bestVal = -Infinity;
      for (let i = 0; i < pool.length; i++) {
        const cand = pool[i];
        const maxSim = chosen.length
          ? Math.max(...chosen.map(c => jaccardOverlap(cand.genres, c.genres)))
          : 0;
        const val = lambda * cand.score - (1 - lambda) * maxSim;
        if (val > bestVal) {
          bestVal = val;
          bestIdx = i;
        }
      }
      chosen.push(pool.splice(bestIdx, 1)[0]);
    }
    return chosen;
  }

  // Returns 3 cards strictly outside Watchlist: match, crowd-pleaser, wildcard
  function pickThree(candidates, watchlistSet, watched) {
    const profile = buildProfile(watched);
    const eligible = candidates.filter(c => {
      const key = window.CCWIStorage.canonicalKey(c.media_type, c.id);
      return !watchlistSet.has(key);
    });
    if (!eligible.length) return [];

    const scored = eligible.map(item => ({ item, ...scoreCandidate(item, profile) }));
    scored.sort((a, b) => b.score - a.score);

    const match = scored[0];
    const crowdSorted = [...eligible]
      .filter(i => i.id !== match.item.id)
      .sort((a, b) => bayesianRating(b.vote_average, b.vote_count) - bayesianRating(a.vote_average, a.vote_count));
    const crowd = crowdSorted[0] ? { item: crowdSorted[0], reason: 'Safe crowd-pleaser' } : null;

    const usedIds = new Set([match.item.id, crowd ? crowd.item.id : -1]);
    const remaining = scored.filter(s => !usedIds.has(s.item.id));
    const mmr = mmrSelect(remaining, 1, 0.45);
    const wildcard = mmr[0] || remaining[Math.floor(remaining.length / 2)] || null;

    const result = [{ item: match.item, slot: 'Match', reason: 'Strongest genre & rating fit' }];
    if (crowd) result.push({ item: crowd.item, slot: 'Crowd-Pleaser', reason: crowd.reason });
    if (wildcard) result.push({ item: wildcard.item, slot: 'Wildcard', reason: 'Exploration pick for variety' });
    return result;
  }

  // Double-feature pairing to fit a target runtime window (minutes)
  function pairDoubleFeature(items, targetMinutes = 210) {
    const withRuntime = items.filter(i => (Number(i.runtime) || 0) >= 60);
    if (withRuntime.length < 2) return null;
    let best = null;
    let bestDiff = Infinity;
    for (let i = 0; i < withRuntime.length; i++) {
      for (let j = i + 1; j < withRuntime.length; j++) {
        const total = Number(withRuntime[i].runtime) + Number(withRuntime[j].runtime);
        const diff = Math.abs(targetMinutes - total);
        if (diff < bestDiff) {
          bestDiff = diff;
          best = { first: withRuntime[i], second: withRuntime[j], totalMinutes: total, diff };
        }
      }
    }
    return best;
  }

  return {
    bayesianRating,
    buildProfile,
    scoreCandidate,
    pickThree,
    pairDoubleFeature
  };
})();
