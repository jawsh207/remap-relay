// ReMap short-link relay: turns a Google Maps short link into the full link.
//
// It makes at most a few requests to Google, reads only the redirect address of each,
// and never loads a page. It accepts only Google Maps short links and returns only
// Google Maps links, so it cannot be used to fetch other sites. It keeps nothing.
//
// Used as is by Cloudflare Workers (the default export at the end) and by the Node server (server.js).

export const MAX_URL_LENGTH = 4096;
// goo.gl/maps/<code> can redirect to maps.app.goo.gl/<code>, then to the full link.
const MAX_HOPS = 3;
const TIMEOUT_MS = 5000;
// Plain and honest: no cookies, no browser disguise.
const USER_AGENT = 'Mozilla/5.0 (compatible; ReMap short-link relay; +https://github.com/jawsh207/remap-relay)';

export class RelayError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function parse(text) {
  try {
    return new URL(text);
  } catch {
    return null;
  }
}

/// maps.app.goo.gl/<code> or goo.gl/maps/<code>, over http or https.
export function isShortLink(url) {
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return false;
  if (url.username || url.password || url.port) return false;
  const host = url.hostname.toLowerCase();
  if (host === 'maps.app.goo.gl') return url.pathname.length > 1;
  return host === 'goo.gl' && url.pathname.startsWith('/maps/');
}

function isGoogleHost(host) {
  // google.com, www.google.de, maps.google.co.uk, ...: "google" is the second-level label,
  // or the third with a two-letter country suffix such as .co.uk or .com.au.
  const labels = host.toLowerCase().split('.');
  const i = labels.lastIndexOf('google');
  if (i < 0) return false;
  const suffix = labels.slice(i + 1);
  if (suffix.length === 1) return /^[a-z]{2,3}$/.test(suffix[0]);
  if (suffix.length === 2) return /^(com|co)$/.test(suffix[0]) && /^[a-z]{2}$/.test(suffix[1]);
  return false;
}

/// A full Google Maps link: the result the app can read offline.
export function isMapsLink(url) {
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return false;
  if (url.username || url.password || url.port) return false;
  const host = url.hostname.toLowerCase();
  if (!isGoogleHost(host)) return false;
  return host.startsWith('maps.') || url.pathname === '/maps' || url.pathname.startsWith('/maps/');
}

/// Visitors from some countries are sent to a consent page that carries the real
/// address in its continue= parameter.
function unwrapConsent(url) {
  if (url.hostname.toLowerCase() !== 'consent.google.com') return url;
  const target = parse(url.searchParams.get('continue') ?? '');
  return target ?? url;
}

/// @param fetchFn the fetch function, so the tests can stand in for Google.
/// @returns the full Google Maps link as a string.
export async function resolveShortLink(input, fetchFn = fetch) {
  if (typeof input !== 'string' || input.length === 0 || input.length > MAX_URL_LENGTH)
    throw new RelayError(400, 'missing or too long url');
  let url = parse(input);
  if (url === null || !isShortLink(url)) throw new RelayError(400, 'not a Google Maps short link');
  url.protocol = 'https:';
  url.hash = '';

  for (let hop = 0; hop < MAX_HOPS; ++hop) {
    let response;
    try {
      response = await fetchFn(url.toString(), {
        method: 'GET',
        redirect: 'manual',
        headers: { 'User-Agent': USER_AGENT, Accept: 'text/html' },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch {
      throw new RelayError(504, 'Google did not answer');
    }
    // Only the redirect address is used; the body is never read.
    try {
      await response.body?.cancel();
    } catch {
      // Nothing to release.
    }

    const location = response.headers.get('location');
    if (response.status < 300 || response.status > 399 || !location)
      throw new RelayError(502, `Google answered ${response.status} without a redirect`);

    let next = parse(new URL(location, url).toString());
    if (next === null || next.toString().length > MAX_URL_LENGTH) throw new RelayError(502, 'bad redirect');
    next = unwrapConsent(next);

    if (isMapsLink(next)) return next.toString();
    if (!isShortLink(next)) throw new RelayError(502, 'redirect does not lead to Google Maps');
    url = next;
    url.protocol = 'https:';
  }
  throw new RelayError(502, 'too many redirects');
}

const JSON_HEADERS = {
  'Content-Type': 'application/json; charset=utf-8',
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
};

function json(status, body) {
  return new Response(JSON.stringify(body), { status, headers: JSON_HEADERS });
}

/// GET /resolve?url=<short link>  ->  200 {"url": "<full link>"} or 4xx/5xx {"error": "..."}
/// GET /health                     ->  200 {"ok": true}
export async function handleRequest(request, fetchFn = fetch) {
  const requestUrl = new URL(request.url);
  if (request.method !== 'GET') return json(405, { error: 'use GET' });
  if (requestUrl.pathname === '/health') return json(200, { ok: true });
  if (requestUrl.pathname !== '/resolve') return json(404, { error: 'not found' });
  try {
    const full = await resolveShortLink(requestUrl.searchParams.get('url') ?? '', fetchFn);
    return json(200, { url: full });
  } catch (e) {
    if (e instanceof RelayError) return json(e.status, { error: e.message });
    return json(500, { error: 'internal error' });
  }
}

/// Fixed-window limit per client address, held in memory. Addresses are kept only for
/// the current window and are never written anywhere.
export class RateLimiter {
  constructor(limit = 30, windowMs = 60_000) {
    this.limit = limit;
    this.windowMs = windowMs;
    this.windowStart = 0;
    this.counts = new Map();
  }

  allow(key, now = Date.now()) {
    if (now - this.windowStart >= this.windowMs) {
      this.windowStart = now;
      this.counts.clear();
    }
    const count = (this.counts.get(key) ?? 0) + 1;
    this.counts.set(key, count);
    return count <= this.limit;
  }
}

export function tooManyRequests() {
  return json(429, { error: 'too many requests' });
}

// Cloudflare Worker entry point, so this one file can be pasted into the Cloudflare dashboard.
// The limit is per isolate, so it is best effort. Nothing here is logged or stored.
const workerLimiter = new RateLimiter(30, 60_000);

export default {
  async fetch(request) {
    const ip = request.headers.get('CF-Connecting-IP') ?? '';
    if (!workerLimiter.allow(ip)) return tooManyRequests();
    return handleRequest(request);
  },
};
