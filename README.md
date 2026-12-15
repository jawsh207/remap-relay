# ReMap short-link relay

Google Maps "Share" makes short links such as `https://maps.app.goo.gl/AbC123`. The link is only a
code: the place it points to is known only to Google's servers. ReMap reads every other map link on
the device, but it cannot read these.

This relay turns a short link into the full Google Maps link, which [ReMap](https://github.com/jawsh207/ReMap)
then reads offline. ReMap only uses it when the user turns on **Settings → Privacy → Look up short
links automatically**.

## What it does

`GET /resolve?url=https://maps.app.goo.gl/AbC123` returns `{"url": "https://www.google.com/maps/place/..."}`.

- It makes one request to Google per short link (at most three when an old `goo.gl/maps` link
  goes through `maps.app.goo.gl`). It reads only the redirect address and never loads a page.
- It sends no cookies and no data about the user. Google sees the relay's address, not the user's.
- It accepts only `maps.app.goo.gl` and `goo.gl/maps` links and returns only Google Maps links, so it
  cannot be used to fetch other sites.
- It keeps nothing: no request logs, no stored links. The rate limit holds addresses in memory for
  one minute only.

Errors: `400` not a Google Maps short link, `429` too many requests (30 a minute per address),
`502` Google did not redirect to a map, `504` Google did not answer. The app then shows its
"open in browser" message instead.

`GET /health` returns `{"ok": true}`.

## Option 1: Cloudflare Workers (free, no domain needed)

Cloudflare deploys this repository straight from GitHub, so no code needs copying:

1. Make a free account at https://dash.cloudflare.com/sign-up.
2. Go to **Workers & Pages** → **Create application** → **Import a repository**.
3. Connect GitHub when asked and allow Cloudflare access to this repository.
4. Pick `remap-relay`. Keep the project name `remap-relay` (it must match `name` in
   `wrangler.toml`), leave the build settings as they are, and select **Save and Deploy**.
5. When the deploy finishes, open the address it shows with `/health` on the end, such as
   `https://remap-relay.<your-subdomain>.workers.dev/health`. It should show `{"ok":true}`.
6. In the Worker's **Settings → Observability**, check that **Workers Logs** is off.

Every push to `main` deploys again on its own.

The free plan allows 100,000 requests a day. Before a public release, add a custom domain under
**Settings → Domains & Routes** so the address can move later without an app update.

## Option 2: a VPS (Oracle Cloud Always Free or any other)

Android only talks to the relay over HTTPS, so the server needs a certificate. Point a domain or a
free subdomain (DuckDNS, deSEC) at the server, then:

```sh
docker build -t remap-relay .
docker run -d --restart unless-stopped --name remap-relay -p 127.0.0.1:8080:8080 \
  -e TRUST_PROXY=1 remap-relay
```

and run Caddy with `Caddyfile.example` (your domain filled in) for HTTPS. Open ports 80 and 443 in
the server's firewall and, on Oracle, in the subnet's security list.

Without Docker: Node 20 or newer, `TRUST_PROXY=1 node src/server.js`.

## Point the app at it

In the ReMap repository, put the address in `android/app/src/main/res/values/donottranslate.xml`,
string `short_link_relay_url`, for example `https://remap-relay.example.workers.dev`. Users can also set
their own relay under **Settings → Privacy → Short-link relay address**.

## Tests

`npm test` (Node 20+). The tests stand in for Google, so they need no network.

## License

Apache License 2.0, like ReMap. See [LICENSE](LICENSE).
