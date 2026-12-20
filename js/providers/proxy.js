// Calls the BinScan backend proxy (server/), which holds the API key, caches and rate-limits.
import { RateLimitError, AuthError, NetworkError, safeFetch } from './common.js';
export const id = 'proxy';

export async function lookup(code, { baseUrl, token = '', fetch: f = globalThis.fetch.bind(globalThis) } = {}) {
  // Empty URL = the server that serves this page (when the whole app is deployed on Railway).
  if (!baseUrl && typeof location !== 'undefined') baseUrl = location.origin;
  if (!baseUrl) throw new AuthError('Falta la URL del servidor');
  const url = `${baseUrl.replace(/\/+$/, '')}/api/lookup?code=${encodeURIComponent(code)}`;
  const res = await safeFetch(f, url, { headers: token ? { 'X-App-Token': token } : {} });
  let data = null;
  try { data = await res.json(); } catch { /* ignore */ }
  if (res.status === 404 || res.status === 405) throw new AuthError('No hay un servidor BinScan en esa URL');
  if (res.status === 429) throw new RateLimitError('Servidor: límite de consultas', (data && data.retryAfterMs) || 30000);
  if (res.status === 401 || res.status === 403 || res.status === 503) throw new AuthError((data && data.error) || 'Servidor: token inválido');
  if (!res.ok || !data) throw new NetworkError((data && data.error) || `Servidor HTTP ${res.status}`);
  return data;
}
