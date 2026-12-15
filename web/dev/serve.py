#!/usr/bin/env python3
"""Stand-in for `hw web` while working on the pages: serves ../static and the same API from canned scenarios held in
memory, so edits and undo work. Open /dev/<scenario> to switch, /dev/down to make the API stop answering and again
to bring it back. Development only: binds to 127.0.0.1."""
import argparse
import copy
import json
import math
import mimetypes
import re
import time
import uuid
import urllib.parse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

STATIC = Path(__file__).resolve().parent.parent / 'static'
H, Q, AXES, OWNER = 3600, 900, ('cpu', 'ram', 'gpu'), 'sam'
LOCAL = time.localtime().tm_gmtoff
MACHINES = {
    'workstation': {'total': {'cpu': 16, 'ram': 31.2, 'gpu': 16}, 'user': 'sam', 'here': [(18, 23)], 'online': ['mon-fri 18-23', 'sat-sun 10-23'],
                    'reserve': {True: {'cpu': 2, 'ram': 6, 'gpu': 3.5}, False: {'cpu': 1, 'ram': 2, 'gpu': 1.5}},
                    'disk': {'free': 126.0, 'total': 915.0, 'keep_free': 40}, 'fits': '16 threads, 31 GB RAM, 16 GB GPU. The only machine for GPU work.'},
    'homeserver': {'total': {'cpu': 12, 'ram': 15.4, 'gpu': 0}, 'reserve': {False: {'cpu': 2, 'ram': 5, 'gpu': 0}},
                   'disk': {'free': 20.4, 'total': 58.0, 'keep_free': 10}, 'fits': '12 threads (slower per thread), 15 GB RAM, no GPU.'},
    'gpu-rig': {'total': {'cpu': 24, 'ram': 62.7, 'gpu': 24}, 'reserve': {False: {'cpu': 2, 'ram': 4, 'gpu': 1}},
                'disk': {'free': 410.0, 'total': 1800.0, 'keep_free': 50}, 'fits': 'Big GPU jobs.'},
    'laptop': {'total': {'cpu': 8, 'ram': 15.4, 'gpu': 6}, 'user': 'sam', 'here': [(9, 18)], 'online': ['mon-fri 9-18'], 'offset': LOCAL + 3 * H,
               'reserve': {True: {'cpu': 3, 'ram': 6, 'gpu': 3}, False: {'cpu': 1, 'ram': 2, 'gpu': 1}},
               'disk': {'free': 58.0, 'total': 230.0, 'keep_free': 30}, 'fits': 'Light work only.'},
    'nas': {'total': {'cpu': 4, 'ram': 7.6, 'gpu': 0}, 'reserve': {False: {'cpu': 1, 'ram': 2, 'gpu': 0}},
            'disk': {'free': 1830.0, 'total': 7400.0, 'keep_free': 200}, 'fits': 'Storage and backups.'},
}


def at(h):
    return round((time.time() + h * H) / Q) * Q


def claim(name, owner, start=None, hours=1.0, daily=None, job=False, use=None, written=0.0, note='', **ask):
    c = {'id': uuid.uuid4().hex[:8], 'name': name, 'owner': owner, 'note': note, 'created': time.time() - H,
         'start': at(start or 0), 'secs': hours * H, **{x: float(ask.get(x, 0)) for x in AXES + ('disk',)}}
    if daily:
        c['daily'] = daily
    if job:
        c.update(job=True, use=use or {}, written=written)
    c['end'] = c['start'] + c['secs']
    return c


def run(name, owner, ago, hours, code=0, **used):
    s = time.time() - ago * H
    return {'name': name, 'owner': owner, 'start': s, 'end': s + hours * H, 'secs': hours * H, 'exit': code,
            'used': {x: used.get(x, 0) for x in AXES + ('disk',)}, 'asked': {x: used.get(x, 0) for x in AXES + ('disk',)}, 'asked_secs': hours * H}


def calm():
    t = 'thread 4f2a91c07be34d1e8a55c0d9e1f2a3b4'
    return {
        'workstation': [claim('llm-bench', t, daily='00:00', hours=12, cpu=8, ram=12, gpu=9, note='nightly sweep of local models'),
                        claim('rust-ci', 'thread 61f3aa02c9d84e1b', 1, .75, cpu=6, ram=6, disk=3, note='cross builds for linux and windows'),
                        claim('chess-ladder', 'thread 7c1e5b3e', -2, 20, cpu=3, ram=2, gpu=4, disk=2, note='28 h round robin, 12 engines'),
                        claim('chess-ladder', 'thread 7c1e5b3e', -1.9, 19.9, job=True, cpu=3, ram=2, gpu=4, disk=2, use={'cpu': 2.8, 'ram': 1.9, 'gpu': 3.6}, written=.4),
                        claim('photo-export', OWNER, 22, 1.5, cpu=6, ram=4, gpu=2, disk=15, note='darktable export of the trip')],
        'homeserver': [claim('chess-selfplay', 'thread 93b0d1c2e3f4', -3, 8, cpu=8, ram=5, disk=4),
                       claim('chess-selfplay', 'thread 93b0d1c2e3f4', -2.9, 7.9, job=True, cpu=8, ram=5, disk=4, use={'cpu': 7.1, 'ram': 4.2}, written=1.3),
                       claim('dataset-pack', 'thread a40c77e1', 18, 2, cpu=2, ram=3, disk=6, note='dedupe and pack shards')],
    }


def reserve():
    s = calm()
    s['workstation'].append(claim('vm-test', 'thread 88e4b1f0a2c3', 2, 3, cpu=4, ram=8, gpu=6, disk=10, note='win10 VM, software rendering'))
    s['workstation'].append(claim('embed-index', 'thread c2d7e8f9', 3, 2, cpu=6, ram=10, gpu=5, note='CPU embeddings for the docs index'))
    return s


def hardware():
    s = reserve()
    s['workstation'].append(claim('sd-tune', 'thread e71a0b1c', 3.5, 1.5, cpu=4, ram=10, gpu=7, disk=20, note='LoRA on the sketch set'))
    return s


def jobs():
    s = calm()
    a = s['workstation']
    a[3].update(use={'cpu': 3.4, 'ram': 4.6, 'gpu': 6.1})
    a.append(claim('whisper-batch', 'thread 5e19c0ffee11', -3, 2.6, job=True, cpu=4, ram=5, gpu=3, disk=1, use={'cpu': 3.6, 'ram': 5.2, 'gpu': 2.9}, written=.6))
    return s


def failed():
    return calm()


def five():
    s = calm()
    s['gpu-rig'] = [claim('sd-tune', 'thread e71a0b1c', -3, 8, cpu=16, ram=40, gpu=20, disk=30),
                    claim('sd-tune', 'thread e71a0b1c', -3, 8, job=True, cpu=16, ram=40, gpu=20, disk=30, use={'cpu': 14.6, 'ram': 37.2, 'gpu': 19.1}, written=9.5),
                    claim('llm-eval', 'thread 4f2a91c0', 3, 4, cpu=6, ram=12, gpu=3.5)]
    s['laptop'] = [claim('video-render', OWNER, 20, 2, cpu=6, ram=6, gpu=2, disk=12, note='kdenlive render'),
                   claim('ocr-pass', 'thread b3c9', 1, 2, cpu=3, ram=4, gpu=2.5, disk=2)]
    s['nas'] = [claim('backup-verify', 'thread 0d4e', daily='02:00', hours=3, cpu=2, ram=2, disk=5),
                claim('dataset-dedupe', 'thread a40c77e1', 1, 6, cpu=2, ram=3, disk=120)]
    return s


SCENARIOS = {'calm': calm, 'drives': calm, 'reserve': reserve, 'hardware': hardware, 'jobs': jobs, 'failed': failed, 'noanswer': calm, 'five': five}
RUNS = [run('llm-bench', 'thread 4f2a91c0', 14, 11.9, cpu=7.9, ram=15.1, gpu=12.3), run('rust-ci', 'thread 61f3aa02', 5, .5, cpu=5.8, ram=4.4),
        run('whisper-batch', 'thread 5e19c0ff', 8, 1.5, cpu=3.6, ram=5.2, gpu=2.9)]


class Fleet:
    def __init__(self, name):
        self.name, self.down, self.undo = name, False, {}
        self.claims = SCENARIOS[name]()
        if name == 'drives':
            self.claims['workstation'].extend([
                {**claim('archive', OWNER, -1, 3, disk=45), 'disk_target': 'hdd1'},
                {**claim('download', OWNER, -1, 2, disk=20), 'disk_target': 'hdd2'}])
        self.machines = [m for m in MACHINES if m in self.claims]
        self.dead = {'homeserver'} if name == 'noanswer' else set()
        self.runs = {m: list(RUNS) if m == 'workstation' else [] for m in self.machines}
        if name == 'failed':
            self.runs['homeserver'] = [run('kernel-build', 'thread 2d81aa', 6, .4, 2, cpu=7.2, ram=2.9)]
            self.runs['workstation'].append(run('vm-test', 'thread 88e4b1f0', 3, 1.2, 137, cpu=3.8, ram=7.6))

    def windows(self, m, c, lo, hi, now):
        off = MACHINES[m].get('offset', LOCAL)
        if c.get('daily'):
            hh, mm = map(int, c['daily'].split(':'))
            day = math.floor((lo + off) / 86400) * 86400 - off - 86400
            out = []
            while day < hi:
                s = day + hh * H + mm * 60
                if s + c['secs'] > lo and s < hi:
                    out.append([s, s + c['secs']])
                day += 86400
            return out
        end = max(c['end'], now + Q) if c.get('job') else c['end']
        return [[c['start'], end]] if c['start'] < hi and end > lo else []

    def drives(self, m):
        disks = {'disk': {**MACHINES[m]['disk'], 'mount': 'home', 'label': 'Home disk'}}
        if self.name == 'drives' and m == 'workstation':
            disks['disk']['label'] = 'NVMe SSD'
            disks['hdd1'] = dict(mount='/srv/media', label='Media HDD', free=365, total=1800, keep_free=0)
            disks['hdd2'] = dict(mount='/srv/downloads', label='Downloads HDD', free=185, total=900, keep_free=0)
        return disks

    def state(self, m, hours):
        now, conf = time.time(), MACHINES[m]
        hi, off, total = now + hours * H, conf.get('offset', LOCAL), conf['total']
        claims = [c for c in self.claims[m] if c.get('job') or c.get('daily') or c['end'] > now]
        self.claims[m] = claims
        here = lambda t: bool(conf.get('here')) and any(a <= (t + off) % 86400 / H < b for a, b in conf['here'])
        cap = lambda t: {x: max(0.0, total[x] - conf['reserve'][here(t) if conf.get('here') else False][x]) for x in AXES}
        drives = self.drives(m)
        for key, d in drives.items():
            d['promised'] = self.booked([c for c in claims if c.get('disk_target', 'disk') == key], 'disk')
            d['low'] = d['free'] - d['promised'] < d['keep_free']
        spans = [(s, e, c) for c in claims for s, e in self.windows(m, c, now, hi, now)]
        pts = sorted({now, hi} | {t for s, e, _ in spans for t in (s, e) if now < t < hi} | {math.ceil(now / H) * H + i * H for i in range(int(hours)) if math.ceil(now / H) * H + i * H < hi})
        tl = {x: [] for x in (*AXES, *drives)}
        for t0, t1 in zip(pts, pts[1:]):
            held = [c for s, e, c in spans if s <= t0 < e]
            rows = {x: (self.booked(held, x), cap(t0 + 1)[x], total[x]) for x in AXES}
            for key, d in drives.items():
                booked = self.booked([c for c in held if c.get('disk_target', 'disk') == key], 'disk')
                rows[key] = (booked, max(0.0, d['free'] - d['keep_free']), d['free'])
            for x, (b, c, t) in rows.items():
                seg = {'start': t0, 'end': t1, 'booked': round(b, 3), 'ceiling': round(c, 3), 'total': round(t, 3)}
                if tl[x] and all(tl[x][-1][k] == seg[k] for k in ('booked', 'ceiling', 'total')):
                    tl[x][-1]['end'] = t1
                else:
                    tl[x].append(seg)
        jobs = [c for c in claims if c.get('job')]
        use = lambda x: sum(c['use'].get(x, 0) for c in jobs)
        out = []
        for c in claims:
            row = {k: v for k, v in c.items() if k != 'use'}
            row['kind'] = 'job' if c.get('job') else 'daily' if c.get('daily') else 'booking'
            row['windows'] = self.windows(m, c, now, hi, now)
            row['changed_text'] = self.changed_text(c)
            if c.get('job'):
                u = c['use']
                row['use'] = {'cpu': u.get('cpu', 0), 'ram': u.get('ram', 0), 'gpu': u.get('gpu', 0), 'written': c.get('written', 0)}
                row['over_ask'] = u.get('gpu', 0) > c['gpu'] + .5 or u.get('ram', 0) > c['ram'] * 1.2 + 1
                row['overdue'] = c['end'] < now
            out.append(row)
        live = {'load': 0.9 + use('cpu'), 'ram_free': total['ram'] - 4.4 - use('ram'), 'gpu_used': (0.6 + use('gpu')) if total['gpu'] else 0, 'gpu_agents': use('gpu')}
        live.update(self.io(drives, now))
        samples = self.samples(total, live, drives, now - 32 * H, int(now))
        undo = self.undo.get(m)
        return {'host': m, 'now': now, 'utc_offset': off, 'horizon': [now, hi], 'fits': conf['fits'], 'total': total,
                'free': {'cpu': total['cpu'] - live['load'], 'ram': live['ram_free'], 'gpu': total['gpu'] - live['gpu_used']}, 'live': live,
                'disk': drives['disk'], 'drives': drives,
                'presence': {'user': conf.get('user'), 'here': here(now) if conf.get('user') else None, 'usual_online': conf.get('online', []), 'away_today': '',
                             'bookable_away': cap(0) if not conf.get('here') else {x: total[x] - conf['reserve'][False][x] for x in AXES}},
                'timeline': tl, 'claims': out, 'unbooked': [], 'runs': self.runs[m], 'samples': samples,
                'undo': {'what': undo[-1]['what'], 'at': undo[-1]['at']} if undo else None}

    @staticmethod
    def io(drives, t):
        readings = {}
        for i, d in enumerate(drives.values()):
            busy = round(50 + 48 * math.sin(t / 600 + i * 2), 1)
            readings[d['mount']] = {'busy_pct': busy, 'read_mib_s': round(busy * .8, 1), 'write_mib_s': round(busy * .3, 1)}
        return {'drive_io': readings, 'io_pressure': {'some': round(4 + 4 * math.sin(t / 600), 1), 'full': 0.3, 'high': False}}

    @staticmethod
    def samples(total, live, drives, start, end):
        samples = []
        for t in range(math.ceil(start / 600) * 600, end, 600):
            w = 1 + .5 * math.sin(t / 5400) + .3 * math.sin(t / 1300)
            samples.append({'t': t, **Fleet.io(drives, t), 'load': round(min(total['cpu'], live['load'] * w * .8), 2), 'ram_free': round(max(0, total['ram'] - (total['ram'] - live['ram_free']) * w * .85), 2),
                            'gpu_used': round(min(total['gpu'], live['gpu_used'] * w * .8), 2), 'gpu_agents': round(live['gpu_agents'] * w * .8, 2), 'disk_free': round(drives['disk']['free'] + 4 * math.sin(t / 18000), 1),
                            'drive_free': {d['mount']: round(d['free'] + 28 * math.sin(t / (26000 * i)), 1)
                                           for i, d in enumerate(drives.values()) if i}})
        return samples

    def history(self, m, start, end):
        state = self.state(m, 1)
        oldest = int(time.time()) - 14 * 86400
        samples = self.samples(state['total'], state['live'], state['drives'], max(oldest, start), min(int(time.time()), end))
        runs = [r for r in self.runs[m] if r['start'] < end and r['end'] > start]
        return {'host': m, 'oldest': oldest, 'samples': samples, 'runs': runs}

    @staticmethod
    def booked(held, x):
        groups = {}
        for c in held:
            v = max(0.0, c.get('disk', 0) - c.get('written', 0)) if x == 'disk' else c.get(x, 0)
            groups.setdefault((c['name'], c['owner']), [0.0, 0.0])[0 if c.get('job') else 1] += v
        return sum(map(max, groups.values()))

    @staticmethod
    def changed_text(c):
        ch = c.get('changed')
        if not ch:
            return ''
        was = ch['was']
        parts = [f'{was[x]:g} {x if x != "disk" else "GB disk"}' for x in AXES + ('disk',) if was.get(x) != c.get(x)]
        if (was.get('start'), was.get('secs'), was.get('daily')) != (c.get('start'), c.get('secs'), c.get('daily')):
            t = was.get('daily') or time.strftime('%H:%M', time.localtime(was['start']))
            if bool(was.get('daily')) != bool(c.get('daily')):
                t = ('daily ' if was.get('daily') else 'once ') + t
            parts.insert(0, f'{t} for {was["secs"] / H:g}h')
        return f'changed by {ch["by"]} {time.strftime("%b %d %H:%M", time.localtime(ch["at"]))}' + (', was ' + ', '.join(parts) if parts else '')

    def write(self, m, verb, body):
        if m in self.dead:
            return 502, {'error': f'{m} did not answer: timed out'}
        if m not in self.claims:
            return 404, {'error': f'no machine named {m!r}'}
        now, claims, undo = time.time(), self.claims[m], self.undo.setdefault(m, [])
        if verb == 'undo':
            if not undo:
                return 409, {'error': 'nothing to undo'}
            if 'at' in body and body['at'] != undo[-1]['at']:
                return 409, {'error': 'another change came after it here, so it was not undone'}
            u = undo.pop()
            cid = (u['before'] or u['after'])['id']
            cur = next((c for c in claims if c['id'] == cid), None)
            if (cur is None) != (u['after'] is None) or (cur and cur != u['after']):
                return 409, {'error': f'{(u["before"] or u["after"])["name"]} changed again since, so the last change was not undone'}
            self.claims[m] = [c for c in claims if c['id'] != cid] + ([u['before']] if u['before'] else [])
            return 200, {'ok': True, 'did': 'undid: ' + u['what'], 'machine': m, 'undo': None}
        try:
            before, after, did = self.edit(m, verb, body, now)
        except ValueError as e:
            return (409 if 'already' in str(e) else 404 if 'no booking' in str(e) else 400), {'error': str(e)}
        if before == after:
            return 200, {'ok': True, 'did': did, 'machine': m, 'undo': None}
        undo.append({'before': before, 'after': after, 'what': did, 'at': now})
        return 200, {'ok': True, 'did': did, 'machine': m, 'undo': {'what': did, 'at': now}}

    def edit(self, m, verb, body, now):
        claims = self.claims[m]
        if verb == 'drop':
            c = next((c for c in claims if c['id'] == body.get('id')), None)
            if not c:
                raise ValueError(f'no booking with id {body.get("id")!r} on {m}')
            self.claims[m] = [x for x in claims if x is not c]
            return c, None, f'dropped {c["name"]}'
        if verb == 'create':
            name = body.get('name') or next(f'{OWNER}-{n}' for n in range(1, 999) if not any(c['name'] == f'{OWNER}-{n}' for c in claims))
            c = {'id': uuid.uuid4().hex[:8], 'name': name, 'owner': OWNER, 'note': body.get('note', ''), 'created': now, 'start': body.get('start', now),
                 'secs': 0.0, **{x: 0.0 for x in AXES + ('disk',)}}
            if 'daily' in body:
                c['daily'] = body['daily']
            self.names(c, body, claims)
            self.shape(m, c, body, now)
            claims.append(c)
            return None, c, f'added {name}'
        before = next((c for c in claims if c['id'] == body.get('id')), None)
        if not before:
            raise ValueError(f'no booking with id {body.get("id")!r} on {m}')
        c = copy.deepcopy(before)
        if 'daily' in body:
            if c.get('job'):
                raise ValueError('a running job has no daily time')
            if body['daily'] is None:
                if c.get('daily') and 'start' not in body:
                    raise ValueError('give start to make a daily booking one-off')
                c.pop('daily', None)
            elif 'start' in body:
                raise ValueError('give start or daily, not both')
            else:
                c['daily'] = body['daily']
        if 'start' in body:
            if c.get('job') and abs(body['start'] - c['start']) > 1:
                raise ValueError("a running job's start is a fact and cannot move")
            if c.get('daily'):
                raise ValueError('a daily booking moves by its daily time (HH:MM), not by start')
            c['start'] = body['start']
        if 'name' in body or 'note' in body:
            if c['owner'] != OWNER or c.get('job'):
                raise ValueError('only your own bookings can be renamed or have their note changed')
            self.names(c, body, claims)
        self.shape(m, c, body, now)
        if c == before:
            return before, before, f'changed {c["name"]}'
        if c['owner'] != OWNER:
            keys = ('start', 'secs', 'daily', 'cpu', 'ram', 'gpu', 'disk')
            c['changed'] = {'by': OWNER, 'at': now, 'was': (before.get('changed') or {}).get('was') or {k: before.get(k) for k in keys}}
        claims[claims.index(before)] = c
        return before, c, f'changed {c["name"]}'

    @staticmethod
    def names(c, body, claims):
        if 'name' in body:
            if not isinstance(body['name'], str) or not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9_.-]{0,63}', body['name']):
                raise ValueError('name must be 1 to 64 letters, digits, dots, dashes or underscores')
            if any(x['name'] == body['name'] and x['owner'] == OWNER and not x.get('job') and x['id'] != c['id'] for x in claims):
                raise ValueError(f'{OWNER} already has a booking named {body["name"]}: change that one or pick another name')
            c['name'] = body['name']
        if 'note' in body:
            c['note'] = str(body['note'])[:300]

    def shape(self, m, c, body, now):
        if 'disk_target' in body:
            if c.get('job') or body['disk_target'] not in self.drives(m):
                raise ValueError('unknown or unavailable drive')
            c['disk_target'] = body['disk_target']
        secs = c['secs']
        for k in body:
            if k not in ('id', 'name', 'note', 'start', 'daily', 'secs', 'disk_target') + AXES + ('disk',):
                raise ValueError(f'unknown field {k!r}')
        for k in ('secs',) + AXES + ('disk',):
            if k in body:
                if not isinstance(body[k], (int, float)) or body[k] < 0:
                    raise ValueError(f'{k} must be a number, zero or more')
                c[k] = float(body[k])
        if c['secs'] < 60:
            raise ValueError('a booking lasts one minute at least')
        if not any(c.get(x) for x in AXES + ('disk',)):
            raise ValueError('all amounts are zero: book at least one of cpu, ram, gpu, disk')
        if c.get('daily') and c['secs'] > 86400:
            raise ValueError('a daily booking lasts 24h at most')
        c['end'] = c['start'] + c['secs']
        if c.get('job') and c['secs'] != secs and c['end'] < now:
            raise ValueError("a running job's end cannot be set before now")
        if not c.get('job') and not c.get('daily') and c['end'] <= now:
            raise ValueError('the booking would end before now; drop it instead')


class Handler(BaseHTTPRequestHandler):
    protocol_version = 'HTTP/1.1'

    def log_message(self, *a):
        pass

    def send(self, code, data=None, body=None, ctype='application/json', extra=()):
        body = body if body is not None else json.dumps(data).encode()
        self.send_response(code)
        for k, v in (('Content-Type', ctype), ('Content-Length', str(len(body))), ('Cache-Control', 'no-store'), *extra):
            self.send_header(k, v)
        self.end_headers()
        self.wfile.write(body)

    def hours(self):
        return float(urllib.parse.parse_qs(urllib.parse.urlsplit(self.path).query).get('hours', ['72'])[0])

    def do_GET(self):
        fleet, path = self.server.fleet, urllib.parse.urlsplit(self.path).path
        if path.startswith('/dev/'):
            name = path[5:]
            if name == 'down':
                fleet.down = not fleet.down
            elif name in SCENARIOS:
                self.server.fleet = Fleet(name)
            return self.send(303, body=b'', extra=(('Location', '/'),))
        if path == '/api/history':
            q = urllib.parse.parse_qs(urllib.parse.urlsplit(self.path).query)
            m = q.get('machine', [fleet.machines[0]])[0]
            if fleet.down or m in fleet.dead or m not in fleet.machines:
                return self.send(503, {'error': 'history unavailable'})
            try:
                start, end = int(q['start'][0]), int(q['end'][0])
                if not 0 <= start < end <= start + 7 * 86400:
                    raise ValueError
            except (ValueError, KeyError):
                return self.send(400, {'error': 'invalid window'})
            return self.send(200, fleet.history(m, start, end))
        if path == '/api/state':
            if fleet.down:
                return self.send(503, {'error': 'down'})
            ms = {m: {'error': f'{m} did not answer in time'} if m in fleet.dead else fleet.state(m, self.hours()) for m in fleet.machines}
            return self.send(200, {'now': time.time(), 'owner': OWNER, 'local': fleet.machines[0], 'machines': ms})
        target = (STATIC / (path.lstrip('/') or 'index.html')).resolve()
        if not target.is_relative_to(STATIC) or not target.is_file():
            return self.send(404, {'error': 'not found'})
        self.send(200, body=target.read_bytes(), ctype=(mimetypes.guess_type(target.name)[0] or 'application/octet-stream') + '; charset=utf-8')

    def do_POST(self):
        fleet = self.server.fleet
        body = json.loads(self.rfile.read(int(self.headers.get('Content-Length') or 0)) or b'{}')
        parts = urllib.parse.urlsplit(self.path).path.strip('/').split('/')
        if fleet.down:
            return self.send(503, {'error': 'down'})
        if len(parts) != 4 or parts[:2] != ['api', 'machines']:
            return self.send(404, {'error': 'no such endpoint'})
        m = urllib.parse.unquote(parts[2])
        code, out = fleet.write(m, parts[3], body)
        if code == 200:
            out['state'] = fleet.state(m, self.hours())
        self.send(code, out)


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('--port', type=int, default=8471)
    p.add_argument('--scenario', choices=SCENARIOS, default='calm')
    a = p.parse_args()
    httpd = ThreadingHTTPServer(('127.0.0.1', a.port), Handler)
    httpd.daemon_threads = True
    httpd.fleet = Fleet(a.scenario)
    print(f'http://127.0.0.1:{a.port}/  scenarios: ' + ' '.join(f'/dev/{s}' for s in SCENARIOS) + '  /dev/down', flush=True)
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == '__main__':
    main()
