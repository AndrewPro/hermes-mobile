# Testing Hermes Mobile

Two tiers. Use tier 1 for every change, and tier 2 before a release or after a Hermes update.

## Tier 1 · UI tests against a mock gateway (seconds)

```bash
npm run check          # build (contract check, tsc, vite) + Playwright UI tests
npm test               # tests only, against the current dist/
npx playwright test -g "status"     # one test by name
npx playwright show-trace test-results/<test>/trace.zip   # after a failure
```

- `dev/mockgw.py` serves `dist/` at `/m/` and fakes the gateway calls the app makes. It needs no
  real Hermes, no models, no credentials and no chat history. Any Python 3 with `aiohttp` runs it
  (`HERMES_PY` picks the interpreter).
- Tests reach every state directly through the mock's `/__mock/*` control endpoints (see the
  docstring), e.g. *working, then waiting on clarify, then idle + unread*. Nothing waits on an LLM.
- Playwright starts the mock on a free port for each run and kills it afterwards, including on
  failure or Ctrl-C. Several runs can happen at once.
- Phone emulation: Playwright's Pixel 7 touch profile at 390×844, dark, in the installed **Google
  Chrome** (`channel: 'chrome'`). Set `PW_CHANNEL=chromium` to use Playwright's own Chromium.
- Every test sees the same model list (`TEST_MODELS` in `tests/fixtures.ts`), whatever
  `public/models.json` a local build ships.
- Tests live in `tests/`, helpers in `tests/fixtures.ts`. Failure screenshots and traces go to `test-results/`.

## Tier 2 · Wire check against the real gateway (~35 s)

```bash
python3 dev/real_smoke.py      # needs the `hermes` CLI on PATH and Python with aiohttp + PyYAML
```

- Boots a throwaway real gateway on a free port: fresh temp home, empty history, no model, no
  credentials. From your real Hermes config it copies only the config schema version.
- Signs in the way the launch link does and runs the app's exact call sequence.
- Then runs the same sequence on the mock and **fails if any field the app reads is missing on
  either side**. That's what stops the mock drifting from the real protocol.
- Records response key names (never values) in `tests/fixtures/gateway-shapes.json`.
- Cleanup is unconditional: the process group is killed and the temp home deleted, with a hard 180 s
  deadline.
- After a Hermes update: run it, then review `git diff tests/fixtures/gateway-shapes.json`.

## Local scripts

`dev/local/` and `dev/legacy/` are gitignored. Keep machine-specific helpers there (sandboxes that
copy your own data, scripts with your paths), so they never end up in the repository.
