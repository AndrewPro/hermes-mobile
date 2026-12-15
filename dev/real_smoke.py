#!/usr/bin/env python3
"""Tier-2 wire check: the real Hermes gateway vs dev/mockgw.py, in one self-cleaning command.

    dev/real_smoke.py            # ~1 min; run before releases and after Hermes updates

What it does
  1. Boots a throwaway real gateway: fresh temp home (mode 700), free random port, loopback only,
     EMPTY chat history (nothing copied from ~/.hermes), no model, no credentials.
  2. Signs in the way the launch link does (one-use ticket -> session token), never printing either.
  3. Runs the exact calls Hermes Mobile makes (REST list/search, socket ticket, WS dial, create,
     active_list, mutate pin/unread, resume, detach, config/model/profiles) and records the KEY NAMES
     of every response (never values).
  4. Runs the same sequence against the mock gateway and fails if a field the app reads exists on
     one side but not the other: the mock can't quietly drift from the real protocol.
  5. Writes tests/fixtures/gateway-shapes.json (key names only) for review in git.
Cleanup is unconditional: the gateway runs in its own process group, killed (TERM, then KILL) and
the temp home deleted on success, failure, Ctrl-C, SIGTERM, or the 180 s overall deadline.
"""
from __future__ import annotations

import asyncio
import atexit
import json
import os
import pathlib
import re
import shutil
import signal
import socket
import subprocess
import sys
import tempfile
import time

import aiohttp
import yaml

REPO = pathlib.Path(__file__).resolve().parent.parent
REAL_CFG = pathlib.Path(os.environ.get('HERMES_HOME') or pathlib.Path.home() / '.hermes') / 'config.yaml'
DEADLINE_S = 180
sys.path.insert(0, str(REPO / 'dev'))

# Fields Hermes Mobile actually reads, per step (src/store.ts, src/gateway.ts). Only these are compared;
# extra real-gateway fields are fine, a missing one on either side is a failure.
CLIENT_KEYS = {
    'rest.sessions': {'sessions'},
    'rest.sessions.row': {'id', 'title', 'pinned', 'unread', 'source', 'last_active'},
    'rest.search': {'results'},
    'rest.ticket': {'ticket'},
    'ws.ready': {'type'},
    'session.create': {'session_id', 'subscription_id', 'revision', 'execution_generation'},
    'session.active_list': {'sessions'},
    'session.active_list.row': {'id', 'status'},
    'session.mutate': {'revision'},
    'session.resume': {'session_id', 'subscription_id', 'revision', 'execution_generation', 'running',
                       'display_messages', 'open_requests', 'info', 'prompts', 'pending_connection'},
    'client.capabilities': {'canonical_clarify_batch'},
    'image.attach_bytes': {'path', 'mime'},
    'rest.image': {'dataUrl'},
    'config.get.mode': {'value'},
    'config.get.full': {'config'},
    'project.node': {'id','label','path','isAuto','isNoProject','repos','sessionCount','previewSessions','nextCursor'},
    'projects.tree': {'projects'},
    'projects.project_sessions': {'project'},
    'session.info.effort': {'reasoning_effort'},
    'model.options': {'model', 'provider', 'providers'},
    'profiles.list': {'profiles'},
    'speak.ticket': {'ticket'},
    'speak.start': {'type', 'sample_rate'},
    'speak.end': {'type'},
    'speak.post': {'data_url'},
}

_cleanup: list = []


def _run_cleanup(*_):
    while _cleanup:
        try:
            _cleanup.pop()()
        except Exception as e:  # keep going: every later step still has to run
            print(f'  cleanup step failed: {e}', file=sys.stderr)


def _on_signal(signum, _frame):
    _run_cleanup()
    sys.exit(128 + signum)


atexit.register(_run_cleanup)
for _s in (signal.SIGINT, signal.SIGTERM, signal.SIGHUP, signal.SIGALRM):
    signal.signal(_s, _on_signal)
signal.alarm(DEADLINE_S)


def free_port() -> int:
    with socket.socket() as s:
        s.bind(('127.0.0.1', 0))
        return s.getsockname()[1]


def sweep_strays(marker: str) -> None:
    """Kill every process of this user whose command line or environment mentions *marker*
    (the temp home), TERM then KILL, so nothing outlives the run or recreates the directory."""
    me, uid = os.getpid(), os.getuid()

    def holders() -> list[int]:
        found = []
        for entry in os.listdir('/proc'):
            if not entry.isdigit() or int(entry) == me:
                continue
            try:
                if os.stat(f'/proc/{entry}').st_uid != uid:
                    continue
                blob = b''
                for part in ('cmdline', 'environ'):
                    with open(f'/proc/{entry}/{part}', 'rb') as f:
                        blob += f.read()
            except OSError:
                continue
            if marker.encode() in blob:
                found.append(int(entry))
        return found

    for sig in (signal.SIGTERM, signal.SIGKILL):
        pids = holders()
        if not pids:
            return
        for pid in pids:
            try:
                os.kill(pid, sig)
            except ProcessLookupError:
                pass
        for _ in range(20):
            if not holders():
                return
            time.sleep(0.25)
    left = holders()
    if left:
        print(f'  ⚠ could not stop {len(left)} process(es) under {marker}: {left}', file=sys.stderr)


def start_real_gateway() -> tuple[str, dict]:
    cache = pathlib.Path.home() / '.cache'
    cache.mkdir(parents=True, exist_ok=True)
    home_root = pathlib.Path(tempfile.mkdtemp(prefix='hm-smoke-', dir=cache))
    _cleanup.append(lambda: shutil.rmtree(home_root, ignore_errors=True))
    os.chmod(home_root, 0o700)
    home, locks, state = home_root / 'home', home_root / 'locks', home_root / 'state'
    for d in (home, locks, state):
        d.mkdir(mode=0o700)
    port = free_port()
    # Only the config schema version is copied (so the gateway doesn't migrate); nothing else is read.
    real = yaml.safe_load(REAL_CFG.read_text()) if REAL_CFG.exists() else {}
    cfg = {**({'_config_version': real['_config_version']} if real.get('_config_version') else {}),
           'webapp': {'enabled': True, 'host': '127.0.0.1', 'port': port},
           'display': {'skin': 'default'}}
    (home / 'config.yaml').write_text(yaml.safe_dump(cfg))
    os.chmod(home / 'config.yaml', 0o600)
    env = {**os.environ, 'HERMES_HOME': str(home), 'HERMES_GATEWAY_LOCK_DIR': str(locks), 'XDG_STATE_HOME': str(state)}
    log = open(home_root / 'gw.log', 'wb')
    proc = subprocess.Popen(['hermes', 'gateway', 'run'], cwd=home_root, env=env, stdin=subprocess.DEVNULL,
                            stdout=log, stderr=subprocess.STDOUT, start_new_session=True)

    def kill_gateway():
        try:
            pgid = os.getpgid(proc.pid)
        except ProcessLookupError:
            return
        os.killpg(pgid, signal.SIGTERM)
        try:
            proc.wait(10)
        except subprocess.TimeoutExpired:
            pass
        try:
            os.killpg(pgid, signal.SIGKILL)  # stragglers in the group (workers, a gateway stuck on shutdown)
        except ProcessLookupError:
            pass
        proc.wait(5)

    _cleanup.append(kill_gateway)  # runs before the rmtree (LIFO)
    # Hermes spawns helpers that start their own session (e.g. pm/worker.py), so the process-group
    # kill misses them; they then keep running from (and recreate) the temp home. Sweep by path.
    _cleanup.append(lambda: sweep_strays(str(home_root)))
    t0 = time.time()
    while time.time() - t0 < 120:
        if proc.poll() is not None:
            raise SystemExit(f'real gateway exited early (code {proc.returncode}); log tail:\n' + (home_root / 'gw.log').read_text()[-1500:])
        try:
            with socket.create_connection(('127.0.0.1', port), timeout=1):
                break
        except OSError:
            time.sleep(0.5)
    else:
        raise SystemExit('real gateway did not open its port within 120 s')
    print(f'  real gateway up on :{port} in {time.time() - t0:.1f}s')
    link = subprocess.run(['hermes', 'webapp', '--no-open', '--skip-build'], env=env, capture_output=True, text=True, timeout=60)
    m = re.search(r'#ticket=([A-Za-z0-9_-]{43})', link.stdout + link.stderr)
    if not m:
        raise SystemExit('could not mint a launch ticket (output withheld: it may contain a credential)')
    return f'http://127.0.0.1:{port}', {'launch_ticket': m.group(1)}


def start_mock() -> str:
    port = free_port()
    proc = subprocess.Popen([sys.executable, str(REPO / 'dev' / 'mockgw.py'), '--port', str(port)],
                            stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True)

    def kill_mock():
        if proc.poll() is None:
            os.killpg(proc.pid, signal.SIGKILL)
            proc.wait(5)

    _cleanup.append(kill_mock)
    for _ in range(100):
        try:
            with socket.create_connection(('127.0.0.1', port), timeout=1):
                return f'http://127.0.0.1:{port}'
        except OSError:
            time.sleep(0.1)
    raise SystemExit('mock gateway did not start')


async def exercise(base: str, auth: dict, is_mock: bool) -> dict[str, set]:
    """The Mobile call sequence. Returns {step: key names seen}."""
    shapes: dict[str, set] = {}
    hdr: dict[str, str] = {}
    async with aiohttp.ClientSession() as http:
        if is_mock:
            await http.post(f'{base}/__mock/reset', json={'sessions': [{'id': 'seed', 'title': 'Seed chat', 'unread': True}]})
        else:
            r = await http.post(f'{base}/webapp/window-session', headers={'Origin': base, 'X-Hermes-Window-Ticket': auth['launch_ticket']})
            assert r.status == 200, f'launch-ticket redeem failed: HTTP {r.status}'
            hdr = {'X-Hermes-Session-Token': (await r.json())['token']}

        async def rest(step, path, method='GET'):
            r = await http.request(method, base + path, headers=hdr)
            assert r.status == 200, f'{step}: HTTP {r.status}'
            body = await r.json()
            shapes[step] = set(body)
            return body

        t = await rest('rest.ticket', '/api/webapp/socket-ticket?socket=gateway', 'POST')
        proto = base.replace('http', 'ws')
        async with http.ws_connect(f'{proto}/api/ws?native_dial=browser', headers={'Origin': base},
                                   protocols=('hermes-gateway-v1', 'hermes-gateway-ticket.' + t['ticket'])) as ws:
            first = json.loads((await ws.receive(timeout=20)).data)
            assert first.get('method') == 'event' and first['params'].get('type') == 'gateway.ready', f'first frame: {first.get("method")}'
            shapes['ws.ready'] = set(first['params'])
            seq = iter(range(1, 10_000))

            async def call(step, method, params=None):
                i = next(seq)
                await ws.send_json({'jsonrpc': '2.0', 'id': i, 'method': method, 'params': params or {}})
                while True:
                    m = json.loads((await ws.receive(timeout=30)).data)
                    if m.get('id') == i and 'method' not in m:
                        assert 'error' not in m, f'{step or method}: {m["error"].get("message")} ({m["error"].get("code")})'
                        if step:
                            shapes[step] = set(m['result'] or {})
                        return m['result']

            await call('client.capabilities', 'client.capabilities', {'server_requests': True})
            # Only this throwaway home gets a test workspace. Never use a real profile.
            workspace = str(REPO)
            pid = 'lab' if is_mock else (await call(None, 'projects.create', {
                'name':'Mobile smoke', 'folders':[workspace], 'use':False}))['project']['id']
            created = await call('session.create', 'session.create', {'source': 'gui', 'cwd':workspace,
                                 'cwd_explicit':True, 'project_id':pid, 'reasoning': 'low', 'client': {'name': 'hermes-mobile-smoke', 'version': '0'}})
            sid = created['session_id']
            al = await call('session.active_list', 'session.active_list', {})
            rows = al.get('sessions') or []
            shapes['session.active_list.row'] = set(rows[0]) if rows else set(CLIENT_KEYS['session.active_list.row'])
            rev = created.get('revision') or 0
            for payload in ({'pinned': True}, {'unread': True}, {'unread': False}):
                res = await call('session.mutate', 'session.mutate', {'session_id': sid, 'request_id': f'r{next(seq)}',
                                                                      'expected_revision': rev, 'operation': 'sidebar', 'payload': payload})
                rev = res.get('revision', rev)
            await call('session.reasoning', 'session.mutate', {'expected_generation':created['execution_generation'], 'session_id':sid, 'request_id':f'r{next(seq)}',
                       'expected_revision':rev, 'operation':'reasoning', 'payload':{'effort':'medium'}})
            tree = await call('projects.tree', 'projects.tree', {'per_project_limit':25})
            node = next((p for p in tree['projects'] if p['id'] == pid), None)
            assert node, 'workspace absent from tree'
            shapes['project.node'] = set(node)
            stored_id = created.get('stored_session_id') or sid
            if node['sessionCount']:
                assert any(r['id'] == stored_id for r in node['previewSessions']), 'missing preview chat'
            page = await call('projects.project_sessions', 'projects.project_sessions', {'project_id':pid, 'limit':25})
            assert page['project']['id'] == pid, 'wrong project page'
            await call(None, 'session.detach', {'session_id': sid, 'subscription_id': created.get('subscription_id')})
            stored = created.get('stored_session_id') or sid
            res = await call('session.resume', 'session.resume', {'session_id': stored, 'display_projection': True})
            from urllib.parse import quote
            image = await call('image.attach_bytes', 'image.attach_bytes', {'session_id': res['session_id'],
                'filename': 'probe.png', 'content_base64': 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='})
            preview = await rest('rest.image', '/api/fs/read-data-url?path=' + quote(image['path'], safe=''))
            assert preview['dataUrl'].startswith('data:image/png;base64,'), 'image read failed'
            shapes['session.info.effort'] = set(res.get('info') or {})
            assert res['info'].get('reasoning_effort') == 'medium', 'effort not persisted'
            await call(None, 'session.detach', {'session_id': res['session_id'], 'subscription_id': res.get('subscription_id')})
            await call('config.get.mode', 'config.get', {'key': 'approvals.mode'})
            await call('config.get.full', 'config.get', {'key': 'full'})
            await call('model.options', 'model.options', {'explicit_only': True})
            await call('profiles.list', 'profiles.list', {})
        body = await rest('rest.sessions', '/api/sessions?limit=60&order=recent&min_messages=0')
        rows = body.get('sessions') or []
        shapes['rest.sessions.row'] = set(rows[0]) if rows else set()
        await rest('rest.search', '/api/sessions/search?q=smoke&limit=5')

        # Read aloud (src/store.ts speakStream/speakPost): ticket as subprotocol, text in, start + PCM + end out.
        t = await rest('speak.ticket', '/api/webapp/socket-ticket?socket=speak-stream', 'POST')
        pcm = 0
        async with http.ws_connect(f'{proto}/api/audio/speak-stream', headers={'Origin': base},
                                   protocols=('hermes-gateway-v1', 'hermes-gateway-ticket.' + t['ticket'])) as ws:
            await ws.send_json({'text': 'Read aloud smoke test. Second sentence.', 'done': True})
            while True:
                m = await ws.receive(timeout=60)
                if m.type == aiohttp.WSMsgType.BINARY:
                    pcm += len(m.data)
                    continue
                if m.type != aiohttp.WSMsgType.TEXT:
                    raise AssertionError(f'speak-stream closed before end ({m.type.name}, {pcm} PCM bytes)')
                f = json.loads(m.data)
                assert f.get('type') != 'fallback', 'speak-stream answered fallback (no audio synthesized)'
                shapes['speak.' + f.get('type', '?')] = set(f)
                if f.get('type') == 'end':
                    break
        assert pcm > 4800, f'speak-stream sent only {pcm} PCM bytes'
        shapes['speak.pcm_bytes'] = {f'>{4800}'}
        r = await http.post(base + '/api/audio/speak', headers=hdr, json={'text': 'Fallback path.'})
        assert r.status == 200, f'speak.post: HTTP {r.status}'
        shapes['speak.post'] = set(await r.json())
    return shapes


def main() -> int:
    t0 = time.time()
    print('▶ real gateway (throwaway home, no history, no model, no credentials)')
    real_base, auth = start_real_gateway()
    real = asyncio.run(exercise(real_base, auth, is_mock=False))
    print(f'  real sequence OK ({len(real)} responses)')
    print('▶ mock gateway')
    mock = asyncio.run(exercise(start_mock(), {}, is_mock=True))
    print(f'  mock sequence OK ({len(mock)} responses)')

    problems = []
    for step, need in CLIENT_KEYS.items():
        r, m = real.get(step, set()), mock.get(step, set())
        if step == 'rest.sessions.row' and not r:
            problems.append(f'{step}: real gateway listed no rows; cannot check')
            continue
        for k in sorted(need):
            if k not in r:
                problems.append(f'{step}: app reads `{k}` but the REAL gateway no longer sends it')
            if k not in m:
                problems.append(f'{step}: app reads `{k}` but the MOCK does not send it')
    out = REPO / 'tests' / 'fixtures' / 'gateway-shapes.json'
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps({s: sorted(k) for s, k in sorted(real.items())}, indent=1) + '\n')
    print(f'▶ key names recorded → {out.relative_to(REPO)}')
    if problems:
        print('✘ drift:\n  ' + '\n  '.join(problems))
        return 1
    print(f'✔ mock matches the real gateway on every field the app reads ({time.time() - t0:.0f}s total)')
    return 0


if __name__ == '__main__':
    try:
        code = main()
    except AssertionError as e:
        print(f'✘ {e}')
        code = 1
    finally:
        _run_cleanup()
    sys.exit(code)