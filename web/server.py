"""hw web: the owner's panel for every machine's bookings. Standard library only; started by `hw web`."""
import concurrent.futures
import http.client
import ipaddress
import json
import mimetypes
import socket
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

STATIC = Path(__file__).resolve().parent / 'static'
PORT = 8470
CACHE_SECS = 2.0
ADDRESS_SECS = 60.0
PEER_TIMEOUT = 1.8
WRITE_TIMEOUT = 10.0
MAX_BODY = 64 << 10
UNDO_KEEP = 20
VERBS = ('create', 'change', 'drop', 'undo')
POOL = concurrent.futures.ThreadPoolExecutor(8)
DIRECT = urllib.request.build_opener(urllib.request.ProxyHandler({}))


def tailnet():
    """This machine's tailnet IPv4 addresses and DNS name, or ([], None)."""
    def run(*cmd):
        try:
            return subprocess.run(cmd, capture_output=True, text=True, timeout=5).stdout
        except (OSError, subprocess.SubprocessError):
            return ''
    ips = run('tailscale', 'ip', '-4').split()
    try:
        name = json.loads(run('tailscale', 'status', '--json') or '{}').get('Self', {}).get('DNSName') or None
    except ValueError:
        name = None
    return ips, name


def host_part(value):
    value = (value or '').strip().lower()
    if value.startswith('['):
        return value[1:value.find(']')] if ']' in value else ''
    return value.rsplit(':', 1)[0] if value.count(':') == 1 else value


class Panel:
    """Everything the handler needs: the hw core, the names this machine answers to, its peers and the undo list."""

    def __init__(self, hw, bind, port, names=(), peers=None):
        self.hw, self.port = hw, port
        self.names = {n.lower().rstrip('.') for n in (hw.HOST, *names, bind) if n}
        try:
            loopback = ipaddress.ip_address(bind).is_loopback
        except ValueError:
            loopback = bind == 'localhost'
        if loopback:
            self.names.add('localhost')
        fleet = list(hw.machines()) if peers is None else list(peers)
        self.fixed_peers = peers
        self.fleet = [hw.HOST] + [n for n in fleet if n != hw.HOST]
        self.addresses, self.addresses_at, self.addresses_lock = {}, None, threading.Lock()
        self.cache, self.cache_lock, self.write_lock, self.undos = {}, threading.Lock(), threading.Lock(), []

    @property
    def peers(self):
        if self.fixed_peers is not None:
            return self.fixed_peers
        with self.addresses_lock:
            if self.addresses_at is None or time.monotonic() - self.addresses_at > ADDRESS_SECS:
                self.addresses, self.addresses_at = self.hw.tailnet_addresses(), time.monotonic()
            addresses = self.addresses
        return {n: self.hw.peer_url(n, addresses, self.port) for n in self.fleet if n != self.hw.HOST}

    def local(self, hours):
        with self.cache_lock:
            hit = self.cache.get(hours)
            if hit and time.time() - hit[0] < CACHE_SECS:
                data = hit[1]
            else:
                data = self.hw.machine_state(hours)
                if len(self.cache) > 16:
                    self.cache.clear()
                self.cache[hours] = (time.time(), data)
        return {**data, 'undo': self.undo_info()}

    def undo_info(self):
        if not self.undos:
            return None
        u = self.undos[-1]
        return {'what': u['what'], 'at': u['at']}

    def fleet_state(self, hours):
        peers = self.peers
        jobs = {n: POOL.submit(self.peer_get, n, f'/api/local?hours={hours:g}', peers) for n in self.fleet if n != self.hw.HOST}
        out = {self.hw.HOST: self.local(hours)}
        done, _ = concurrent.futures.wait(jobs.values(), timeout=PEER_TIMEOUT + 0.2)
        for n, f in jobs.items():
            out[n] = f.result() if f in done else {'error': f'{n} did not answer in time'}
        return {'now': time.time(), 'owner': self.hw.web_owner(), 'local': self.hw.HOST,
                'machines': {n: out[n] for n in self.fleet}}

    def peer_get(self, name, path, peers=None):
        url = (peers or self.peers)[name] + path
        try:
            with DIRECT.open(url, timeout=PEER_TIMEOUT) as r:
                data = json.loads(r.read())
        except (OSError, ValueError) as e:
            return {'error': f'{name} did not answer: {getattr(e, "reason", e)}'}
        except http.client.HTTPException:
            data = None
        ok = isinstance(data, dict) and ('host' in data or 'error' in data)
        return data if ok else {'error': f'{name} gave a broken answer'}

    def history(self, query):
        name = query.get('machine', [self.hw.HOST])[0]
        try:
            start, end = int(query['start'][0]), int(query['end'][0])
        except (KeyError, ValueError):
            raise ValueError('start and end must be whole epoch seconds')
        if not 0 <= start < end <= start + 7 * 86400:
            raise ValueError('choose a history window of up to 7 days')
        if name == self.hw.HOST:
            try:
                return 200, self.hw.usage_history(start, end)
            except OSError:
                return 500, {'error': 'could not read the usage log'}
        if name not in self.peers:
            return 404, {'error': f'no machine named {name!r}'}
        data = self.peer_get(name, f'/api/history?start={start}&end={end}')
        if data.get('host') != name or not all(isinstance(data.get(k), list) for k in ('samples', 'runs')):
            return 502, {'error': f'history unavailable on {name}'}
        return 200, data

    def forward(self, name, verb, body, hours):
        req = urllib.request.Request(f'{self.peers[name]}/api/machines/{urllib.parse.quote(name)}/{verb}?hours={hours:g}',
                                     data=json.dumps(body).encode(), method='POST',
                                     headers={'Content-Type': 'application/json'})
        try:
            with DIRECT.open(req, timeout=WRITE_TIMEOUT) as r:
                code, data = r.status, json.loads(r.read())
        except urllib.error.HTTPError as e:
            with e:
                try:
                    code, data = e.code, json.loads(e.read())
                except (OSError, ValueError, http.client.HTTPException):
                    code, data = e.code, None
        except (OSError, ValueError) as e:
            return 502, {'error': f'{name} did not answer: {getattr(e, "reason", e)}'}
        except http.client.HTTPException:
            return 502, {'error': f'{name} gave a broken answer'}
        if isinstance(data, dict):
            return code, data
        return (code, {'error': f'{name} answered {code}'}) if code >= 400 else (502, {'error': f'{name} gave a broken answer'})

    def write(self, verb, body, hours):
        hw = self.hw
        by = hw.web_owner()
        with self.write_lock:
            if verb == 'undo':
                if not self.undos:
                    raise hw.Refused('nothing to undo', 409)
                u = self.undos[-1]
                if 'at' in body and body['at'] != u['at']:
                    raise hw.Refused('another change came after it here, so it was not undone', 409)
                try:
                    hw.admin_undo(u['before'], u['after'])
                except hw.Refused:
                    self.undos.pop()
                    raise
                self.undos.pop()
                did, pushed = f'undid: {u["what"]}', None
            else:
                cid = body.get('id')
                if verb != 'create' and not isinstance(cid, str):
                    raise hw.Refused('id is missing')
                if verb == 'create':
                    before, after = hw.admin_add(body, by)
                    did = f'added {after["name"]}'
                elif verb == 'change':
                    before, after = hw.admin_change(cid, body, by)
                    did = f'changed {after["name"]}'
                else:
                    before, after = hw.admin_drop(cid)
                    did = f'dropped {before["name"]}'
                pushed = None
                if before != after:
                    self.undos = (self.undos + [{'before': before, 'after': after, 'what': did, 'at': time.time()}])[-UNDO_KEEP:]
                    pushed = self.undo_info()
            with self.cache_lock:
                self.cache.clear()
        try:
            state = self.local(hours)
        except Exception:
            state = None
        return {'ok': True, 'did': did, 'machine': hw.HOST, 'undo': pushed, 'state': state}


class Handler(BaseHTTPRequestHandler):
    server_version = 'hw-web'
    protocol_version = 'HTTP/1.1'
    timeout = 15

    def log_message(self, fmt, *args):
        pass

    @property
    def panel(self):
        return self.server.panel

    def send(self, code, data=None, body=None, ctype='application/json'):
        body = body if body is not None else json.dumps(data).encode()
        self.send_response(code)
        self.send_header('Content-Type', ctype)
        self.send_header('Content-Length', str(len(body)))
        self.send_header('Cache-Control', 'no-store')
        self.send_header('X-Content-Type-Options', 'nosniff')
        self.send_header('Referrer-Policy', 'no-referrer')
        self.end_headers()
        if self.command != 'HEAD':
            self.wfile.write(body)

    def fail(self, code, text):
        self.close_connection = True
        self.send(code, {'error': text})

    def trusted_host(self):
        if host_part(self.headers.get('Host')) in self.panel.names:
            return True
        self.fail(421, 'this server answers only to its own machine names')
        return False

    def hours(self, query):
        try:
            value = float(query.get('hours', ['72'])[0])
        except ValueError:
            value = float('nan')
        if not 1 <= value <= 336:
            raise ValueError('hours must be a number from 1 to 336')
        return value

    def do_HEAD(self):
        self.do_GET()

    def do_GET(self):
        if not self.trusted_host():
            return
        url = urllib.parse.urlsplit(self.path)
        query = urllib.parse.parse_qs(url.query)
        try:
            if url.path == '/api/state':
                return self.send(200, self.panel.fleet_state(self.hours(query)))
            if url.path == '/api/local':
                return self.send(200, self.panel.local(self.hours(query)))
            if url.path == '/api/history':
                return self.send(*self.panel.history(query))
        except ValueError as e:
            return self.fail(400, str(e))
        if url.path.startswith('/api/'):
            return self.fail(404, 'no such endpoint')
        self.static(urllib.parse.unquote(url.path))

    def static(self, path):
        root = STATIC.resolve()
        try:
            target = root / path.lstrip('/')
            if target.is_dir():
                target = target / 'index.html'
            target = target.resolve()
            ok = target.is_relative_to(root) and target.is_file()
        except (OSError, ValueError):
            ok = False
        if not ok:
            return self.fail(404, 'not found')
        ctype = mimetypes.guess_type(target.name)[0] or 'application/octet-stream'
        if ctype.startswith('text/') or ctype in ('application/javascript', 'application/json'):
            ctype += '; charset=utf-8'
        self.send(200, body=target.read_bytes(), ctype=ctype)

    def do_POST(self):
        if not self.trusted_host():
            return
        origin = self.headers.get('Origin')
        if origin is not None:
            o = urllib.parse.urlsplit(origin)
            if o.scheme not in ('http', 'https') or o.netloc.lower() != (self.headers.get('Host') or '').lower():
                return self.fail(403, 'writes from another site are refused')
        if (self.headers.get('Content-Type') or '').split(';')[0].strip().lower() != 'application/json':
            return self.fail(415, 'writes need Content-Type: application/json')
        try:
            size = int(self.headers.get('Content-Length', ''))
        except ValueError:
            return self.fail(411, 'Content-Length is missing')
        if not 0 <= size <= MAX_BODY:
            return self.fail(413, f'the body is over {MAX_BODY} bytes')
        try:
            body = json.loads(self.rfile.read(size) or b'{}')
        except ValueError:
            return self.fail(400, 'the body is not JSON')
        if not isinstance(body, dict):
            return self.fail(400, 'the body must be a JSON object')
        url = urllib.parse.urlsplit(self.path)
        parts = url.path.strip('/').split('/')
        if len(parts) != 4 or parts[:2] != ['api', 'machines'] or parts[3] not in VERBS:
            return self.fail(404, 'no such endpoint')
        name, verb = urllib.parse.unquote(parts[2]), parts[3]
        try:
            hours = self.hours(urllib.parse.parse_qs(url.query))
        except ValueError as e:
            return self.fail(400, str(e))
        panel = self.panel
        if name != panel.hw.HOST:
            if name not in panel.peers:
                return self.fail(404, f'no machine named {name!r}')
            code, data = panel.forward(name, verb, body, hours)
            return self.send(code, data)
        try:
            return self.send(200, panel.write(verb, body, hours))
        except panel.hw.Refused as e:
            return self.fail(e.code, str(e))
        except Exception as e:
            return self.fail(500, f'the {verb} failed: {e}')


def serve(hw, bind, port=PORT, names=(), peers=None):
    """A started server, not yet serving. Call serve_forever() on it."""
    httpd = ThreadingHTTPServer((bind, port), Handler)
    httpd.daemon_threads = True
    httpd.panel = Panel(hw, bind, httpd.server_address[1], names, peers)
    return httpd


def main(hw, bind=None, port=PORT):
    ips, dns = tailnet()
    if not bind:
        if not ips:
            sys.exit('hw web: no tailnet address found (is tailscale up?). Pass --bind ADDR to choose one.')
        bind = ips[0]
    names = [socket.gethostname(), *ips, dns, dns.split('.')[0] if dns else None]
    try:
        httpd = serve(hw, bind, port, names)
    except OSError as e:
        sys.exit(f'hw web: cannot listen on {bind}:{port}: {e.strerror or e}')
    shown = dns.rstrip('.') if dns and bind in ips else bind
    print(f'hw web: serving http://{shown}:{httpd.server_address[1]}/', flush=True)
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        pass
    return 0
