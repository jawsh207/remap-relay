import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handleRequest, isMapsLink, isShortLink, RateLimiter, resolveShortLink } from '../src/resolve.js';

const FULL = 'https://www.google.com/maps/place/Eiffel+Tower/@48.8583701,2.2944813,17z/data=!3m1!4b1!4m6!3m5!1s0x0:0x0!8m2!3d48.8583701!4d2.2944813';

/// A stand-in for Google: maps each requested URL to a [status, location] pair.
function fakeGoogle(routes, seen = []) {
  return async (url, init) => {
    seen.push({ url, init });
    const route = routes[url];
    if (route === undefined) throw new Error(`unexpected request to ${url}`);
    if (route === 'timeout') throw new DOMException('timed out', 'TimeoutError');
    const [status, location] = route;
    const headers = new Headers();
    if (location) headers.set('location', location);
    return new Response('<html>page body that must not be read</html>', { status, headers });
  };
}

test('resolves a maps.app.goo.gl link with one request and no cookies', async () => {
  const seen = [];
  const fetchFn = fakeGoogle({ 'https://maps.app.goo.gl/abc123': [302, FULL] }, seen);
  assert.equal(await resolveShortLink('https://maps.app.goo.gl/abc123', fetchFn), FULL);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].init.redirect, 'manual');
  assert.equal(seen[0].init.headers.Cookie, undefined);
});

test('upgrades http and drops the fragment', async () => {
  const fetchFn = fakeGoogle({ 'https://maps.app.goo.gl/abc123': [301, FULL] });
  assert.equal(await resolveShortLink('http://maps.app.goo.gl/abc123#x', fetchFn), FULL);
});

test('follows goo.gl/maps through maps.app.goo.gl', async () => {
  const fetchFn = fakeGoogle({
    'https://goo.gl/maps/old1': [302, 'https://maps.app.goo.gl/new1'],
    'https://maps.app.goo.gl/new1': [302, FULL],
  });
  assert.equal(await resolveShortLink('https://goo.gl/maps/old1', fetchFn), FULL);
});

test('takes the real address out of a consent page redirect', async () => {
  const consent = 'https://consent.google.com/m?continue=' + encodeURIComponent(FULL) + '&gl=DE';
  const fetchFn = fakeGoogle({ 'https://maps.app.goo.gl/eu': [302, consent] });
  assert.equal(await resolveShortLink('https://maps.app.goo.gl/eu', fetchFn), FULL);
});

test('accepts Google country domains and maps.google hosts', async () => {
  for (const target of [
    'https://www.google.co.uk/maps/place/Big+Ben/',
    'https://www.google.com.au/maps/search/?api=1&query=Opera+House',
    'https://maps.google.de/?q=52.5,13.4',
  ]) {
    const fetchFn = fakeGoogle({ 'https://maps.app.goo.gl/x': [302, target] });
    assert.equal(await resolveShortLink('https://maps.app.goo.gl/x', fetchFn), target);
  }
});

test('refuses anything that is not a Google Maps short link, without a request', async () => {
  const fetchFn = fakeGoogle({});
  for (const input of [
    '',
    'not a url',
    'https://bit.ly/abc',
    'https://goo.gl/abc',
    'https://maps.app.goo.gl/',
    'https://maps.app.goo.gl.evil.com/abc',
    'https://user:pw@maps.app.goo.gl/abc',
    'https://maps.app.goo.gl:8443/abc',
    'ftp://maps.app.goo.gl/abc',
    'https://maps.app.goo.gl/' + 'a'.repeat(5000),
  ]) {
    await assert.rejects(resolveShortLink(input, fetchFn), { status: 400 }, input);
  }
});

test('refuses redirects that leave Google Maps', async () => {
  for (const location of [
    'https://evil.com/maps/place/x',
    'https://google.evil.com/maps/x',
    'https://www.google.com/search?q=x',
    'https://accounts.google.com/ServiceLogin',
    'javascript:alert(1)',
  ]) {
    const fetchFn = fakeGoogle({ 'https://maps.app.goo.gl/x': [302, location] });
    await assert.rejects(resolveShortLink('https://maps.app.goo.gl/x', fetchFn), { status: 502 }, location);
  }
});

test('reports Google pages, timeouts and redirect loops as failures', async () => {
  await assert.rejects(
    resolveShortLink('https://maps.app.goo.gl/x', fakeGoogle({ 'https://maps.app.goo.gl/x': [200, null] })),
    { status: 502 });
  await assert.rejects(
    resolveShortLink('https://maps.app.goo.gl/x', fakeGoogle({ 'https://maps.app.goo.gl/x': 'timeout' })),
    { status: 504 });
  const loop = fakeGoogle({
    'https://maps.app.goo.gl/a': [302, 'https://maps.app.goo.gl/b'],
    'https://maps.app.goo.gl/b': [302, 'https://maps.app.goo.gl/a'],
  });
  await assert.rejects(resolveShortLink('https://maps.app.goo.gl/a', loop), { status: 502 });
});

test('HTTP interface', async () => {
  const fetchFn = fakeGoogle({ 'https://maps.app.goo.gl/abc': [302, FULL] });
  const ok = await handleRequest(new Request('https://relay.example/resolve?url=' + encodeURIComponent('https://maps.app.goo.gl/abc')), fetchFn);
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await ok.json(), { url: FULL });

  const bad = await handleRequest(new Request('https://relay.example/resolve?url=https://bit.ly/x'), fetchFn);
  assert.equal(bad.status, 400);
  assert.equal((await handleRequest(new Request('https://relay.example/'), fetchFn)).status, 404);
  assert.equal((await handleRequest(new Request('https://relay.example/resolve', { method: 'POST' }), fetchFn)).status, 405);
  assert.equal((await handleRequest(new Request('https://relay.example/health'), fetchFn)).status, 200);
});

test('helpers', () => {
  assert.ok(isShortLink(new URL('https://maps.app.goo.gl/AbC')));
  assert.ok(!isShortLink(new URL('https://maps.app.goo.gl')));
  assert.ok(isMapsLink(new URL('https://www.google.com/maps')));
  assert.ok(!isMapsLink(new URL('https://www.google.com/mapsx')));
  assert.ok(!isMapsLink(new URL('https://www.google.evil/maps')));
});

test('rate limiter', () => {
  const limiter = new RateLimiter(2, 1000);
  assert.ok(limiter.allow('a', 0));
  assert.ok(limiter.allow('a', 10));
  assert.ok(!limiter.allow('a', 20));
  assert.ok(limiter.allow('b', 20));
  assert.ok(limiter.allow('a', 1000));
});
