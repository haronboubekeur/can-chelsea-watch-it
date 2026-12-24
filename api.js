/**
 * Can Chelsea Watch It — API, Proxy, and Local Storage Client
 * All localStorage keys strictly use the ccwi4_ namespace.
 */

export const STORAGE_KEYS = {
  settings: 'ccwi4_settings',
  actor: 'ccwi4_actor',
  theme: 'ccwi4_theme',
  species: 'ccwi4_species',
  draft: 'ccwi4_draft_state',
  lastSynced: 'ccwi4_last_synced',
  snapshots: 'ccwi4_snapshots',
  serverEwma: 'ccwi4_server_ewma',
  autoSync: 'ccwi4_auto_sync'
};

export const DEFAULT_ENDPOINTS = {
  apiBase: '',
  apiToken: '',
  tmdbProxy: 'https://ccwi-tmdb-proxy.haronboubekeur3.workers.dev',
  dtddProxy: 'https://dtdd-proxy.haronboubekeur3.workers.dev',
  customPlayerDomain: ''
};

export function loadSettings() {
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.settings);
    return { ...DEFAULT_ENDPOINTS, ...(raw ? JSON.parse(raw) : {}) };
  } catch {
    return { ...DEFAULT_ENDPOINTS };
  }
}

export function saveSettings(next) {
  const merged = { ...loadSettings(), ...next };
  localStorage.setItem(STORAGE_KEYS.settings, JSON.stringify(merged));
  return merged;
}

export function getActor() {
  const val = localStorage.getItem(STORAGE_KEYS.actor);
  return val === 'Haron' ? 'Haron' : 'Chelsea';
}

export function setActor(actor) {
  const clean = actor === 'Haron' ? 'Haron' : 'Chelsea';
  localStorage.setItem(STORAGE_KEYS.actor, clean);
  return clean;
}

export function getTheme() {
  return localStorage.getItem(STORAGE_KEYS.theme) === 'night-pink' ? 'night-pink' : 'light';
}

export function setTheme(theme) {
  const clean = theme === 'night-pink' ? 'night-pink' : 'light';
  localStorage.setItem(STORAGE_KEYS.theme, clean);
  return clean;
}

export function getAutoSync() {
  const val = localStorage.getItem(STORAGE_KEYS.autoSync);
  return val === null ? true : val === 'true';
}

export function setAutoSync(enabled) {
  localStorage.setItem(STORAGE_KEYS.autoSync, enabled ? 'true' : 'false');
}

export function getSpeciesPrefs() {
  const defaults = {
    dog: true,
    cat: true,
    horse: true,
    bird: true,
    reptile: true,
    insect: false,
    other: true
  };
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.species);
    return raw ? { ...defaults, ...JSON.parse(raw) } : defaults;
  } catch {
    return defaults;
  }
}

export function saveSpeciesPrefs(prefs) {
  localStorage.setItem(STORAGE_KEYS.species, JSON.stringify(prefs));
}

export function readJsonKey(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

export function writeJsonKey(key, value) {
  localStorage.setItem(key, JSON.stringify(value));
}

export function saveRollingSnapshot(label, state) {
  const list = readJsonKey(STORAGE_KEYS.snapshots, []);
  const next = [
    { id: Date.now(), label, saved_at: new Date().toISOString(), state },
    ...list
  ].slice(0, 5);
  writeJsonKey(STORAGE_KEYS.snapshots, next);
  return next;
}

export function getSnapshots() {
  return readJsonKey(STORAGE_KEYS.snapshots, []);
}

async function apiFetch(path, options = {}) {
  const settings = loadSettings();
  if (!settings.apiBase) {
    throw new Error('Backend API URL is not configured in Settings.');
  }
  const base = settings.apiBase.replace(/\/+$/, '');
  const headers = {
    'Content-Type': 'application/json',
    'X-CCWI-Actor': getActor(),
    ...(options.headers || {})
  };
  if (settings.apiToken) {
    headers['X-CCWI-Token'] = settings.apiToken;
  }
  const res = await fetch(`${base}${path}`, { ...options, headers });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `API request failed (${res.status})`);
  }
  return data;
}

export const api = {
  health: () => apiFetch('/health'),
  sync: () => apiFetch('/api/sync'),
  upsertTitle: (payload) => apiFetch('/api/titles', { method: 'POST', body: JSON.stringify(payload) }),
  addWatchlist: (payload) => apiFetch('/api/watchlist', { method: 'POST', body: JSON.stringify(payload) }),
  removeWatchlist: (titleId) => apiFetch(`/api/watchlist?title_id=${encodeURIComponent(titleId)}`, { method: 'DELETE' }),
  addDiary: (payload) => apiFetch('/api/diary', { method: 'POST', body: JSON.stringify(payload) }),
  updateDiary: (payload) => apiFetch('/api/diary', { method: 'PATCH', body: JSON.stringify(payload) }),
  deleteDiary: (id) => apiFetch(`/api/diary?id=${encodeURIComponent(id)}`, { method: 'DELETE' }),
  createList: (payload) => apiFetch('/api/lists', { method: 'POST', body: JSON.stringify(payload) }),
  updateList: (payload) => apiFetch('/api/lists', { method: 'PUT', body: JSON.stringify(payload) }),
  deleteList: (id) => apiFetch(`/api/lists?id=${encodeURIComponent(id)}`, { method: 'DELETE' }),
  saveSafety: (payload) => apiFetch('/api/safety', { method: 'PUT', body: JSON.stringify(payload) }),
  saveResume: (payload) => apiFetch('/api/resume', { method: 'PUT', body: JSON.stringify(payload) }),
  toggleEpisode: (payload) => apiFetch('/api/episodes', { method: 'POST', body: JSON.stringify(payload) }),
  importLetterboxd: (entries) => apiFetch('/api/import/letterboxd', { method: 'POST', body: JSON.stringify({ entries }) }),
  stats: () => apiFetch('/api/stats')
};

export async function tmdbSearch(query) {
  const { tmdbProxy } = loadSettings();
  const base = tmdbProxy.replace(/\/+$/, '');
  const res = await fetch(`${base}/search?type=multi&query=${encodeURIComponent(query)}`);
  if (!res.ok) throw new Error(`TMDB search failed (${res.status})`);
  return res.json();
}

export async function tmdbDetails(mediaType, id) {
  const { tmdbProxy } = loadSettings();
  const base = tmdbProxy.replace(/\/+$/, '');
  const res = await fetch(`${base}/details?media=${encodeURIComponent(mediaType)}&id=${encodeURIComponent(id)}`);
  if (!res.ok) throw new Error(`TMDB details failed (${res.status})`);
  return res.json();
}

export async function tmdbSeason(tvId, season) {
  const { tmdbProxy } = loadSettings();
  const base = tmdbProxy.replace(/\/+$/, '');
  const res = await fetch(`${base}/season?id=${encodeURIComponent(tvId)}&season=${encodeURIComponent(season)}`);
  if (!res.ok) throw new Error(`TMDB season failed (${res.status})`);
  return res.json();
}

export async function dtddCheck(titleName, year = '') {
  const { dtddProxy } = loadSettings();
  if (!dtddProxy) return null;
  const base = dtddProxy.replace(/\/+$/, '');
  const q = encodeURIComponent(titleName);
  const res = await fetch(`${base}/search?q=${q}${year ? `&year=${encodeURIComponent(year)}` : ''}`);
  if (!res.ok) return null;
  return res.json();
}

export function posterUrl(path, size = 'w342') {
  if (!path) return `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="342" height="513"><rect width="100%" height="100%" fill="#ffe6f0"/><text x="50%" y="50%" dominant-baseline="middle" text-anchor="middle" fill="#be185d" font-family="sans-serif" font-size="22">No Poster</text></svg>')}`;
  return `https://image.tmdb.org/t/p/${size}${path}`;
}
