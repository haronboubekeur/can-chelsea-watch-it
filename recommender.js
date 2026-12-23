window.CCWIRecommender = (function () {
  function recommend(candidates, genreMap = {}) {
    const wl = window.CCWIStorage.getWatchlist();
    const wd = window.CCWIStorage.getWatched();
    const watchedList = Object.values(wd);

    const likedGenres = new Map();
    const droppedGenres = new Map();
    const typeCount = { movie: 0, tv: 0 };

    for (const item of watchedList) {
      typeCount[item.media_type] = (typeCount[item.media_type] || 0) + 1;
      const delta = item.flag === "dropped" ? -1 : item.flag === "loved" ? 2 : 1;
      for (const gid of item.genre_ids || []) {
        if (delta < 0) droppedGenres.set(gid, (droppedGenres.get(gid) || 0) + 1);
        else likedGenres.set(gid, (likedGenres.get(gid) || 0) + delta);
      }
    }

    const hasHistory = watchedList.length > 0;
    const seen = new Map();

    const scored = [];
    for (const c of candidates) {
      const k = `${c.media_type}:${c.id}`;
      if (seen.has(k) || wl[k] || wd[k]) continue;
      seen.set(k, true);

      let score = Number(c.popularity || 0) * 0.01 + Number(c.vote_average || 0) * 0.4;
      let reason = "Trending";

      if (hasHistory) {
        let bestGenre = null;
        let bestCount = 0;
        for (const gid of c.genre_ids || []) {
          const lc = likedGenres.get(gid) || 0;
          if (lc > 0) {
            score += lc * 1.6;
            if (lc > bestCount) { bestCount = lc; bestGenre = gid; }
          }
          const dc = droppedGenres.get(gid) || 0;
          if (dc > 0) score -= dc * 1.1;
        }
        if ((typeCount[c.media_type] || 0) > (typeCount[c.media_type === "movie" ? "tv" : "movie"] || 0)) {
          score += 0.8;
        }
        if (bestGenre && genreMap[bestGenre]) {
          reason = `Shares ${genreMap[bestGenre]}`;
        }
      }

      scored.push({ ...c, score, reason });
    }

    scored.sort((a, b) => b.score - a.score);
    return { items: scored.slice(0, 12), hasHistory };
  }

  return { recommend };
})();