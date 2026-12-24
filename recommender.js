/**
 * Can Chelsea Watch It — Deterministic Rules-Based Picker & Ranker
 * Pure rule filters and scoring only.
 */

export function scoreTitleForCouple(entry, state, rules = {}) {
  const title = entry.title || entry;
  if (!title) return { eligible: false, score: -999, reasons: ['Missing title data'] };

  const safetyOverrides = new Map((state.safety_overrides || []).map((s) => [s.title_id, s]));
  const override = safetyOverrides.get(title.id);
  const status = override?.status || title.safety_status || 'unvetted';
  const runtime = Number(title.runtime || 0);
  const priority = Number(entry.priority || 0);

  if (rules.safeOnly && status !== 'safe') {
    return { eligible: false, score: -1, reasons: [`Safety status is ${status}`] };
  }
  if (rules.excludeUnsafe && status === 'unsafe') {
    return { eligible: false, score: -1, reasons: ['Marked unsafe'] };
  }
  if (rules.maxRuntime && runtime > 0 && runtime > Number(rules.maxRuntime)) {
    return { eligible: false, score: -1, reasons: [`Runtime ${runtime}m exceeds ${rules.maxRuntime}m limit`] };
  }
  if (rules.mediaType && rules.mediaType !== 'all' && title.media_type !== rules.mediaType) {
    return { eligible: false, score: -1, reasons: [`Filtered out ${title.media_type}`] };
  }

  let score = 50;
  const reasons = [];

  if (status === 'safe') {
    score += 30;
    reasons.push('Safety verified');
  } else if (status === 'unvetted') {
    score -= 10;
    reasons.push('Not yet safety-checked');
  } else if (status === 'caution') {
    score -= 20;
    reasons.push('Caution flag active');
  }

  if (priority > 0) {
    score += Math.min(25, priority * 10);
    reasons.push(`Pinned priority (${priority})`);
  }

  if (rules.preferShort && runtime > 0 && runtime <= 95) {
    score += 15;
    reasons.push(`Short runtime (${runtime}m)`);
  }

  if (rules.genre && rules.genre !== 'all') {
    const genres = Array.isArray(title.genres)
      ? title.genres.map((g) => (typeof g === 'string' ? g : g?.name || '').toLowerCase())
      : [];
    if (!genres.includes(rules.genre.toLowerCase())) {
      return { eligible: false, score: -1, reasons: [`Does not match genre ${rules.genre}`] };
    }
    score += 12;
    reasons.push(`Matches ${rules.genre}`);
  }

  return { eligible: true, score, status, reasons };
}

export function rankWatchlist(state, rules = {}) {
  const results = [];
  for (const entry of state.watchlist || []) {
    const evaluation = scoreTitleForCouple(entry, state, rules);
    if (evaluation.eligible) {
      results.push({ entry, ...evaluation });
    }
  }
  return results.sort((a, b) => b.score - a.score);
}

export function deterministicPick(state, rules = {}, seed = 0) {
  const ranked = rankWatchlist(state, rules);
  if (!ranked.length) return null;
  const idx = Math.abs(Number(seed) || 0) % ranked.length;
  return ranked[idx];
}
