window.CCWIRecommender = (function () {
  const WEIGHTS = {
    loved: 3.0,
    watched: 1.5,
    watchlist: 0.6,
    dropped: -2.8
  };

  const HALF_LIFE_DAYS = 45;

  function recencyDecay(updatedAt) {
    const ageDays = Math.max(0, (Date.now() - Number(updatedAt || Date.now())) / 86400000);
    return Math.pow(0.5, ageDays / HALF_LIFE_DAYS);
  }

  function eraBucket(dateStr) {
    const yr = Number(String(dateStr || "").slice(0, 4));
    if (!yr) return "unknown";
    return `${Math.floor(yr / 10) * 10}s`;
  }

  function runtimeBucket(rt) {
    const m = Number(rt || 0);
    if (!m) return "unknown";
    if (m < 50) return "short";
    if (m <= 115) return "standard";
    return "long";
  }

  function addWeighted(vec, key, val) {
    if (!key) return;
    vec[key] = (vec[key] || 0) + val;
  }

  function buildTasteVector(records, detailsCache, genreDocFreq) {
    const vec = {};
    const seeds = [];
    const blockedGenres = new Set();

    for (const rec of records) {
      const base = WEIGHTS[rec.state];
      if (base === undefined) continue;
      const w = base * recencyDecay(rec.updatedAt);
      const detail = detailsCache[rec.key]?.data || null;

      if (rec.state === "dropped") {
        for (const gid of rec.genre_ids || []) {
          blockedGenres.add(gid);
          addWeighted(vec, `g:${gid}`, w * 0.45);
        }
        continue;
      }

      seeds.push({ rec, weight: Math.abs(w), state: rec.state });
      addWeighted(vec, `type:${rec.media_type}`, w * 0.55);

      const genres = detail?.genre_ids?.length ? detail.genre_ids : (rec.genre_ids || []);
      for (const gid of genres) {
        const df = genreDocFreq[gid] || 1;
        const idf = Math.log(1 + 20 / df);
        addWeighted(vec, `g:${gid}`, w * idf);
      }

      const era = eraBucket(rec.release_date || detail?.release_date);
      if (era !== "unknown") addWeighted(vec, `era:${era}`, w * 0.35);

      const rt = runtimeBucket(detail?.runtime);
      if (rt !== "unknown") addWeighted(vec, `rt:${rt}`, w * 0.25);

      for (const kw of (detail?.keywords || []).slice(0, 8)) {
        addWeighted(vec, `kw:${kw.toLowerCase()}`, w * 0.5);
      }
      for (const cr of (detail?.creators || []).slice(0, 4)) {
        addWeighted(vec, `cr:${cr.toLowerCase()}`, w * 0.75);
      }
      for (const ca of (detail?.cast || []).slice(0, 5)) {
        addWeighted(vec, `ca:${ca.toLowerCase()}`, w * 0.3);
      }
    }

    seeds.sort((a, b) => b.weight - a.weight);
    return { vec, seeds, blockedGenres };
  }

  function dotSim(vec, candidate, detail, genreDocFreq) {
    let dot = 0;
    let normA = 0;
    let normB = 0;

    for (const v of Object.values(vec)) normA += v * v;
    if (normA === 0) return 0;

    const candVec = {};
    const tKey = `type:${candidate.media_type}`;
    candVec[tKey] = 0.55;

    const genres = detail?.genre_ids?.length ? detail.genre_ids : (candidate.genre_ids || []);
    for (const gid of genres) {
      const df = genreDocFreq[gid] || 1;
      const idf = Math.log(1 + 20 / df);
      candVec[`g:${gid}`] = (candVec[`g:${gid}`] || 0) + idf;
    }

    const era = eraBucket(candidate.release_date || detail?.release_date);
    if (era !== "unknown") candVec[`era:${era}`] = 0.35;

    const rt = runtimeBucket(detail?.runtime);
    if (rt !== "unknown") candVec[`rt:${rt}`] = 0.25;

    for (const kw of (detail?.keywords || []).slice(0, 8)) {
      candVec[`kw:${kw.toLowerCase()}`] = 0.5;
    }
    for (const cr of (detail?.creators || []).slice(0, 4)) {
      candVec[`cr:${cr.toLowerCase()}`] = 0.75;
    }
    for (const ca of (detail?.cast || []).slice(0, 5)) {
      candVec[`ca:${ca.toLowerCase()}`] = 0.3;
    }

    for (const [k, bVal] of Object.entries(candVec)) {
      normB += bVal * bVal;
      if (vec[k]) dot += vec[k] * bVal;
    }

    return dot / (Math.sqrt(normA) * Math.sqrt(normB || 1));
  }

  function blendVectors(chelseaVec, sharedVec, blend) {
    const alpha = Math.max(0, Math.min(1, Number(blend ?? 0.5)));
    const out = {};
    const keys = new Set([...Object.keys(chelseaVec), ...Object.keys(sharedVec)]);
    for (const k of keys) {
      const c = chelseaVec[k] || 0;
      const s = sharedVec[k] || 0;
      out[k] = (1 - alpha) * c + alpha * s;
    }
    return out;
  }

  function moodBoost(candidate, detail, mood) {
    const genres = new Set(candidate.genre_ids || []);
    const rt = Number(detail?.runtime || 0);
    if (mood === "quick") return (candidate.media_type === "tv" || (rt > 0 && rt <= 98)) ? 0.14 : -0.04;
    if (mood === "comfort") return (genres.has(35) || genres.has(16) || genres.has(10751) || genres.has(10749)) ? 0.16 : 0;
    if (mood === "discovery") return candidate.popularity < 80 && candidate.vote_average >= 7 ? 0.14 : 0;
    return 0;
  }

  function buildGenreDocFreq(candidates) {
    const df = {};
    for (const c of candidates) {
      for (const gid of c.genre_ids || []) df[gid] = (df[gid] || 0) + 1;
    }
    return df;
  }

  function computeGenreAffinities(records, detailsCache, candidates) {
    const df = buildGenreDocFreq(candidates);
    const cProf = buildTasteVector(records.filter(r => r.profile === "chelsea"), detailsCache, df);
    const sProf = buildTasteVector(records.filter(r => r.profile === "shared"), detailsCache, df);
    const prefs = window.CCWIStorage.getPrefs();
    const blended = blendVectors(cProf.vec, sProf.vec, prefs.blend);

    const scores = {};
    for (const [k, v] of Object.entries(blended)) {
      if (k.startsWith("g:")) scores[Number(k.slice(2))] = v;
    }
    const maxAbs = Math.max(1, ...Object.values(scores).map(Math.abs));
    const pctMap = {};
    for (const [gid, val] of Object.entries(scores)) {
      pctMap[gid] = Math.max(0, Math.min(100, Math.round(((val + maxAbs) / (2 * maxAbs)) * 100)));
    }
    return pctMap;
  }

  function rankCandidates(candidates, options = {}) {
    const chelseaMap = window.CCWIStorage.getProfileMap("chelsea");
    const sharedMap = window.CCWIStorage.getProfileMap("shared");
    const detailsCache = window.CCWIStorage.getDetailsCache();
    const prefs = window.CCWIStorage.getPrefs();
    const mood = options.mood || prefs.mood || "balanced";
    const rewatchMode = options.rewatchMode ?? prefs.rewatchMode ?? false;
    const blend = options.blend ?? prefs.blend ?? 0.5;
    const genreNames = options.genreNames || {};

    const allRecords = [
      ...Object.values(chelseaMap).map(r => ({ ...r, profile: "chelsea" })),
      ...Object.values(sharedMap).map(r => ({ ...r, profile: "shared" }))
    ];

    const df = buildGenreDocFreq(candidates);
    const cProf = buildTasteVector(allRecords.filter(r => r.profile === "chelsea"), detailsCache, df);
    const sProf = buildTasteVector(allRecords.filter(r => r.profile === "shared"), detailsCache, df);
    const blendedVec = blendVectors(cProf.vec, sProf.vec, blend);

    const hasHistory = allRecords.some(r => r.state === "loved" || r.state === "watched" || r.state === "watchlist");
    const seedTitle = (sProf.seeds[0] || cProf.seeds[0])?.rec?.title || "";

    const pool = [];
    for (const c of candidates) {
      const key = `${c.media_type}:${c.id}`;
      const existing = sharedMap[key] || chelseaMap[key];
      if (existing) {
        if (existing.state === "dropped") continue;
        if (!rewatchMode) continue;
        if (rewatchMode && existing.state !== "watched" && existing.state !== "loved") continue;
      }

      const detail = detailsCache[key]?.data || null;
      const sim = hasHistory ? dotSim(blendedVec, c, detail, df) : 0;
      const popScore = Math.min(1, Math.log10(1 + (c.popularity || 1)) / 3);
      const voteScore = Math.max(0, (c.vote_average || 0) / 10);
      const boost = moodBoost(c, detail, mood);

      const rawScore = hasHistory
        ? sim * 0.72 + voteScore * 0.16 + popScore * 0.12 + boost
        : popScore * 0.65 + voteScore * 0.35 + boost;

      const matchPct = hasHistory
        ? Math.max(52, Math.min(99, Math.round(55 + Math.max(0, sim) * 44)))
        : Math.max(50, Math.min(88, Math.round(voteScore * 85 + popScore * 15)));

      const gLabels = (c.genre_ids || []).map(id => genreNames[id]).filter(Boolean).slice(0, 2);
      const reason = hasHistory
        ? `${matchPct}% match • ${seedTitle ? `Similar to ${seedTitle}` : "Fits household history"}${gLabels.length ? ` • ${gLabels.join(" & ")}` : ""}`
        : `Starter pick • ${gLabels.length ? gLabels.join(" & ") : "Trending catalog"}`;

      pool.push({ ...c, score: rawScore, matchPct, reason });
    }

    // MMR-style diversity re-ranking (lambda = 0.78)
    pool.sort((a, b) => b.score - a.score);
    const selected = [];
    const remaining = pool.slice();
    const lambda = 0.78;

    while (remaining.length && selected.length < 24) {
      let bestIdx = 0;
      let bestMmr = -Infinity;

      for (let i = 0; i < remaining.length; i++) {
        const cand = remaining[i];
        let maxSim = 0;
        for (const picked of selected) {
          const aSet = new Set(cand.genre_ids || []);
          const bSet = new Set(picked.genre_ids || []);
          const inter = [...aSet].filter(g => bSet.has(g)).length;
          const union = new Set([...aSet, ...bSet]).size || 1;
          const jaccard = inter / union;
          const sameType = cand.media_type === picked.media_type ? 0.15 : 0;
          maxSim = Math.max(maxSim, jaccard * 0.85 + sameType);
        }
        const mmr = lambda * cand.score - (1 - lambda) * maxSim;
        if (mmr > bestMmr) {
          bestMmr = mmr;
          bestIdx = i;
        }
      }

      selected.push(remaining.splice(bestIdx, 1)[0]);
    }

    return { items: selected, hasHistory };
  }

  return { rankCandidates, computeGenreAffinities };
})();