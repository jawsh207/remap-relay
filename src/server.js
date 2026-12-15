// Node server entry point, for a VPS or any container host. See README.md.
// Put it behind a reverse proxy that adds HTTPS, such as Caddy.
import { createServer } from 'node:http';
import { handleRequest, RateLimiter, tooManyRequests } from './resolve.js';

const port = Number(process.env.PORT ?? 8080);
const host = process.env.HOST ?? '0.0.0.0';
// Set TRUST_PROXY=1 when a reverse proxy on the same machine sets X-Forwarded-For.
const trustProxy = process.env.TRUST_PROXY === '1';
const limiter = new RateLimiter(Number(process.env.RATE_LIMIT ?? 30), 60_000);

function clientAddress(req) {
  if (trustProxy) {
    const forwarded = req.headers['x-forwarded-for'];
    if (typeof forwarded === 'string' && forwarded.length > 0) return forwarded.split(',')[0].trim();
  }
  return req.socket.remoteAddress ?? '';
}

const server = createServer(async (req, res) => {
  let response;
  if (!limiter.allow(clientAddress(req))) {
    response = tooManyRequests();
  } else {
    const request = new Request(new URL(req.url ?? '/', 'http://relay.local'), { method: req.method });
    response = await handleRequest(request);
  }
  res.writeHead(response.status, Object.fromEntries(response.headers));
  res.end(await response.text());
});

// No request logging, on purpose.
server.listen(port, host, () => console.log(`ReMap short-link relay listening on ${host}:${port}`));
