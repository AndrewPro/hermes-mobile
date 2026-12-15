# Hermes Mobile

An unofficial phone web client for [Hermes Agent](https://github.com/NousResearch/hermes-agent). It talks to your own Hermes gateway and gives you your chats on a phone in a layout built for one hand: a session drawer, a streaming chat and a composer. There's also an optional Android launcher (a Trusted Web Activity).

Hermes Mobile is an independent project. It is not affiliated with or endorsed by Nous Research.

> **Beta.** This is a personal project I've been building for myself and it's still in beta. It's provided as is, with no warranty and no liability from my end whatsoever. Use it at your own risk. It's a cool project though, and I'm sharing it as a foundation you can build on top of for your own setup.

> **Made with AI.** The code in this project was generated with Claude Opus 5.5 (Anthropic), with me directing the design, testing it and running it day to day.

## Screenshots

Running against the mock gateway in `dev/` with demo chats.

<p>
<img src="docs/screenshots/chats.png" width="200" alt="Chat drawer with status dots">
<img src="docs/screenshots/chat.png" width="200" alt="Chat with a Markdown reply">
<img src="docs/screenshots/models.png" width="200" alt="Per-chat model picker">
<img src="docs/screenshots/question.png" width="200" alt="Answering the agent's question">
</p>

## Features

- Session list with search, pinned chats, project folders and status dots (running, waiting for you, unread reply).
- Streaming replies with Markdown and code highlighting, tool activity, steering a running turn and stopping it.
- Photo and file attachments, dictation through the gateway's speech-to-text, and read aloud through its text-to-speech.
- Answers to the agent's questions (clarify) and approvals for commands, from the phone.
- Long-press a chat to rename, pin or delete it.
- Per-chat model picker with thinking effort, from a list you configure.
- Profile switcher, context meter and subscription usage rings (Claude and Codex 5-hour and weekly windows, when the gateway reports them).
- Dark and light themes that follow the system, safe-area and gesture-navigation aware.
- Optional Android app with its own update feed.

## Requirements

- A running Hermes Agent gateway with its web app and API enabled (the same server that serves the official Hermes Webapp).
- Dashboard sign-in configured on that gateway. Hermes Mobile has no sign-in of its own; it uses the gateway's session cookie.
- A reverse proxy in front of the gateway, so the app can be served at `/m/` on the gateway's own hostname.
- To build: Node.js 22 or newer and npm (or pnpm).
- To run the tests: Python 3 with `aiohttp`, and Google Chrome (or Playwright's Chromium, see [Tests](#tests)).

## How it works

```
phone ──https──> reverse proxy (one hostname)
                   ├── /m/*            -> nginx container: the static app (this repo's dist/)
                   └── everything else -> Hermes gateway: sign-in, /api/..., /api/ws
```

- The app is plain static files. It holds no secrets and no data.
- Everything else comes from the gateway on the same origin: REST under `/api/...` and a WebSocket at `/api/ws` (subprotocol `hermes-gateway-v1`).
- Each socket dial first gets a single-use ticket from `POST /api/webapp/socket-ticket`, so the socket is tied to the signed-in browser session.
- Because it's same-origin, the gateway's sign-in cookie covers the app. When the session ends, the app sends you to the gateway's `/login`.

## Quick start

```bash
npm install            # or pnpm install, which uses the committed lockfile
npm run build          # type check + production build into dist/
```

There is no standalone dev server, because the app needs a gateway on the same origin. For local work, rebuild on change and serve `dist/` with the mock gateway:

```bash
npm run dev                          # vite build --watch
python3 dev/mockgw.py --port 9300    # in another terminal, then open http://127.0.0.1:9300/m/
```

The mock fakes the calls the app makes, with canned data (see `dev/README.md`).

## Configuration

Build-time settings go in `.env.local` (gitignored):

| Variable | Purpose |
| --- | --- |
| `VITE_LOGOUT_URL` | Where "Sign out" goes after ending the Hermes session, normally your identity provider's end-session URL. Without it, the app reloads and the gateway's sign-in takes over. |
| `HERMES_AGENT_DIR` | Optional path to a Hermes Agent checkout (default `~/.hermes/hermes-agent`). When present, the build checks the gateway contract against it, regenerates the session-source filter from it and uses its read-aloud text sanitizer. Without one, the build uses the copies committed here. |

Model picker: copy `models.example.json` to `public/models.json` (gitignored) and list the models you want offered. Each entry needs `label`, `model` and `provider` as the gateway's `model.options` reports them, and can have `desc` and `id`. The file is served as `/m/models.json`. Without it, the app shows a small built-in example list.

## Deploying

The app must be served from the gateway's hostname at `/m/`. `deploy/` has an nginx container and a Traefik setup.

1. Copy `deploy/deploy.env.example` to `deploy/deploy.env` and fill it in: the SSH destination and directory on your Docker host, the public hostname and your Traefik entrypoint, certificate resolver and network.
2. Run `bash deploy/deploy.sh`. It runs the tests, copies `dist/`, `nginx.conf` and `docker-compose.yml` to the host, writes the Compose variables to `hermes-mobile.env` there, and starts or reloads the container.

The Compose file adds a Traefik router for `Host(<your host>) && PathPrefix(/m)`. Traefik prefers the longer rule, so it wins over the router that sends the rest of the hostname to the gateway. A minimal gateway router for comparison (file provider):

```yaml
http:
  routers:
    hermes:
      rule: Host(`hermes.example.com`)
      entryPoints: [https]
      service: hermes
      tls: { certResolver: letsencrypt }
  services:
    hermes:
      loadBalancer:
        servers:
          - url: http://10.0.0.10:9120   # the gateway's web app address
```

Don't put forward-auth in front of `/m/`. The static files have nothing to protect and the gateway already checks every API call, so forward-auth only adds a second sign-in and can break the update check.

The nginx config sets a strict Content-Security-Policy. `connect-src 'self'` also covers the same-origin `wss://` socket, so no hostname is needed in it (the tests check this). Any other reverse proxy works if it does the same routing.

## Sign-in

Sign-in is the gateway's own dashboard sign-in. With OpenID Connect, the flow is: the app gets a 401, opens `/login`, the gateway sends you to your identity provider, and the provider returns to `https://<host>/auth/callback`. See the Hermes Agent documentation for the gateway settings.

Example with Authentik:

1. Create an OAuth2/OpenID provider and an application for Hermes.
   - Redirect URI: `https://<host>/auth/callback`.
   - Scopes: `openid`, `profile`, `email` and `offline_access`. With `offline_access` the gateway gets a refresh token, so the phone stays signed in after the access token expires. Ask for the same scopes in the gateway's OIDC settings.
   - Invalidation flow: one that also logs you out of Authentik, meaning it contains a User Logout stage (the stock `default-invalidation-flow` does). Otherwise "Sign out" signs you straight back in.
2. Restrict the application to the users who should have access. Policy bindings on the Authentik application decide who can sign in.
3. Configure the gateway with the provider's issuer, client ID and secret.
4. Set `VITE_LOGOUT_URL=https://<authentik host>/application/o/<application slug>/end-session/` in `.env.local` and rebuild.

## Android app

`android/` is a small Trusted Web Activity launcher. It opens `https://<host>/m/` in Chrome without a URL bar. It has no WebView and no local copy of the app. Updates come from a feed next to the web app (`/m/android/latest.json`), and the web client offers new builds to the installed app. See `android/README.md` for the build and release steps.

## Tests

```bash
npm run check    # build, then the Playwright UI tests against the mock gateway (about a minute and a half)
npm test         # tests only, against the current dist/
```

The tests run a phone-sized Chrome against `dev/mockgw.py`, a mock gateway with control endpoints, so they need no real gateway, models or credentials. Playwright starts the mock on a free port and stops it afterwards.

- The mock is started with the Hermes Agent venv's Python when it exists, otherwise `python3`. Set `HERMES_PY` to choose another interpreter. It needs `aiohttp`.
- Tests use the installed Google Chrome. Set `PW_CHANNEL=chromium` to use Playwright's Chromium instead (`npx playwright install chromium`).

`dev/real_smoke.py` compares the mock with a real gateway; see `dev/README.md`.

## License

MIT, see `LICENSE`. `src/vendor/speech-text.ts` comes from Hermes Agent (MIT, Copyright (c) 2025 Nous Research); see `THIRD_PARTY_NOTICES.md`.
