"""Mock Hermes gateway for fast, deterministic UI tests (tier 1 of the test harness).

Serves the built app at /m/ and fakes just the parts of the gateway Hermes Mobile uses:
  REST  POST /api/webapp/socket-ticket, GET /api/sessions, GET /api/sessions/search, POST /api/audio/speak
  WS    /api/audio/speak-stream (text in, start/PCM/end out; ticket as subprotocol)
  WS    /api/ws (hermes-gateway-v1): client.capabilities, session.resume/create/detach/mutate/
        interrupt/active_list, prompt.submit (streams a scripted reply), config.get/set,
        model.options, profiles.list; anything else -> -32601 like the real gateway.
Test control (loopback only, never shipped):
  POST /__mock/reset     {sessions:[{id,title,pinned?,unread?,last_active?,messages?}], live:{id:status}}
  POST /__mock/live      {id, status}      working | waiting | starting | idle
  POST /__mock/unread    {id, unread}
  POST /__mock/emit      {type, session_id?, payload}   broadcast an event to every socket
  POST /__mock/ask       {session_id, method}           send a clarify/approval server request
  POST /__mock/reply     {delay_ms?, text?, hold?, pre?}  how the next prompt.submit turn behaves
                                  (pre = text streamed before the hold, so a session.steer lands mid-reply)
  POST /__mock/speak     {mode}   read aloud: stream (PCM over /api/audio/speak-stream) | fallback
  POST /__mock/usage     {mode}   model.options usage: normal | limited (Codex pool cooldown: no windows + row.limit)
                                  (stream answers type=fallback, app must POST /api/audio/speak) | slow
                                  (stream keeps sending PCM until the client stops)
  GET  /__mock/calls     every RPC the client made, in order  (for asserting mutate payloads etc.)
  POST /__mock/csp       {policy}  send this Content-Security-Policy with the app shell (reset clears it)
No real Hermes, no models, no credentials, no copied chat history.

Run with any Python 3 that has aiohttp (the Hermes Agent venv does):  python3 dev/mockgw.py --port 9300
"""
from __future__ import annotations

import argparse
import asyncio
import itertools
import json
import pathlib
import time

from aiohttp import WSMsgType, web

DIST = pathlib.Path(__file__).resolve().parent.parent / 'dist'
PROTO = 'hermes-gateway-v1'


class State:
    def __init__(self):
        self.reset({})

    def reset(self, body: dict):
        now = time.time()
        self.images = {}
        self.sessions: dict[str, dict] = {}
        for i, s in enumerate(body.get('sessions', [])):
            self.sessions[s['id']] = {
                'id': s['id'], 'title': s.get('title', s['id']), 'pinned': bool(s.get('pinned')),
                'unread': bool(s.get('unread')), 'source': s.get('source', 'gui'),
                'last_active': s.get('last_active', now - i * 60), 'message_count': 2,
                'messages': s.get('messages') or [
                    {'role': 'user', 'text': f'Hello from {s["id"]}', 'row_id': 1},
                    {'role': 'assistant', 'text': f'Reply in {s["id"]}', 'row_id': 2}],
                'revision': 1, 'generation': 1, 'running': False}
        self.live: dict[str, str] = dict(body.get('live', {}))
        self.calls: list[dict] = []
        self.reply = {'delay_ms': 150, 'text': None, 'hold': False}
        self.open: dict[str, dict] = {}  # request id -> {session_id, method, params} (clarify/approval)
        self.answers: list[dict] = []  # response frames the client sent back
        self.seq = itertools.count(1)
        self.speak_mode = 'stream'
        self.usage_mode = 'normal'
        self.csp: str | None = None  # Content-Security-Policy for the app shell (tests/csp.spec.ts)


def make_app(dist: pathlib.Path) -> web.Application:
    st = State()
    sockets: set[web.WebSocketResponse] = set()
    app = web.Application()

    async def broadcast(obj: dict):
        data = json.dumps(obj)
        for ws in list(sockets):
            if not ws.closed:
                await ws.send_str(data)

    async def event(etype: str, session_id: str | None, payload: dict):
        await broadcast({'jsonrpc': '2.0', 'method': 'event',
                         'params': {'type': etype, 'session_id': session_id, 'payload': payload}})

    def row(s: dict) -> dict:
        return {k: s[k] for k in ('id', 'title', 'pinned', 'unread', 'source', 'last_active', 'message_count')}

    def snapshot(s: dict, sub: str) -> dict:
        info = {'running': s['running'], 'revision': s['revision'], 'execution_generation': s['generation'],
                'approval_mode': 'smart', 'model': s.get('model','mock-model'), 'provider': s.get('provider','mock'),
                'reasoning_effort': s.get('reasoning') or '', 'usage': {}}
        return {'session_id': s['id'], 'subscription_id': sub, 'revision': s['revision'],
                'execution_generation': s['generation'], 'running': s['running'],
                'display_messages': s['messages'], 'inflight': None, 'info': info, 'prompts': s.get('prompts', []), 'pending_connection': None,
                'open_requests': [{'id': rid, 'method': o['method'], 'params': o['params']}
                                  for rid, o in st.open.items() if o['session_id'] == s['id']]}

    # ---- REST ---------------------------------------------------------------------------------
    async def ticket(request):
        st.calls.append({'ticket': request.query.get('socket', '')})
        return web.json_response({'ticket': f't{next(st.seq)}'})

    def silent_wav(seconds: float = 0.3) -> bytes:
        import struct
        n = int(8000 * seconds)
        return (b'RIFF' + struct.pack('<I', 36 + n) + b'WAVEfmt ' + struct.pack('<IHHIIHH', 16, 1, 1, 8000, 8000, 1, 8)
                + b'data' + struct.pack('<I', n) + bytes([128]) * n)

    async def speak_post(request):
        import base64
        body = await request.json()
        st.calls.append({'speak_post': body.get('text'), 'profile': request.query.get('profile')})
        url = 'data:audio/wav;base64,' + base64.b64encode(silent_wav()).decode()
        return web.json_response({'ok': True, 'data_url': url, 'mime_type': 'audio/wav', 'provider': 'mock'})

    async def speak_stream(request):
        offered = [x.strip() for x in request.headers.get('Sec-WebSocket-Protocol', '').split(',')]
        rec = {'speak_stream': None, 'url': str(request.rel_url), 'ticket_proto': any(
            x.startswith('hermes-gateway-ticket.') for x in offered), 'stopped': False}
        st.calls.append(rec)
        ws = web.WebSocketResponse(protocols=[PROTO], heartbeat=None)
        await ws.prepare(request)
        pcm = b'\x00\x00' * 2400  # 0.1 s of silence at 24 kHz
        try:
            msg = await ws.receive()
            frame = json.loads(msg.data) if msg.type == WSMsgType.TEXT else {}
            rec['speak_stream'] = frame.get('text')
            if st.speak_mode == 'fallback':
                await ws.send_str(json.dumps({'type': 'fallback'}))
                return ws
            await ws.send_str(json.dumps({'type': 'start', 'sample_rate': 24000, 'channels': 1}))
            chunks = 10_000 if st.speak_mode == 'slow' else 3
            reader = asyncio.ensure_future(ws.receive())
            for _ in range(chunks):
                if reader.done():
                    rec['stopped'] = True
                    return ws
                await ws.send_bytes(pcm)
                await asyncio.sleep(0.1)
            reader.cancel()
            await ws.send_str(json.dumps({'type': 'end'}))
        except (ConnectionResetError, RuntimeError):
            rec['stopped'] = True
        finally:
            await ws.close()
        return ws

    async def list_sessions(_):
        rows = sorted(st.sessions.values(), key=lambda s: -s['last_active'])
        return web.json_response({'sessions': [row(s) for s in rows]})

    async def search(request):
        q = request.query.get('q', '').lower()
        hits = [{**row(s), 'session_id': s['id'], 'snippet': s['title']} for s in st.sessions.values() if q in s['title'].lower()]
        return web.json_response({'results': hits})

    # ---- turns --------------------------------------------------------------------------------
    async def run_turn(s: dict, text: str):
        sid, r = s['id'], dict(st.reply)
        s['running'] = True
        st.live[sid] = 'working'
        s['messages'].append({'role': 'user', 'text': text, 'row_id': next(st.seq)})
        s['steers'] = []
        await event('message.start', sid, {})
        pre = r.get('pre') or ''
        if pre:  # streamed before the hold, so a steer can land mid-reply
            await event('message.delta', sid, {'text': pre, 'offset': 0})
        await asyncio.sleep(r['delay_ms'] / 1000)
        while st.reply.get('hold'):  # test keeps the turn running until it releases it
            await asyncio.sleep(0.05)
        reply = r['text'] or f'mock reply: {text}'
        if s['steers']:
            reply = f"{reply} (steered: {' | '.join(s['steers'])})"
        # Like the real gateway, offsets keep counting across the whole turn.
        await event('message.delta', sid, {'text': reply, 'offset': len(pre)})
        reply = pre + reply
        s['messages'].append({'role': 'assistant', 'text': reply, 'row_id': next(st.seq)})
        s['running'], s['last_active'], s['unread'] = False, time.time(), True
        s['revision'] += 1
        st.live.pop(sid, None)
        await event('message.complete', sid, {'text': reply})
        await event('session.info', sid, {'running': False, 'revision': s['revision'], 'execution_generation': s['generation']})
        await event('sessions.changed', None, {})
        if s.get('queue'):  # drain a prompt queued mid-turn (prompt.submit queued:true)
            st.reply['hold'] = False
            await run_turn(s, s['queue'].pop(0))

    # ---- RPC ----------------------------------------------------------------------------------
    async def rpc(method: str, p: dict):
        if method == 'client.capabilities':
            return {'canonical_clarify_batch': True}
        if method in ('clarify.respond', 'approval.respond'):
            s = st.sessions[p['session_id']]
            s['prompts'] = [q for q in s.get('prompts', []) if q['prompt_id'] != p['prompt_id']]
            await event(method.split('.')[0] + '.settled', s['id'], {'prompt_id': p['prompt_id']})
            return {'status': 'resolved', 'prompt_id': p['prompt_id']}
        if method == 'session.active_list':
            return {'sessions': [{'id': i, 'session_key': i, 'status': v} for i, v in st.live.items()]}
        if method == 'session.resume':
            s = st.sessions.get(str(p.get('session_id', '')))
            if not s:
                raise KeyError('not_found')
            return snapshot(s, f'sub{next(st.seq)}')
        if method in ('projects.tree', 'projects.project_sessions'):
            chats = [row(s) for s in st.sessions.values() if s['id'].startswith('desk') or s.get('project_id') == 'lab']
            node = {'id': 'lab', 'label': 'Lab workspace', 'path': '/work/lab', 'isAuto': False,
                    'isNoProject': False, 'sessionCount': len(chats), 'nextCursor': None,
                    'repos': [{'groups': [{'sessions': chats}]}]}
            if method == 'projects.tree':
                preview = dict(node, repos=[], previewSessions=chats[:25], nextCursor='older' if len(chats)>25 else None)
                return {'projects': [preview, dict(preview, id='auto', label='Implicit repo', isAuto=True)] if chats else []}
            offset = 25 if p.get('cursor') == 'older' else 0
            node['repos'][0]['groups'][0]['sessions'] = chats[offset:offset+25]
            node['nextCursor'] = 'older' if not offset and len(chats)>25 else None
            return {'project': node if chats else None}
        if method == 'session.create':
            sid = f'new{next(st.seq)}'
            st.sessions[sid] = {'id': sid, 'title': 'New chat', 'pinned': False, 'unread': False, 'source': 'gui',
                                'last_active': time.time(), 'message_count': 0, 'messages': [],
                                'revision': 1, 'generation': 1, 'running': False}
            st.sessions[sid].update({k:p[k] for k in ('model','provider','reasoning','project_id') if k in p})
            return snapshot(st.sessions[sid], f'sub{next(st.seq)}')
        if method == 'session.detach':
            return {}
        if method == 'session.mutate':
            s = st.sessions.get(str(p.get('session_id', '')))
            if not s:
                raise KeyError('not_found')
            op, pay = p.get('operation'), p.get('payload') or {}
            if op == 'sidebar':
                for k in ('pinned', 'unread'):
                    if k in pay:
                        s[k] = bool(pay[k])
            elif op == 'reasoning':
                s['reasoning'] = pay['effort']
            elif op == 'model':
                s.update({k:pay[k] for k in ('model','provider','reasoning') if k in pay})
                s['generation'] += 1
                s['revision'] += 1
                return {'status':'committed', **snapshot(s, '')['info']}
            elif op == 'rename':
                s['title'] = pay.get('title', s['title'])
            elif op == 'delete':
                st.sessions.pop(s['id'], None)
            s['revision'] += 1
            return {'status': 'committed', 'revision': s['revision']}
        if method == 'prompt.submit':
            s = st.sessions.get(str(p.get('session_id', '')))
            if not s:
                raise KeyError('not_found')
            if s['title'] == 'New chat':
                s['title'] = (p.get('text') or 'Chat')[:40]
            if s['running']:  # busy: queued:true (or anything mid-turn here) waits for the next turn
                s.setdefault('queue', []).append(p.get('text', ''))
                return {'status': 'queued'}
            text = p.get('text', '')
            for attachment in p.get('attachments', []):
                text += '\n@image:' + attachment['path']
            asyncio.get_running_loop().create_task(run_turn(s, text))
            return {'status': 'streaming'}
        if method == 'session.steer':
            s = st.sessions.get(str(p.get('session_id', '')))
            if not s:
                raise KeyError('not_found')
            if not s['running']:  # real gateway: an idle agent answers rejected, client sends normally
                return {'status': 'rejected', 'text': p.get('text', '')}
            s.setdefault('steers', []).append(p.get('text', ''))
            return {'status': 'queued', 'text': p.get('text', '')}
        if method == 'image.attach_bytes':
            path = f"/mock/cache/images/{p.get('filename', 'img')}"
            st.images[path] = 'data:image/png;base64,' + p['content_base64']
            return {'path': path, 'mime': 'image/png'}
        if method == 'file.attach':
            return {'ref_text': f"@file:/tmp/mock/{p.get('name', 'file')}"}
        if method == 'session.interrupt':
            st.reply['hold'] = False
            return {}
        if method == 'config.get':
            return {'config': {'compression': {'threshold': 0.5}}} if p.get('key') == 'full' else {'value': 'smart'}
        if method == 'config.set':
            return {'ok': True}
        if method == 'model.options':
            def window(label, used, seconds):
                from datetime import datetime, timezone, timedelta
                return {'label': label, 'used_percent': used,
                        'resets_at': (datetime.now(timezone.utc) + timedelta(seconds=seconds)).isoformat()}
            return {'model': 'mock-model', 'provider': 'mock', 'providers': [
                # one ring per tone: 15% left = red, 97% = green, 40% = orange, 55% = green
                # (+40 s so floored countdowns stay stable while a spec runs)
                # limited = real shape while the Codex pool is cooling down after a 429
                # (hermes_cli/inventory.py::_apply_limits): usage fetch refused, row carries limit.
                {'slug': 'openai-codex', 'usage': {'windows': []}, 'limit': {'scope': 'account', 'resets_at': window('x', 0, 2440)['resets_at']}}
                if st.usage_mode == 'limited' else
                {'slug': 'openai-codex', 'capabilities': {'gpt-6.3-astra': {'reasoning': True, 'reasoning_efforts': ['low','medium','high','xhigh']}}, 'usage': {'windows': [window('Session', 85, 11440), window('Weekly', 3, 192040)]}},
                {'slug': 'anthropic', 'capabilities': {'claude-opus-5-5': {'reasoning': True, 'reasoning_efforts': ['low','medium','high','max']}}, 'usage': {'windows': [window('Current session', 60, 2740), window('Current week', 45, 280040)]}},
            ]}
        if method == 'profiles.list':
            return {'profiles': [{'name': 'default', 'is_default': True}]}
        raise NotImplementedError(method)

    async def ws_handler(request):
        offered = [x.strip() for x in request.headers.get('Sec-WebSocket-Protocol', '').split(',')]
        if PROTO not in offered or not any(x.startswith('hermes-gateway-ticket.') for x in offered):
            return web.Response(status=400, text='missing protocol/ticket')
        ws = web.WebSocketResponse(protocols=[PROTO], heartbeat=None)
        await ws.prepare(request)
        sockets.add(ws)
        await ws.send_str(json.dumps({'jsonrpc': '2.0', 'method': 'event', 'params': {'type': 'gateway.ready', 'payload': {}}}))
        try:
            async for msg in ws:
                if msg.type != WSMsgType.TEXT:
                    continue
                m = json.loads(msg.data)
                if m.get('method') is None:  # a response frame to one of our server requests
                    frame = {'reply_to': m.get('id'), 'result': m.get('result'), 'error': m.get('error')}
                    st.calls.append(frame)
                    req = st.open.pop(str(m.get('id')), None)
                    if req is not None:  # like the gateway: settle, withdraw from every viewer, resume the turn
                        st.answers.append({**frame, 'session_id': req['session_id']})
                        if st.live.get(req['session_id']) == 'waiting':
                            st.live[req['session_id']] = 'working'
                        await event('request.cancel', req['session_id'], {'id': m.get('id'), 'reason': 'resolved'})
                    continue
                st.calls.append({'method': m['method'], 'params': m.get('params') or {}})
                try:
                    res = await rpc(m['method'], m.get('params') or {})
                    out = {'jsonrpc': '2.0', 'id': m['id'], 'result': res}
                except NotImplementedError:
                    out = {'jsonrpc': '2.0', 'id': m['id'], 'error': {'code': -32601, 'message': 'Method not found'}}
                except KeyError as e:
                    out = {'jsonrpc': '2.0', 'id': m['id'], 'error': {'code': 4004, 'message': str(e)}}
                await ws.send_str(json.dumps(out))
        finally:
            sockets.discard(ws)
        return ws

    # ---- test control -------------------------------------------------------------------------
    async def ctl(request):
        what = request.match_info['what']
        body = await request.json() if request.can_read_body else {}
        if what == 'reset':
            st.reset(body)
        elif what == 'live':
            if body.get('status', 'idle') == 'idle':
                st.live.pop(body['id'], None)
            else:
                st.live[body['id']] = body['status']
        elif what == 'unread':
            st.sessions[body['id']]['unread'] = bool(body['unread'])
            await event('sessions.changed', None, {})
        elif what == 'emit':
            if body['type'] in ('approval.request', 'clarify.request'):
                st.sessions[body['session_id']].setdefault('prompts', []).append(body['payload'])
            await event(body['type'], body.get('session_id'), body.get('payload') or {})
        elif what == 'ask':
            # Real wire shapes (tui_gateway/contracts/server_requests.py): ids are `srq-…` strings.
            rid, method, sid = f'srq-{next(st.seq)}', body.get('method', 'clarify'), body['session_id']
            if method == 'clarify':
                params = {'session_id': sid, 'questions': body.get('questions') or [
                    {'qid': 'q0', 'question': 'Red or blue?', 'choices': ['Red (Recommended)', 'Blue']}]}
            else:
                params = {'session_id': sid, 'request_id': rid, 'command': 'rm -rf /tmp/x', 'description': 'delete files'}
            st.open[rid] = {'session_id': sid, 'method': method, 'params': params}
            st.live[sid] = 'waiting'
            await broadcast({'jsonrpc': '2.0', 'id': rid, 'method': method, 'params': params})
            return web.json_response({'ok': True, 'id': rid})
        elif what == 'answers':
            return web.json_response(st.answers)
        elif what == 'messages':
            st.sessions[body['id']]['messages'] = body['messages']
        elif what == 'usage':
            st.usage_mode = body.get('mode', 'normal')
        elif what == 'speak':
            st.speak_mode = body.get('mode', 'stream')
        elif what == 'reply':
            st.reply.update(body)
        elif what == 'calls':
            return web.json_response(st.calls)
        elif what == 'csp':
            st.csp = body.get('policy') or None
        else:
            return web.Response(status=404)
        return web.json_response({'ok': True})

    # ---- static app ---------------------------------------------------------------------------
    async def static(request):
        rel = request.match_info.get('tail', '')
        target = (dist / rel).resolve()
        if not str(target).startswith(str(dist.resolve())) or not target.is_file():
            target = dist / 'index.html'
        headers = {'Cache-Control': 'no-store'}
        if st.csp and target.name == 'index.html':
            headers['Content-Security-Policy'] = st.csp
        return web.FileResponse(target, headers=headers)

    app.router.add_post('/api/webapp/socket-ticket', ticket)
    async def image(request):
        return web.json_response({'dataUrl': st.images[request.query['path']]})

    app.router.add_get('/api/fs/read-data-url', image)
    app.router.add_get('/api/sessions', list_sessions)
    app.router.add_get('/api/sessions/search', search)
    app.router.add_get('/api/ws', ws_handler)
    app.router.add_post('/api/audio/speak', speak_post)
    app.router.add_get('/api/audio/speak-stream', speak_stream)
    app.router.add_route('*', '/__mock/{what}', ctl)
    async def to_app(_):
        raise web.HTTPFound('/m/')

    app.router.add_get('/m', to_app)
    app.router.add_get('/m/{tail:.*}', static)
    return app


if __name__ == '__main__':
    ap = argparse.ArgumentParser()
    ap.add_argument('--port', type=int, default=9300)
    ap.add_argument('--dist', default=str(DIST))
    a = ap.parse_args()
    # Loopback only: the control endpoints must never be reachable from the LAN.
    web.run_app(make_app(pathlib.Path(a.dist)), host='127.0.0.1', port=a.port, print=None)