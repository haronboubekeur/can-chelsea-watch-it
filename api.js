export const API_ORIGIN = 'https://ccwi.haronboubekeur3.workers.dev';

const K_PREFS = 'ccwi_prefs';
const K_DRAFT = 'ccwi_draft';
const K_SNAPS = 'ccwi_snaps';
const K_EWMA = 'ccwi_ewma';

export const DEFAULT_PREFS = {
  actor: 'Profile A',
  theme: 'day',
  domainOverride: '',
  region: 'DZ',
  wlView: 'grid',
  autoSave: false,
  favorites: {},
  dtddRules: { Animals: 'Block' },
  speciesFilters: { dog: true, cat: true, horse: true, bird: true, reptile: true, insect: true, other: true },
};

export function loadPrefs() {
  try {
    const saved = JSON.parse(localStorage.getItem(K_PREFS) || '{}');
    return {
      ...DEFAULT_PREFS,
      ...saved,
      favorites: { ...DEFAULT_PREFS.favorites, ...(saved.favorites || {}) },
      dtddRules: { ...DEFAULT_PREFS.dtddRules, ...(saved.dtddRules || {}) },
      speciesFilters: { ...DEFAULT_PREFS.speciesFilters, ...(saved.speciesFilters || {}) },
    };
  } catch {
    return { ...DEFAULT_PREFS };
  }
}
export const savePrefs = (p) => localStorage.setItem(K_PREFS, JSON.stringify(p));
export const saveDraft = (draft) => localStorage.setItem(K_DRAFT, JSON.stringify({ at: new Date().toISOString(), draft }));
export function loadDraft() {
  try { return JSON.parse(localStorage.getItem(K_DRAFT) || 'null'); }
  catch { return null; }
}
export const clearDraft = () => localStorage.removeItem(K_DRAFT);
export function getSnapshots() {
  try { return JSON.parse(localStorage.getItem(K_SNAPS) || '[]'); }
  catch { return []; }
}
export function pushSnapshot(data) {
  const list = getSnapshots();
  list.unshift({ at: new Date().toISOString(), data });
  localStorage.setItem(K_SNAPS, JSON.stringify(list.slice(0, 5)));
}
export function recordServerResult(name, ok) {
  const map = getServerReliability();
  const prev = map[name]?.score ?? 0.8;
  const fails = ok ? 0 : (map[name]?.fails ?? 0) + 1;
  map[name] = { score: Number((0.7 * prev + 0.3 * (ok ? 1 : 0)).toFixed(3)), fails };
  localStorage.setItem(K_EWMA, JSON.stringify(map));
  return map[name];
}
export function getServerReliability() {
  try { return JSON.parse(localStorage.getItem(K_EWMA) || '{}'); }
  catch { return {}; }
}

function fullUrl(path, params) {
  const base = API_ORIGIN.replace(/\/+$/, '');
  const u = new URL(`${base}${path}`, window.location.origin);
  if (params) {
    Object.entries(params).forEach(([k, v]) => {
      if (v !== '' && v !== null && v !== undefined) u.searchParams.set(k, v);
    });
  }
  return u.toString();
}

export async function apiRequest(path, opts = {}) {
  const res = await fetch(fullUrl(path), {
    ...opts,
    headers: { 'Content-Type': 'application/json', 'X-Actor': loadPrefs().actor, ...(opts.headers || {}) },
  });
  if (!res.ok) throw new Error(`API ${res.status}`);
  return res.json();
}

export async function tmdbRequest(path, params) {
  const res = await fetch(fullUrl(`/tmdb${path}`, params));
  if (!res.ok) throw new Error(`TMDB ${res.status}`);
  return res.json();
}

export async function dtddCheck(title, opts = {}) {
  if (!title && !opts.imdb && !opts.tmdb) return { status: 'Unknown', matched: false, triggers: [] };
  try {
    const res = await fetch(fullUrl('/dtdd/check', {
      q: title || '',
      year: opts.year || '',
      imdb: opts.imdb || '',
      tmdb: opts.tmdb || '',
    }));
    return res.ok ? res.json() : { status: 'Unknown', matched: false, triggers: [] };
  } catch {
    return { status: 'Unknown', matched: false, triggers: [] };
  }
}
