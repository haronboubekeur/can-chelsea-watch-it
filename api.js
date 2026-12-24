// Can Chelsea Watch It v3 - API client (D1 Worker + TMDB/DTDD proxies)
export const CONFIG = {
  TMDB_PROXY: 'https://ccwi-tmdb-proxy.haronboubekeur3.workers.dev',
  DTDD_PROXY: 'https://dtdd-proxy.haronboubekeur3.workers.dev',
};

export function getSettings() {
  try {
    return JSON.parse(localStorage.getItem('ccwi_v3_settings') || '{}');
  } catch {
    return {};
  }
}

export function saveSettings(next) {
  localStorage.setItem('ccwi_v3_settings', JSON.stringify(next));
}

export async function apiFetch(path, options = {}) {
  const s = getSettings();
  if (!s.apiUrl) throw new Error('API URL not configured in Settings');
  const headers = {
    'Content-Type': 'application/json',
    'X-CCWI-Actor': s.actor || 'Chelsea',
    ...(s.apiToken ? { 'X-CCWI-Token': s.apiToken } : {}),
    ...(options.headers || {}),
  };
  const res = await fetch(`${s.apiUrl.replace(/\/$/, '')}${path}`, { ...options, headers });
  if (!res.ok) throw new Error(`API ${res.status}: ${await res.text()}`);
  return res.json();
}

export async function fetchTmdbSearch(query) {
  const url = `${CONFIG.TMDB_PROXY}/search/multi?query=${encodeURIComponent(query)}`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`TMDB proxy error (${res.status})`);
  return res.json();
}

export async function fetchDtddCheck(query) {
  const url = `${CONFIG.DTDD_PROXY}/?q=${encodeURIComponent(query)}`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`DTDD proxy error (${res.status})`);
  return res.json();
}
