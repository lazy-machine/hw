import contextlib
import fcntl
import http.client
import importlib.machinery
import importlib.util
import json
import math
import os
import random
import shutil
import socket
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from pathlib import Path
from unittest.mock import patch

HERE = Path(__file__).resolve().parent
SCRIPT = HERE / 'hw'
os.environ['HW_PEERS'] = ''
os.environ['HW_CONFIG'] = str(HERE / 'machines.example.json')


def load_hw(folder, host):
    with patch.dict(os.environ, {'HW_DIR': str(folder), 'HW_HOST': host}):
        loader = importlib.machinery.SourceFileLoader(f'hw_{host}', str(SCRIPT))
        mod = importlib.util.module_from_spec(importlib.util.spec_from_loader(loader.name, loader))
        loader.exec_module(mod)
    return mod


spec = importlib.util.spec_from_file_location('hw_web', HERE / 'web' / 'server.py')
web = importlib.util.module_from_spec(spec)
spec.loader.exec_module(web)
spec = importlib.util.spec_from_file_location('hw_standin', HERE / 'web' / 'dev' / 'serve.py')
standin = importlib.util.module_from_spec(spec)
spec.loader.exec_module(standin)

OWNER = load_hw(tempfile.gettempdir(), 'x').web_owner()


def booking(hw, name, start, secs, owner='agent', **ask):
    c = {'id': name, 'name': name, 'owner': owner, 'note': '', 'host': hw.HOST, 'created': time.time(), 'start': start,
         'end': start + secs, 'secs': secs, 'cpu': 0.0, 'ram': 0.0, 'gpu': 0.0, 'disk': 0.0, **ask}
    hw.save(c)
    return c


def running(hw, name, start, secs, owner='agent', **ask):
    return booking(hw, name, start, secs, owner, job=True, pid=os.getpid(), pidstart=hw.started(os.getpid()), **ask)


class Case(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.dir = Path(self.temp.name)
        self.hw = load_hw(self.dir, 'testbox')

    def raw(self, cid):
        path = self.dir / 'claims' / f'{cid}.json'
        return json.loads(path.read_text()) if path.exists() else None


class State(Case):
    def test_state_has_claims_flags_runs_and_samples(self):
        hw, now = self.hw, time.time()
        booking(hw, 'later', now + 3600, 7200, cpu=2.0)
        soon = hw.datetime.fromtimestamp(now + 7200).strftime('%H:%M')
        booking(hw, 'nightly', hw.moment(soon), 3600, ram=4.0, daily=soon)
        running(hw, 'late', now - 7200, 3600, ram=1.0)
        (self.dir / 'history.jsonl').write_text(json.dumps(
            {'name': 'old', 'owner': 'agent', 'host': 'testbox', 'start': now - 9000, 'secs': 600, 'exit': 2, 'cpu': 1.5,
             'ram': 0.5, 'gpu': 0, 'disk': 0, 'asked': {'cpu': 2, 'ram': 1, 'gpu': 0, 'disk': 0}, 'asked_secs': 900}) + '\n')
        (self.dir / 'samples.jsonl').write_text(json.dumps({'t': round(now) - 600, 'load': 1.0}) + '\n'
                                                + json.dumps({'t': round(now) - 40 * 3600, 'load': 2.0}) + '\nbroken\n')
        s = hw.machine_state(24)
        json.dumps(s)
        self.assertEqual(s['host'], 'testbox')
        self.assertEqual(s['horizon'][1] - s['horizon'][0], 24 * 3600)
        self.assertEqual(s['utc_offset'], hw.datetime.fromtimestamp(s['now']).astimezone().utcoffset().total_seconds())
        for key in ('total', 'free', 'live', 'disk', 'presence', 'timeline', 'unbooked', 'fits'):
            self.assertIn(key, s)
        self.assertEqual(set(s['timeline']), {'cpu', 'ram', 'gpu', 'disk'})
        claims = {c['name']: c for c in s['claims']}
        self.assertEqual({n: c['kind'] for n, c in claims.items()}, {'later': 'booking', 'nightly': 'daily', 'late': 'job'})
        self.assertEqual(claims['later']['windows'], [[now + 3600, now + 3 * 3600]])
        self.assertEqual(len(claims['nightly']['windows']), 1)
        self.assertTrue(claims['late']['overdue'])
        self.assertEqual(set(claims['late']['use']), {'cpu', 'ram', 'gpu', 'written'})
        self.assertNotIn('use', claims['later'])
        self.assertEqual([(r['name'], r['exit'], r['end'] - r['start'], r['asked']['cpu']) for r in s['runs']], [('old', 2, 600, 2)])
        self.assertEqual([r['load'] for r in s['samples']], [1.0])

    def test_drives_have_separate_totals_and_samples(self):
        hw, now = self.hw, time.time()
        conf = {'label': 'NVMe SSD', 'cold': ['/srv/media/agents', '/srv/downloads/agents']}
        booking(hw, 'media', now - 5, 3600, disk=45, disk_path='/srv/media/agents/test')
        running(hw, 'downloads', now - 5, 3600, disk=20, written=2, disk_path='/srv/downloads/other')
        booking(hw, 'home', now - 5, 3600, disk=10)
        with patch.object(hw, 'profile', return_value={'disk': conf}), patch.object(hw, 'device', side_effect=lambda p=None: Path(p or Path.home()).parent), \
                patch.object(Path, 'is_dir', return_value=True), patch.object(Path, 'is_mount', return_value=True), \
                patch.object(shutil, 'disk_usage', return_value=shutil.disk_usage(self.dir)):
            state = hw.machine_state()
            self.assertEqual([d['label'] for d in state['drives'].values()], ['NVMe SSD', 'Media HDD', 'Downloads HDD'])
            self.assertEqual([d['promised'] for d in state['drives'].values()], [10, 45, 18])
            self.assertEqual([state['timeline'][k][0]['booked'] for k in state['drives']], [10, 45, 18])
            self.assertEqual({c['name']: c['disk_target'] for c in state['claims']},
                             {'media': 'hdd1', 'downloads': 'hdd2', 'home': 'disk'})
            hw.cmd_sample(None)
            samples = hw.usage_history(now - 60, now + 60)['samples']
            self.assertEqual(set(samples[0]['drive_free']), {'/srv/media', '/srv/downloads'})

    def test_io_is_advisory_in_status_and_history(self):
        hw, now = self.hw, time.time()
        io = {'drive_io': {'home': {'read_mib_s': 25, 'write_mib_s': 7.5, 'busy_pct': 99}},
              'io_pressure': {'some': 15, 'full': 12, 'high': True}}
        with patch.object(hw, 'disk_io', return_value=io), patch('builtins.print') as output:
            hw.cmd_status(None)
            self.assertTrue(any('99% busy, 25 MiB/s read, 7.5 MiB/s write' in str(c) for c in output.call_args_list))
            self.assertTrue(any('stagger heavy transfers' in str(c) for c in output.call_args_list))
            hw.cmd_sample(None)
            state = hw.machine_state()
        samples = hw.usage_history(now - 60, now + 60)['samples']
        for key, value in io.items():
            self.assertEqual(state['live'][key], value)
            self.assertEqual(samples[0][key], value)
            self.assertNotIn(key, state['timeline'])
            self.assertNotIn(key, state['total'])
        with self.assertRaisesRegex(hw.Refused, 'unknown field'):
            hw.admin_add({'name': 'io', 'secs': 60, 'cpu': 1, 'drive_io': 10}, OWNER)

    def test_expired_claims_are_dropped_under_the_lock(self):
        hw, held = self.hw, []
        real = hw.load

        def load(now=None):
            with open(self.dir / 'lock', 'a') as f:
                try:
                    fcntl.flock(f, fcntl.LOCK_EX | fcntl.LOCK_NB)
                    held.append(False)
                except BlockingIOError:
                    held.append(True)
            return real(now)

        with patch.object(hw, 'load', load):
            hw.machine_state(6)
        self.assertEqual(held, [True])

    def test_horizon_is_capped_at_14_days(self):
        s = self.hw.machine_state(10000)
        self.assertAlmostEqual(s['horizon'][1] - s['horizon'][0], 14 * 86400, delta=1)

    def test_over_ask_flag(self):
        c = {'gpu': 2.0, 'ram': 4.0, 'end': 0, 'written': 3.0, '_use': {'gpu': 2.6, 'ram': 1.0, 'cpu_secs': 600, 'since': 100}}
        u = self.hw.job_use(c, 1300)
        self.assertTrue(u['over_ask'])
        self.assertAlmostEqual(u['cpu'], 0.5)
        self.assertEqual(u['written'], 3.0)
        self.assertFalse(self.hw.job_use({**c, '_use': {'gpu': 2.4, 'ram': 5.8}}, 1200)['over_ask'])
        self.assertTrue(self.hw.job_use({**c, '_use': {'gpu': 0, 'ram': 5.9}}, 1200)['over_ask'])

    def test_status_json_on_the_command_line(self):
        booking(self.hw, 'later', time.time() + 3600, 7200, cpu=2.0)
        r = subprocess.run([sys.executable, str(SCRIPT), 'status', '--json', '--hours', '5'], capture_output=True, text=True,
                           env={**os.environ, 'HW_DIR': str(self.dir), 'HW_HOST': 'testbox'})
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertEqual([c['name'] for c in json.loads(r.stdout)['claims']], ['later'])


class Timeline(Case):
    def test_matches_conflicts_on_random_claims(self):
        hw, rng, now = self.hw, random.Random(7), 1_800_000_000.0
        total = {'cpu': 16.0, 'ram': 32.0, 'gpu': 16.0}

        def cap(t):
            away = int((t - now) // 3600) % 5 < 2
            return {'cpu': 15.0 if away else 14.0, 'ram': 30.0 if away else 26.0, 'gpu': 14.5 if away else 12.5}

        for _ in range(20):
            claims = []
            for i in range(rng.randint(1, 8)):
                start = now + rng.uniform(-5, 30) * 3600
                c = {'id': str(i), 'name': rng.choice('abc'), 'owner': rng.choice(('x', 'y')), 'start': start,
                     'secs': rng.uniform(0.5, 10) * 3600, **{a: float(rng.choice((0, 1, 2, 4, 6, 9))) for a in total}}
                c['end'] = c['start'] + c['secs']
                if rng.random() < 0.3:
                    c.update(job=True, start=now - 3600)
                elif rng.random() < 0.2:
                    c.update(daily=f'{rng.randrange(24):02d}:{rng.choice((0, 30)):02d}', secs=rng.uniform(1, 8) * 3600)
                claims.append(c)
            line = hw.timeline(claims, cap, total, now, now + 48 * 3600, now)
            for a in total:
                segs = line[a]
                self.assertEqual(segs[0]['start'], now)
                self.assertEqual(segs[-1]['end'], now + 48 * 3600)
                for x, y in zip(segs, segs[1:]):
                    self.assertEqual(x['end'], y['start'])
                for seg in segs:
                    room = seg['ceiling'] - seg['booked']
                    ask = {k: 0.0 for k in total}
                    hit = hw.conflicts({**ask, a: max(0.01, room + 0.1)}, seg['start'], seg['end'], claims, cap, now)
                    self.assertIn(a, hit, (a, seg))
                    if room > 0.15:
                        self.assertNotIn(a, hw.conflicts({**ask, a: room - 0.1}, seg['start'], seg['end'], claims, cap, now))

    def test_job_and_booking_of_one_name_count_once(self):
        now = 1_800_000_000.0
        claims = [{'id': '1', 'name': 'n', 'owner': 'o', 'start': now - 60, 'end': now + 3600, 'secs': 3660, 'cpu': 6.0, 'ram': 0, 'gpu': 0},
                  {'id': '2', 'name': 'n', 'owner': 'o', 'start': now - 60, 'end': now + 7200, 'secs': 7260, 'cpu': 4.0, 'ram': 0, 'gpu': 0, 'job': True},
                  {'id': '3', 'name': 'n', 'owner': 'p', 'start': now, 'end': now + 600, 'secs': 600, 'cpu': 1.0, 'ram': 0, 'gpu': 0}]
        cap = lambda t: {'cpu': 10.0, 'ram': 10.0, 'gpu': 0.0}
        segs = self.hw.timeline(claims, cap, {'cpu': 12.0, 'ram': 12.0, 'gpu': 0.0}, now, now + 3 * 3600, now)['cpu']
        self.assertEqual([(s['booked'], s['end'] - now) for s in segs], [(7.0, 600), (6.0, 3600), (4.0, 7200), (0, 3 * 3600)])
        self.assertEqual((segs[0]['ceiling'], segs[0]['total']), (10.0, 12.0))


class Edits(Case):
    def test_drive_selection_undo_and_offline_drive(self):
        hw = self.hw
        with tempfile.TemporaryDirectory(dir='/dev/shm') as target, patch.object(hw, 'profile', return_value={
                'disk': {'cold': [target, str(self.dir / 'missing' / 'agents')]}}):
            _, c = hw.admin_add({'secs': 3600, 'disk': 2, 'disk_target': 'hdd1'}, OWNER)
            self.assertEqual(c['disk_path'], target)
            before, after = hw.admin_change(c['id'], {'disk_target': 'disk'}, OWNER)
            self.assertNotIn('disk_path', self.raw(c['id']))
            hw.admin_undo(before, after)
            self.assertEqual(self.raw(c['id'])['disk_path'], target)
            for invalid in ('hdd2', '../another', [], None):
                with self.assertRaisesRegex(hw.Refused, 'unavailable'):
                    hw.admin_change(c['id'], {'disk_target': invalid}, OWNER)
            running(hw, 'job', time.time() - 10, 3600, disk=3)
            with self.assertRaisesRegex(hw.Refused, 'running job'):
                hw.admin_change('job', {'disk_target': 'hdd1'}, OWNER)
            booking(hw, 'offline', time.time(), 3600, disk=5, disk_path=str(self.dir / 'missing' / 'agents'))
            state = hw.machine_state()
            self.assertTrue(state['drives']['hdd2']['offline'])
            self.assertNotIn('hdd2', state['timeline'])
            self.assertEqual(state['disk']['promised'], 3)
            self.assertEqual(state['drives']['hdd1']['promised'], 2)

    def test_change_a_booking(self):
        hw, now = self.hw, time.time()
        booking(hw, 'b', now + 3600, 7200, cpu=2.0)
        before, after = hw.admin_change('b', {'start': now + 7200, 'secs': 600, 'cpu': 99.0, 'gpu': 1.5}, OWNER)
        self.assertEqual(before['start'], now + 3600)
        self.assertEqual(self.raw('b')['end'], now + 7800)
        self.assertEqual((self.raw('b')['cpu'], self.raw('b')['gpu']), (99.0, 1.5))

    def test_change_a_daily_booking(self):
        hw = self.hw
        booking(hw, 'd', hw.moment('03:00'), 3600, cpu=2.0, daily='03:00')
        hw.admin_change('d', {'daily': '5:30', 'secs': 86400}, OWNER)
        self.assertEqual((self.raw('d')['daily'], self.raw('d')['secs']), ('05:30', 86400))
        for body, text in (({'secs': 86460}, '24h at most'), ({'start': time.time()}, 'daily time'),
                           ({'daily': '25:00'}, 'HH:MM'), ({'daily': 5}, 'HH:MM')):
            with self.assertRaisesRegex(hw.Refused, text):
                hw.admin_change('d', body, OWNER)
        running(hw, 'j', time.time() - 60, 600, cpu=1.0)
        with self.assertRaisesRegex(hw.Refused, 'no daily time'):
            hw.admin_change('j', {'daily': '03:00'}, OWNER)

    def test_switch_between_one_off_and_daily(self):
        hw, now = self.hw, time.time()
        start = now + 3600
        booking(hw, 'b', start, 7200, cpu=2.0)
        to_daily = hw.admin_change('b', {'daily': '03:00', 'secs': 3600}, OWNER)
        self.assertEqual((self.raw('b')['daily'], self.raw('b')['secs'], self.raw('b')['start']), ('03:00', 3600, hw.moment('03:00')))
        self.assertTrue(hw.changed_text(self.raw('b')).endswith(f'was once {hw.when(start)} for 2h'))
        self.assertEqual(hw.machine_state(24)['claims'][0]['kind'], 'daily')
        for body, text in (({'daily': None}, 'give start'), ({'daily': None, 'start': now - 7200}, 'before now'),
                           ({'daily': '04:00', 'start': now}, 'not both')):
            with self.assertRaisesRegex(hw.Refused, text):
                hw.admin_change('b', body, OWNER)
        to_once = hw.admin_change('b', {'daily': None, 'start': now + 600, 'secs': 1800}, OWNER)
        self.assertNotIn('daily', self.raw('b'))
        self.assertEqual((self.raw('b')['start'], self.raw('b')['end']), (now + 600, now + 2400))
        self.assertEqual(hw.machine_state(24)['claims'][0]['kind'], 'booking')
        hw.admin_undo(*to_once)
        self.assertEqual(self.raw('b')['daily'], '03:00')
        hw.admin_undo(*to_daily)
        self.assertEqual((self.raw('b').get('daily'), self.raw('b')['start'], self.raw('b')['secs']), (None, start, 7200))
        self.assertNotIn('changed', self.raw('b'))
        booking(hw, 'd', hw.moment('00:00'), 12 * 3600, cpu=2.0, daily='00:00')
        hw.admin_change('d', {'daily': None, 'start': now + 60, 'secs': 600}, OWNER)
        self.assertTrue(hw.changed_text(self.raw('d')).endswith('was daily 00:00 for 12h'))
        booking(hw, 'long', now + 60, 90000, cpu=1.0)
        with self.assertRaisesRegex(hw.Refused, '24h at most'):
            hw.admin_change('long', {'daily': '01:00'}, OWNER)
        self.assertNotIn('daily', self.raw('long'))

    def test_bad_input_is_refused(self):
        hw = self.hw
        booking(hw, 'b', time.time() + 60, 600, cpu=1.0)
        for body, text in (({'cpu': -1}, 'zero or more'), ({'ram': math.nan}, 'zero or more'), ({'gpu': math.inf}, 'zero or more'),
                           ({'cpu': '2'}, 'zero or more'), ({'cpu': True}, 'zero or more'), ({'cpu': 0}, 'all amounts are zero'),
                           ({'secs': 59}, 'one minute'), ({'colour': 1}, 'unknown field'), ({'name': 'z'}, 'only your own'), ({'note': 'z'}, 'only your own'),
                           ({'start': time.time() - 3600}, 'before now'), ({'ram': 10 ** 400}, 'zero or more')):
            with self.assertRaisesRegex(hw.Refused, text):
                hw.admin_change('b', body, OWNER)
        with self.assertRaises(hw.Refused) as e:
            hw.admin_change('nope', {'cpu': 1}, OWNER)
        self.assertEqual(e.exception.code, 404)
        self.assertEqual(self.raw('b')['cpu'], 1.0)

    def test_times_far_from_now_are_refused(self):
        hw, now = self.hw, time.time()
        for body in ({'secs': 3600, 'cpu': 1, 'start': now * 1000}, {'secs': 1e12, 'cpu': 1},
                     {'secs': 3 * 366 * 86400, 'cpu': 1, 'start': now - 2 * 366 * 86400}):
            with self.assertRaisesRegex(hw.Refused, 'within a year'):
                hw.admin_add(body, OWNER)
        self.assertFalse((self.dir / 'claims').exists() and any((self.dir / 'claims').iterdir()))
        booking(hw, 'b', now + 60, 600, cpu=1.0)
        running(hw, 'j', now - 60, 600, cpu=1.0)
        for cid, body in (('b', {'start': now * 1000}), ('b', {'secs': 1e12}), ('j', {'secs': 1e12})):
            with self.assertRaisesRegex(hw.Refused, 'within a year'):
                hw.admin_change(cid, body, OWNER)
        self.assertEqual((self.raw('b')['start'], self.raw('b')['secs'], self.raw('j')['secs']), (now + 60, 600, 600))
        r = subprocess.run([sys.executable, str(SCRIPT)], capture_output=True, text=True,
                           env={**os.environ, 'HW_DIR': str(self.dir), 'HW_HOST': 'testbox'})
        self.assertEqual(r.returncode, 0, r.stderr)

    def test_overdue_job_takes_amount_edits(self):
        hw, now = self.hw, time.time()
        running(hw, 'j', now - 7200, 3600, cpu=2.0)
        hw.admin_change('j', {'cpu': 1.0}, OWNER)
        hw.admin_change('j', {'secs': 3600, 'ram': 2.0}, OWNER)
        self.assertEqual((self.raw('j')['cpu'], self.raw('j')['ram'], self.raw('j')['secs']), (1.0, 2.0, 3600))
        with self.assertRaisesRegex(hw.Refused, 'before now'):
            hw.admin_change('j', {'secs': 7199.5}, OWNER)
        self.assertEqual(self.raw('j')['secs'], 3600)

    def test_running_job_keeps_its_start(self):
        hw, now = self.hw, time.time()
        running(hw, 'j', now - 600, 3600, cpu=2.0)
        with self.assertRaisesRegex(hw.Refused, 'cannot move'):
            hw.admin_change('j', {'start': now}, OWNER)
        with self.assertRaisesRegex(hw.Refused, 'before now'):
            hw.admin_change('j', {'secs': 300}, OWNER)
        hw.admin_change('j', {'start': now - 600, 'secs': 7200, 'cpu': 1.0, 'ram': 3.0}, OWNER)
        self.assertEqual((self.raw('j')['end'], self.raw('j')['cpu'], self.raw('j')['ram']), (now + 6600, 1.0, 3.0))
        self.assertEqual(self.raw('j')['pid'], os.getpid())

    def test_changed_by_mark_keeps_the_first_values(self):
        hw = self.hw
        start = hw.moment('03:00')
        booking(hw, 'b', start, 7200, cpu=2.0)
        hw.admin_change('b', {'secs': 3600}, OWNER)
        hw.admin_change('b', {'cpu': 4.0}, OWNER)
        mark = self.raw('b')['changed']
        self.assertEqual(mark['by'], OWNER)
        self.assertEqual((mark['was']['secs'], mark['was']['cpu']), (7200, 2.0))
        text = hw.changed_text(self.raw('b'))
        self.assertIn(f'changed by {OWNER} ', text)
        self.assertIn(f'was {hw.when(start)} for 2h, 2 cores', text)
        out = subprocess.run([sys.executable, str(SCRIPT)], capture_output=True, text=True,
                             env={**os.environ, 'HW_DIR': str(self.dir), 'HW_HOST': 'testbox'}).stdout
        self.assertIn(f'booked   b  4 cores  {hw.when(start)} until', out)
        self.assertIn(text.strip(), out)

    def test_owner_edits_of_own_bookings_are_not_marked(self):
        hw = self.hw
        booking(hw, 'mine', time.time() + 60, 600, owner=OWNER, cpu=1.0)
        hw.admin_change('mine', {'cpu': 2.0}, OWNER)
        self.assertNotIn('changed', self.raw('mine'))

    def test_owner_renames_own_bookings_only(self):
        hw, now = self.hw, time.time()
        booking(hw, 'mine', now + 60, 600, owner=OWNER, cpu=1.0)
        booking(hw, 'other', now + 60, 600, owner=OWNER, cpu=1.0)
        running(hw, 'job', now - 60, 600, owner=OWNER, cpu=1.0)
        before, after = hw.admin_change('mine', {'name': 'photos', 'note': 'trip export'}, OWNER)
        self.assertEqual((self.raw('mine')['name'], self.raw('mine')['note']), ('photos', 'trip export'))
        self.assertNotIn('changed', self.raw('mine'))
        hw.admin_change('mine', {'name': 'photos'}, OWNER)
        for cid, body, text in (('other', {'name': 'photos'}, 'already has'), ('mine', {'name': '../x'}, 'name must'),
                                ('mine', {'note': 'x' * 301}, 'note must'), ('job', {'name': 'y'}, 'only your own')):
            with self.assertRaisesRegex(hw.Refused, text):
                hw.admin_change(cid, body, OWNER)
        hw.admin_undo(before, after)
        self.assertEqual((self.raw('mine')['name'], self.raw('mine')['note']), ('mine', ''))

    def test_undo_of_a_rename_refused_after_the_old_name_is_booked_again(self):
        hw, now = self.hw, time.time()
        booking(hw, 'mine', now + 60, 600, owner=OWNER, cpu=1.0)
        renamed = hw.admin_change('mine', {'name': 'photos'}, OWNER)
        _, again = hw.admin_add({'name': 'mine', 'secs': 600, 'cpu': 2}, OWNER)
        with self.assertRaisesRegex(hw.Refused, 'booked mine again') as e:
            hw.admin_undo(*renamed)
        self.assertEqual((e.exception.code, self.raw('mine')['name'], self.raw(again['id'])['name']), (409, 'photos', 'mine'))
        hw.admin_drop(again['id'])
        hw.admin_undo(*renamed)
        self.assertEqual(self.raw('mine')['name'], 'mine')

    def test_daily_mark_text(self):
        hw = self.hw
        booking(hw, 'd', hw.moment('00:00'), 12 * 3600, cpu=2.0, daily='00:00')
        hw.admin_change('d', {'daily': '01:00'}, OWNER)
        self.assertTrue(hw.changed_text(self.raw('d')).endswith('was 00:00 for 12h'))

    def test_add_owner_bookings(self):
        hw, now = self.hw, time.time()
        _, a = hw.admin_add({'secs': 3600, 'gpu': 4}, OWNER)
        _, b = hw.admin_add({'secs': 3600, 'cpu': 1, 'start': now + 7200, 'note': 'photos'}, OWNER)
        _, d = hw.admin_add({'name': 'night', 'secs': 3600, 'ram': 2, 'daily': '02:00'}, OWNER)
        self.assertEqual((a['name'], b['name'], d['name']), (f'{OWNER}-1', f'{OWNER}-2', 'night'))
        self.assertEqual({a['owner'], b['owner'], d['owner']}, {OWNER})
        self.assertAlmostEqual(a['start'], now, delta=5)
        self.assertEqual((b['start'], b['end'], b['note']), (now + 7200, now + 10800, 'photos'))
        self.assertEqual(self.raw(d['id'])['daily'], '02:00')
        with self.assertRaisesRegex(hw.Refused, 'already has a booking named night') as e:
            hw.admin_add({'name': 'night', 'secs': 600, 'cpu': 1}, OWNER)
        self.assertEqual(e.exception.code, 409)
        for body, text in (({'name': '../x', 'secs': 600, 'cpu': 1}, 'name must'), ({'secs': 600}, 'all amounts'),
                           ({'cpu': 1}, 'secs'), ({'secs': 90000, 'cpu': 1, 'daily': '01:00'}, '24h'),
                           ({'secs': 600, 'cpu': 1, 'daily': '01:00', 'start': now}, 'not both'),
                           ({'secs': 600, 'cpu': 1, 'note': 5}, 'note')):
            with self.assertRaisesRegex(hw.Refused, text):
                hw.admin_add(body, OWNER)
        self.assertEqual(len(list((self.dir / 'claims').glob('*.json'))), 3)

    def test_an_edit_never_needs_room(self):
        hw = self.hw
        booking(hw, 'a', time.time(), 3600, cpu=1.0)
        hw.admin_change('a', {'cpu': 10000.0}, OWNER)
        hw.admin_add({'secs': 3600, 'cpu': 10000}, OWNER)
        self.assertEqual(self.raw('a')['cpu'], 10000.0)

    def test_drop_and_undo(self):
        hw, now = self.hw, time.time()
        booking(hw, 'b', now + 60, 600, cpu=1.0)
        before, after = hw.admin_change('b', {'cpu': 3.0}, OWNER)
        hw.admin_undo(before, after)
        self.assertEqual(self.raw('b')['cpu'], 1.0)
        self.assertNotIn('changed', self.raw('b'))
        before, after = hw.admin_drop('b')
        self.assertIsNone(self.raw('b'))
        hw.admin_undo(before, after)
        self.assertEqual(self.raw('b')['cpu'], 1.0)
        _, added = hw.admin_add({'secs': 600, 'cpu': 1}, OWNER)
        hw.admin_undo(None, added)
        self.assertIsNone(self.raw(added['id']))

    def test_undo_refused_after_a_later_change(self):
        hw = self.hw
        booking(hw, 'b', time.time() + 60, 600, cpu=1.0)
        first = hw.admin_change('b', {'cpu': 3.0}, OWNER)
        hw.admin_change('b', {'cpu': 4.0}, OWNER)
        with self.assertRaisesRegex(hw.Refused, 'changed again'):
            hw.admin_undo(*first)
        self.assertEqual(self.raw('b')['cpu'], 4.0)
        _, added = hw.admin_add({'secs': 600, 'cpu': 1}, OWNER)
        hw.admin_change(added['id'], {'cpu': 2}, OWNER)
        with self.assertRaises(hw.Refused):
            hw.admin_undo(None, added)
        dropped = hw.admin_drop('b')
        booking(hw, 'b', time.time() + 60, 600, cpu=7.0)
        with self.assertRaises(hw.Refused):
            hw.admin_undo(*dropped)
        self.assertEqual(self.raw('b')['cpu'], 7.0)

    def test_undo_of_a_drop_refused_after_a_new_booking_or_its_end(self):
        hw, now = self.hw, time.time()
        booking(hw, 'b', now + 60, 600, cpu=1.0)
        dropped = hw.admin_drop('b')
        hw.save({**booking(hw, 'b2', now + 60, 600, cpu=2.0), 'name': 'b'})
        with self.assertRaisesRegex(hw.Refused, 'booked b again') as e:
            hw.admin_undo(*dropped)
        self.assertEqual((e.exception.code, self.raw('b')), (409, None))
        booking(hw, 'old', now - 600, 3600, cpu=1.0)
        dropped = hw.admin_drop('old')
        with patch('time.time', return_value=now + 3600), self.assertRaisesRegex(hw.Refused, 'has ended') as e:
            hw.admin_undo(*dropped)
        self.assertEqual((e.exception.code, self.raw('old')), (409, None))

    def test_undo_of_a_job_drop_needs_the_job_but_not_its_name_free(self):
        hw, now = self.hw, time.time()
        running(hw, 'j', now - 60, 3600, cpu=2.0)
        hw.save({**running(hw, 'j2', now - 60, 3600, cpu=1.0), 'name': 'j'})
        hw.admin_undo(*hw.admin_drop('j'))
        self.assertEqual(self.raw('j')['cpu'], 2.0)
        child = subprocess.Popen(['sleep', '30'])
        booking(hw, 'done', now - 60, 3600, cpu=1.0, job=True, pid=child.pid, pidstart=hw.started(child.pid))
        dropped = hw.admin_drop('done')
        child.kill()
        child.wait()
        with self.assertRaisesRegex(hw.Refused, 'has ended') as e:
            hw.admin_undo(*dropped)
        self.assertEqual((e.exception.code, self.raw('done')), (409, None))

    def test_amounts_edit_on_a_far_booking_and_the_amount_limit(self):
        hw, now = self.hw, time.time()
        booking(hw, 'far', now + 400 * 86400, 3600, cpu=1.0)
        self.assertEqual(hw.admin_change('far', {'cpu': 2.0}, OWNER)[1]['cpu'], 2.0)
        with self.assertRaisesRegex(hw.Refused, 'within a year'):
            hw.admin_change('far', {'secs': 7200}, OWNER)
        with self.assertRaisesRegex(hw.Refused, 'cpu is over'):
            hw.admin_change('far', {'cpu': 1e7}, OWNER)
        self.assertEqual(self.raw('far')['cpu'], 2.0)

    def test_undo_of_a_job_edit_keeps_what_the_supervisor_wrote(self):
        hw, now = self.hw, time.time()
        running(hw, 'j', now - 60, 3600, cpu=2.0)
        change = hw.admin_change('j', {'cpu': 1.0}, OWNER)
        hw.save({**self.raw('j'), 'written': 2.5})
        hw.admin_undo(*change)
        self.assertEqual((self.raw('j')['cpu'], self.raw('j')['written']), (2.0, 2.5))


class Supervisor(Case):
    def hwcli(self, *args, owner='agent'):
        return subprocess.run([sys.executable, str(SCRIPT), *args], capture_output=True, text=True,
                              env={**os.environ, 'HW_DIR': str(self.dir), 'HW_HOST': 'testbox', 'HW_OWNER': owner})

    def test_a_moved_booking_is_used_by_its_run(self):
        self.assertEqual(self.hwcli('book', 'slot', '--cpu', '2', '--at', '03:00', '--for', '2h').returncode, 0)
        cid = next((self.dir / 'claims').glob('*.json')).stem
        self.hw.admin_change(cid, {'start': time.time() - 60, 'secs': 1800, 'cpu': 1.0}, OWNER)
        r = self.hwcli('run', 'slot', '--', 'true')
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertIn('from your booking of slot: 1 cores', r.stderr)

    def scoped_run(self, act):
        if not shutil.which('systemd-run') or subprocess.run(['systemctl', '--user', 'show-environment'],
                                                             capture_output=True).returncode:
            self.skipTest('needs a user service manager')
        ready = self.dir / 'ready'
        run = subprocess.Popen([sys.executable, str(SCRIPT), 'run', 'launcher', '--cpu', '2', '--for', '10m', '--', 'sh', '-c',
                                f'sleep 4 >/dev/null 2>&1 & touch {ready}; sleep 1.5'],
                               env={**os.environ, 'HW_DIR': str(self.dir), 'HW_HOST': 'testbox', 'HW_OWNER': 'agent'},
                               stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, text=True)
        for _ in range(100):
            if ready.exists():
                break
            time.sleep(0.05)
        cid = next((self.dir / 'claims').glob('*.json')).stem
        act(cid)
        with run.stderr:
            err = run.stderr.read()
        run.wait(timeout=20)
        self.addCleanup(time.sleep, 3)
        return cid, err

    def test_a_claim_dropped_under_a_running_job_stays_dropped(self):
        cid, err = self.scoped_run(self.hw.admin_drop)
        if 'still run' not in err:
            self.skipTest('the job was not tracked in its own scope')
        self.assertIsNone(self.raw(cid))
        self.assertIn('booking was dropped', err)

    def test_an_edit_under_a_running_job_is_kept(self):
        cid, err = self.scoped_run(lambda cid: self.hw.admin_change(cid, {'cpu': 5.0, 'secs': 7200}, OWNER))
        if 'still run' not in err:
            self.skipTest('the job was not tracked in its own scope')
        c = self.raw(cid)
        self.assertEqual((c['cpu'], c['secs'], c['pid'], c['changed']['was']['cpu']), (5.0, 7200, None, 2.0))


class Server:
    def __init__(self, hw, peers=None):
        self.httpd = web.serve(hw, '127.0.0.1', 0, peers=peers)
        self.port = self.httpd.server_address[1]
        self.thread = threading.Thread(target=self.httpd.serve_forever, daemon=True)
        self.thread.start()

    def close(self):
        self.httpd.shutdown()
        self.httpd.server_close()

    def call(self, method, path, body=None, headers=None, raw=None):
        conn = http.client.HTTPConnection('127.0.0.1', self.port, timeout=10)
        h = {'Host': f'127.0.0.1:{self.port}'}
        if body is not None:
            h['Content-Type'] = 'application/json'
        h.update(headers or {})
        data = raw if raw is not None else json.dumps(body).encode() if body is not None else None
        conn.request(method, path, body=data, headers={k: v for k, v in h.items() if v is not None})
        r = conn.getresponse()
        out = r.read()
        conn.close()
        try:
            return r.status, json.loads(out)
        except ValueError:
            return r.status, out


class FakePeer:
    """Answers every request with the same raw bytes, then closes."""

    def __init__(self, reply):
        self.sock = socket.socket()
        self.sock.bind(('127.0.0.1', 0))
        self.sock.listen(8)
        self.url = f'http://127.0.0.1:{self.sock.getsockname()[1]}'
        self.reply = reply
        threading.Thread(target=self.serve, daemon=True).start()

    def serve(self):
        while True:
            try:
                conn, _ = self.sock.accept()
            except OSError:
                return
            with conn:
                data = b''
                while b'\r\n\r\n' not in data:
                    data += conn.recv(65536) or b'\r\n\r\n'
                conn.sendall(self.reply)
                conn.shutdown(socket.SHUT_WR)
                conn.settimeout(5)
                with contextlib.suppress(OSError):
                    while conn.recv(65536):
                        pass

    def close(self):
        self.sock.close()


class Http(Case):
    def setUp(self):
        super().setUp()
        self.s = Server(self.hw, peers={})
        self.addCleanup(self.s.close)

    def test_reads(self):
        code, data = self.s.call('GET', '/api/state?hours=6')
        self.assertEqual(code, 200)
        self.assertEqual((data['local'], list(data['machines']), data['owner']), ('testbox', ['testbox'], OWNER))
        self.assertEqual(data['machines']['testbox']['host'], 'testbox')
        self.assertIsNone(data['machines']['testbox']['undo'])
        code, data = self.s.call('GET', '/api/local')
        self.assertEqual((code, data['horizon'][1] - data['horizon'][0]), (200, 72 * 3600))
        for bad in ('0', 'x', '400', 'nan'):
            self.assertEqual(self.s.call('GET', f'/api/state?hours={bad}')[0], 400)
        self.assertEqual(self.s.call('GET', '/api/nothing')[0], 404)

    def test_history_reads_old_samples_and_overlapping_runs(self):
        samples = [{'t': t, 'load': 1, 'seat': True, 'disk_free': 24} for t in range(0, 300000, 600)]
        (self.dir / 'samples.jsonl').write_text(''.join(json.dumps(r) + '\n' for r in samples) + 'broken\nnull\n')
        starts = [0, 1, 600, 1199, 1200] + list(range(2000, 2060))
        runs = [{'host': 'testbox', 'name': 'test', 'start': t, 'secs': 600, 'exit': 0, 'disk': 1} for t in starts]
        runs.extend([{**runs[2], 'host': 'elsewhere'}, {**runs[2], 'start': 601, 'secs': 0}])
        self.hw.HISTORY.write_text(''.join(json.dumps(r) + '\n' for r in runs))
        code, data = self.s.call('GET', '/api/history?machine=testbox&start=600&end=1200')
        self.assertEqual((code, data['host'], data['oldest']), (200, 'testbox', 0))
        self.assertEqual(data['samples'], [{'t': 600, 'load': 1, 'disk_free': 24}])
        self.assertEqual([r['start'] for r in data['runs']], [1, 600, 1199, 601])
        self.assertEqual(data['runs'][0]['used']['disk'], 1)
        self.assertEqual(data['runs'][0]['end'], 601)
        self.assertFalse(self.s.httpd.panel.cache)

    def test_history_empty_and_bad_windows(self):
        self.assertEqual(self.s.call('GET', '/api/history?start=0&end=604800'),
                         (200, {'host': 'testbox', 'oldest': None, 'samples': [], 'runs': []}))
        for q in ('', 'start=0', 'start=1&end=1', 'start=-1&end=5', 'start=nan&end=1', 'start=0&end=604801'):
            self.assertEqual(self.s.call('GET', '/api/history?' + q)[0], 400, q)
        self.assertEqual(self.s.call('GET', '/api/history?machine=other&start=0&end=1')[0], 404)

    def test_state_is_cached_briefly(self):
        with patch.object(self.hw, 'machine_state', wraps=self.hw.machine_state) as calls:
            for _ in range(3):
                self.s.call('GET', '/api/state')
            self.assertEqual(calls.call_count, 1)
            self.s.call('POST', '/api/machines/testbox/create', {'secs': 600, 'cpu': 1})
            self.assertEqual(calls.call_count, 2)

    def test_static_files(self):
        code, body = self.s.call('GET', '/')
        self.assertEqual(code, 200)
        self.assertIn(b'<title>hw</title>', body)
        self.assertEqual(self.s.call('GET', '/index.html')[0], 200)
        for path in ('/../server.py', '/%2e%2e/server.py', '/..%2fserver.py', '/static/../../hw', '//etc/passwd',
                     '/%00', '/missing.js'):
            code, body = self.s.call('GET', path)
            self.assertEqual(code, 404, path)
            self.assertNotIn(b'import', body if isinstance(body, bytes) else b'')

    def test_static_index_is_checked_after_resolving(self):
        root = self.dir / 'static'
        (root / 'sub').mkdir(parents=True)
        (root / 'index.html').write_text('<title>hw</title>')
        (self.dir / 'secret.html').write_text('secret')
        (root / 'sub' / 'index.html').symlink_to(self.dir / 'secret.html')
        with patch.object(web, 'STATIC', root):
            self.assertEqual(self.s.call('GET', '/')[0], 200)
            self.assertEqual(self.s.call('GET', '/sub/'), (404, {'error': 'not found'}))

    def test_short_body_times_out(self):
        self.assertTrue(1 <= web.Handler.timeout <= 60)
        with patch.object(web.Handler, 'timeout', 0.5), socket.create_connection(('127.0.0.1', self.s.port), timeout=5) as c:
            c.sendall(f'POST /api/machines/testbox/create HTTP/1.1\r\nHost: 127.0.0.1:{self.s.port}\r\n'
                      'Content-Type: application/json\r\nContent-Length: 100\r\n\r\n{'.encode())
            self.assertEqual(c.recv(100), b'')

    def test_unexpected_write_error_answers_500_and_keeps_the_undo(self):
        base = '/api/machines/testbox'
        with patch.object(self.hw, 'admin_add', side_effect=RuntimeError('disk full')):
            self.assertEqual(self.s.call('POST', f'{base}/create', {'secs': 600, 'cpu': 1}), (500, {'error': 'the create failed: disk full'}))
        cid = self.s.call('POST', f'{base}/create', {'name': 'mine', 'secs': 600, 'cpu': 1})[1]['state']['claims'][0]['id']
        with patch.object(self.hw, 'admin_undo', side_effect=OSError('read-only')):
            code, data = self.s.call('POST', f'{base}/undo', {})
            self.assertEqual((code, data), (500, {'error': 'the undo failed: read-only'}))
        self.assertEqual(self.s.call('POST', f'{base}/undo', {})[1]['did'], 'undid: added mine')
        self.assertIsNone(self.raw(cid))

    def test_a_failed_state_read_after_a_write_still_answers_done(self):
        base, panel = '/api/machines/testbox', self.s.httpd.panel
        self.s.call('POST', f'{base}/create', {'name': 'one', 'secs': 600, 'cpu': 1})
        with patch.object(panel, 'local', side_effect=RuntimeError('no state')):
            code, data = self.s.call('POST', f'{base}/create', {'name': 'two', 'secs': 600, 'cpu': 1})
            self.assertEqual((code, data['did'], data['state']), (200, 'added two', None))
            code, data = self.s.call('POST', f'{base}/undo', {})
            self.assertEqual((code, data['did'], data['state']), (200, 'undid: added two', None))
        names = [c['name'] for c in self.s.call('GET', '/api/local')[1]['claims']]
        self.assertEqual(names, ['one'])

    def test_host_must_be_this_machine(self):
        for host in ('evil.example', 'evil.example:80', '127.0.0.2', '127.0.0.1.evil.example', ''):
            self.assertEqual(self.s.call('GET', '/api/state', headers={'Host': host})[0], 421, host)
            self.assertEqual(self.s.call('POST', '/api/machines/testbox/create', {'secs': 600, 'cpu': 1}, headers={'Host': host})[0], 421)
        self.assertEqual(self.s.call('GET', '/api/local', headers={'Host': 'testbox:8470'})[0], 200)
        self.assertEqual(self.s.call('GET', '/', headers={'Host': 'localhost'})[0], 200)
        self.assertEqual(list((self.dir / 'claims').glob('*.json')) if (self.dir / 'claims').exists() else [], [])

    def test_write_guards(self):
        path, ok = '/api/machines/testbox/create', {'secs': 600, 'cpu': 1}
        self.assertEqual(self.s.call('POST', path, ok, headers={'Origin': 'http://evil.example'})[0], 403)
        self.assertEqual(self.s.call('POST', path, ok, headers={'Origin': 'null'})[0], 403)
        self.assertEqual(self.s.call('POST', path, ok, headers={'Content-Type': 'text/plain'})[0], 415)
        self.assertEqual(self.s.call('POST', path, ok, headers={'Content-Type': None})[0], 415)
        self.assertEqual(self.s.call('POST', path, raw=b'{nope', headers={'Content-Type': 'application/json'})[0], 400)
        self.assertEqual(self.s.call('POST', path, [1])[0], 400)
        self.assertEqual(self.s.call('POST', path, raw=b' ' * (web.MAX_BODY + 1), headers={'Content-Type': 'application/json'})[0], 413)
        self.assertEqual(self.s.call('POST', '/api/machines/testbox/explode', ok)[0], 404)
        self.assertEqual(self.s.call('POST', '/api/machines/elsewhere/create', ok)[0], 404)
        self.assertFalse((self.dir / 'claims').exists() and any((self.dir / 'claims').iterdir()))
        code, data = self.s.call('POST', path, ok, headers={'Origin': f'http://127.0.0.1:{self.s.port}'})
        self.assertEqual(code, 200, data)

    def test_create_change_drop_undo(self):
        base = '/api/machines/testbox'
        code, data = self.s.call('POST', f'{base}/create', {'name': 'mine', 'secs': 3600, 'gpu': 2, 'note': 'test'})
        self.assertEqual((code, data['did'], data['machine']), (200, 'added mine', 'testbox'))
        self.assertEqual(data['state']['undo']['what'], 'added mine')
        cid = next(c['id'] for c in data['state']['claims'] if c['name'] == 'mine')
        code, data = self.s.call('POST', f'{base}/change', {'id': cid, 'gpu': 3})
        self.assertEqual((code, next(c['gpu'] for c in data['state']['claims'] if c['id'] == cid)), (200, 3.0))
        code, data = self.s.call('POST', f'{base}/change', {'id': cid, 'gpu': -3})
        self.assertEqual((code, data), (400, {'error': 'gpu must be a number, zero or more'}))
        self.assertEqual(self.s.call('POST', f'{base}/change', {'gpu': 3})[0], 400)
        self.assertEqual(self.s.call('POST', f'{base}/drop', {'id': 'nope'})[0], 404)
        code, data = self.s.call('POST', f'{base}/drop', {'id': cid})
        self.assertEqual((code, [c for c in data['state']['claims'] if c['id'] == cid]), (200, []))
        code, data = self.s.call('POST', f'{base}/undo', {})
        self.assertEqual((code, data['did']), (200, 'undid: dropped mine'))
        self.assertEqual(self.raw(cid)['gpu'], 3.0)
        self.assertEqual(self.s.call('POST', f'{base}/undo', {})[1]['did'], 'undid: changed mine')
        self.assertEqual(self.raw(cid)['gpu'], 2.0)
        self.assertEqual(self.s.call('POST', f'{base}/undo', {})[1]['did'], 'undid: added mine')
        self.assertIsNone(self.raw(cid))
        code, data = self.s.call('POST', f'{base}/undo', {})
        self.assertEqual((code, data), (409, {'error': 'nothing to undo'}))

    def test_undo_refused_after_a_change_from_elsewhere(self):
        base = '/api/machines/testbox'
        booking(self.hw, 'theirs', time.time() + 60, 600, cpu=1.0)
        self.assertEqual(self.s.call('POST', f'{base}/change', {'id': 'theirs', 'cpu': 2})[0], 200)
        self.hw.save({**self.raw('theirs'), 'end': self.raw('theirs')['end'] + 600, 'secs': 1200})
        code, data = self.s.call('POST', f'{base}/undo', {})
        self.assertEqual(code, 409)
        self.assertIn('changed again', data['error'])
        self.assertEqual(self.raw('theirs')['cpu'], 2.0)

    def test_undo_with_at_reverts_only_that_change(self):
        base = '/api/machines/testbox'
        booking(self.hw, 'a', time.time() + 60, 600, cpu=1.0)
        booking(self.hw, 'b', time.time() + 60, 600, cpu=1.0)
        code, data = self.s.call('POST', f'{base}/change', {'id': 'a', 'cpu': 2})
        mine = data['undo']['at']
        self.assertEqual((code, data['undo']), (200, data['state']['undo']))
        code, data = self.s.call('POST', f'{base}/change', {'id': 'b', 'cpu': 3})
        self.assertNotEqual(data['undo']['at'], mine)
        self.assertIsNone(self.s.call('POST', f'{base}/change', {'id': 'b', 'cpu': 3})[1]['undo'])
        code, data = self.s.call('POST', f'{base}/undo', {'at': mine})
        self.assertEqual(code, 409)
        self.assertIn('another change', data['error'])
        self.assertEqual((self.raw('a')['cpu'], self.raw('b')['cpu']), (2.0, 3.0))
        code, data = self.s.call('POST', f'{base}/undo', {})
        self.assertEqual((code, data['did'], data['undo']), (200, 'undid: changed b', None))
        code, data = self.s.call('POST', f'{base}/undo', {'at': mine})
        self.assertEqual((code, data['did']), (200, 'undid: changed a'))
        self.assertEqual((self.raw('a')['cpu'], self.raw('b')['cpu']), (1.0, 1.0))


class Fleet(unittest.TestCase):
    def setUp(self):
        temps = [tempfile.TemporaryDirectory() for _ in range(2)]
        for t in temps:
            self.addCleanup(t.cleanup)
        self.peer_dir = Path(temps[1].name)
        self.hw_a, self.hw_b = load_hw(temps[0].name, 'testbox'), load_hw(temps[1].name, 'peerbox')
        self.b = Server(self.hw_b, peers={})
        self.addCleanup(self.b.close)
        self.silent = socket.socket()
        self.silent.bind(('127.0.0.1', 0))
        self.silent.listen(8)
        self.addCleanup(self.silent.close)
        peers = {'peerbox': f'http://127.0.0.1:{self.b.port}', 'quietbox': f'http://127.0.0.1:{self.silent.getsockname()[1]}'}
        self.a = Server(self.hw_a, peers=peers)
        self.addCleanup(self.a.close)

    def test_fleet_view_with_a_machine_that_does_not_answer(self):
        booking(self.hw_b, 'far', time.time() + 60, 600, cpu=1.0)
        t = time.time()
        code, data = self.a.call('GET', '/api/state?hours=12')
        self.assertLess(time.time() - t, 2.6)
        self.assertEqual(code, 200)
        self.assertEqual(list(data['machines']), ['testbox', 'peerbox', 'quietbox'])
        self.assertEqual(data['machines']['peerbox']['host'], 'peerbox')
        self.assertEqual([c['name'] for c in data['machines']['peerbox']['claims']], ['far'])
        self.assertEqual(data['machines']['peerbox']['horizon'][1] - data['machines']['peerbox']['horizon'][0], 12 * 3600)
        self.assertEqual(list(data['machines']['quietbox']), ['error'])

    def command(self, *args, peers):
        t = time.time()
        r = subprocess.run([sys.executable, str(SCRIPT), *args], capture_output=True, text=True, env={
            **os.environ, 'HW_DIR': self.hw_a.HOME, 'HW_HOST': 'testbox', 'HW_OWNER': 'agent',
            'HW_PEERS': ','.join(f'{n}={url}' for n, url in peers.items()), 'http_proxy': 'http://127.0.0.1:9', 'no_proxy': '', 'NO_PROXY': ''}, timeout=30)
        self.assertLess(time.time() - t, 5)
        self.assertNotIn('Traceback', r.stderr)
        return r

    def test_command_shows_the_other_machines(self):
        now = time.time()
        booking(self.hw_b, 'far', now + 3600, 600, cpu=1.0, disk=2.0)
        running(self.hw_b, 'busy', now - 60, 600, ram=1.0)
        self.hw_b.admin_change('far', {'cpu': 2.0}, OWNER)
        r = self.command(peers=self.a.httpd.panel.peers)
        self.assertEqual(r.returncode, 0, r.stderr)
        here, there = r.stdout.split('other machine peerbox free now: ')
        self.assertTrue(here.startswith('testbox free now: '))
        self.assertNotIn('far', here)
        self.assertIn('  bookable now: ', there)
        self.assertIn('  running  busy  ram ', there)
        self.assertIn('  booked   far  2 cores, 2 GB disk on ', there)
        self.assertIn(f'changed by {OWNER}', there)
        self.assertRegex(there, 'other machine quietbox: no answer .*so its load is unknown')

    def test_command_survives_bad_answers_and_puts_them_in_json(self):
        bodies = {'notjson': b'oops', 'list': b'[]', 'stranger': b'{"host": "someone"}', 'old': b'{"host": "old"}',
                  'nan': json.dumps({**self.hw_b.machine_state(1), 'host': 'nan', 'free': {'cpu': math.nan}}).encode(),
                  'odd': json.dumps({**self.hw_b.machine_state(1), 'host': 'odd', 'timeline': [], 'unbooked': [1]}).encode()}
        fakes = {n: FakePeer(b'HTTP/1.1 200 OK\r\nContent-Length: %d\r\n\r\n%s' % (len(b), b)) for n, b in bodies.items()}
        for f in fakes.values():
            self.addCleanup(f.close)
        peers = {n: f.url for n, f in fakes.items()}
        r = self.command(peers=peers)
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertEqual(r.stdout.count('so its load is unknown.'), 6)
        r = self.command('book', 'big', '--cpu', '9999', '--for', '1h', peers=peers)
        self.assertEqual((r.returncode, r.stdout.count('so its load is unknown.')), (3, 6))
        state = json.loads(self.command('status', '--json', '--hours', '5', peers={'peerbox': self.a.httpd.panel.peers['peerbox'], **peers}).stdout)
        self.assertEqual((state['host'], state['others']['peerbox']['host'], [list(state['others'][n]) for n in ('list', 'old', 'nan')]),
                         ('testbox', 'peerbox', [['error']] * 3))

    def test_refusal_says_whether_the_other_machine_has_room(self):
        peers = {'peerbox': self.a.httpd.panel.peers['peerbox']}
        now, most = time.time(), self.hw_a.machine_state(1)['timeline']['cpu'][0]['ceiling']
        booking(self.hw_a, 'full', now, 7200, 'someone', cpu=most)
        ask = ('book', 'job', '--cpu', '1', '--for', '1h')
        r = self.command(*ask, peers=peers)
        self.assertEqual(r.returncode, 3)
        self.assertIn('other machine peerbox: HAS ROOM for this now.', r.stdout)
        booking(self.hw_b, 'later', now + 1800, 7200, 'someone', cpu=most)
        self.b.httpd.panel.cache.clear()
        self.assertIn('other machine peerbox: does not fit now either (CPU: 0 of the 1 cores asked)', self.command(*ask, peers=peers).stdout)
        r = self.command(*ask, '--anyway', peers=peers)
        self.assertEqual(r.returncode, 0)
        self.assertNotIn('other machine', r.stdout)

    def test_refusal_checks_every_day_and_admits_what_it_cannot_know(self):
        peers = {'peerbox': self.a.httpd.panel.peers['peerbox']}
        now, most = time.time(), self.hw_a.machine_state(1)['timeline']['cpu'][0]['ceiling']
        at = self.hw_a.datetime.fromtimestamp(now + 7200).strftime('%H:%M')
        start = self.hw_a.moment(at)
        booking(self.hw_a, 'full', start, 600, 'someone', cpu=most, daily=at)
        ask = ('book', 'job', '--cpu', '1', '--for', '10m', '--daily', at)
        self.assertIn(f'peerbox: HAS ROOM for this daily at {at} over the next 14 days.', self.command(*ask, peers=peers).stdout)
        booking(self.hw_b, 'fifth', start + 5 * 86400, 600, 'someone', cpu=most)
        self.b.httpd.panel.cache.clear()
        self.assertIn(f'peerbox: does not fit daily at {at} over the next 14 days either (CPU: 0 of', self.command(*ask, peers=peers).stdout)
        r = self.command('book', 'job', '--cpu', '1', '--for', '15d', '--at', at, peers=peers)
        self.assertEqual(r.returncode, 3)
        self.assertIn('not checked, its bookings are only known 14 days ahead', r.stdout)
        self.assertNotIn('HAS ROOM', r.stdout)

    def test_shortfalls_cover_memory_gpu_and_disk(self):
        hw, now = self.hw_a, time.time()
        seg = {'start': now, 'end': now + 9e5, 'booked': 0}
        state = {'now': now, 'total': {'cpu': 8, 'ram': 16, 'gpu': 0}, 'free': {'cpu': 0, 'ram': 4, 'gpu': 0},
                 'timeline': {x: [{**seg, 'ceiling': 8}] for x in hw.AXES},
                 'disk': {'label': 'SSD', 'free': 50, 'keep_free': 10, 'promised': 5}}
        self.assertEqual(hw.shortfalls(state, {'cpu': 8, 'ram': 4, 'gpu': 0}, 35, [(now, now + 60)], True), [])
        self.assertEqual(hw.shortfalls(state, {'cpu': 0, 'ram': 6, 'gpu': 1}, 36, [(now, now + 60)], True),
                         ['RAM: 4 of the 6 GB asked', 'no GPU', 'SSD: 35 of the 36 GB asked'])
        self.assertEqual(hw.shortfalls(state, {'cpu': 0, 'ram': 6, 'gpu': 0}, 0, [(now, now + 60)], False), [])

    def test_history_only_contacts_the_requested_machine(self):
        (self.peer_dir / 'samples.jsonl').write_text('{"t": 15, "ram_free": 4}\n')
        path = '/api/history?start=1&end=20&machine='
        code, data = self.a.call('GET', path + 'peerbox')
        self.assertEqual((code, data['host'], data['samples']), (200, 'peerbox', [{'t': 15, 'ram_free': 4}]))
        with patch.object(web, 'PEER_TIMEOUT', 0.1):
            self.assertEqual(self.a.call('GET', path + 'quietbox')[0], 502)

    def test_writes_are_passed_on(self):
        code, data = self.a.call('POST', '/api/machines/peerbox/create', {'name': 'there', 'secs': 600, 'ram': 1})
        self.assertEqual((code, data['machine'], data['state']['host']), (200, 'peerbox', 'peerbox'))
        self.assertEqual([json.loads(p.read_text())['name'] for p in (self.peer_dir / 'claims').glob('*.json')], ['there'])
        code, data = self.a.call('POST', '/api/machines/peerbox/create', {'name': 'there', 'secs': 600, 'ram': 1})
        self.assertEqual(code, 409)
        self.assertIn('already has a booking', data['error'])
        self.assertEqual(self.a.call('POST', '/api/machines/peerbox/undo', {})[0], 200)
        self.assertEqual(list((self.peer_dir / 'claims').glob('*.json')), [])
        with patch.object(web, 'WRITE_TIMEOUT', 0.5):
            self.assertEqual(self.a.call('POST', '/api/machines/quietbox/undo', {})[0], 502)

    def test_configured_peers_use_tailnet_addresses_and_look_again_later(self):
        self.assertEqual(list(self.hw_a.machines()), ['workstation', 'homeserver'])
        a = Server(self.hw_a)
        self.addCleanup(a.close)
        port = a.port
        with patch.object(self.hw_a, 'tailnet_addresses', return_value={}):
            self.assertEqual(a.httpd.panel.peers, {'workstation': f'http://workstation:{port}', 'homeserver': f'http://homeserver:{port}'})
        with patch.object(self.hw_a, 'tailnet_addresses', return_value={'workstation': '100.1.1.1'}) as ask:
            self.assertEqual(a.httpd.panel.peers['workstation'], f'http://workstation:{port}')
            ask.assert_not_called()
            with patch.object(web, 'ADDRESS_SECS', 0.0):
                self.assertEqual(a.httpd.panel.peers, {'workstation': f'http://100.1.1.1:{port}', 'homeserver': f'http://homeserver:{port}'})

    def test_a_slow_address_lookup_does_not_eat_the_peer_wait(self):
        a = Server(self.hw_a)
        self.addCleanup(a.close)
        far = web.serve(self.hw_b, '127.0.0.2', a.port, peers={})
        threading.Thread(target=far.serve_forever, daemon=True).start()
        self.addCleanup(far.server_close)
        self.addCleanup(far.shutdown)

        def slow_lookup():
            time.sleep(web.PEER_TIMEOUT + 0.5)
            return {'workstation': '127.0.0.2'}
        proxy = {'http_proxy': 'http://127.0.0.1:9', 'HTTP_PROXY': 'http://127.0.0.1:9', 'no_proxy': '', 'NO_PROXY': ''}
        with patch.object(self.hw_a, 'tailnet_addresses', slow_lookup), \
                patch.dict(os.environ, proxy):
            code, data = a.call('GET', '/api/state?hours=2')
        self.assertEqual(code, 200)
        self.assertEqual(data['machines']['workstation']['host'], 'peerbox')
        self.assertIn('error', data['machines']['homeserver'])

        def slow_urls():
            time.sleep(self.hw_a.PEER_TIMEOUT + 0.5)
            return {'peerbox': f'http://127.0.0.1:{self.b.port}'}
        with patch.object(self.hw_a, 'peer_urls', slow_urls):
            self.assertEqual(self.hw_a.ask_peers(2)()['peerbox']['host'], 'peerbox')

    def test_broken_peers_give_the_error_shape(self):
        replies = {'garbage': b'hello\r\n\r\n',
                   'short': b'HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 100\r\n\r\n{',
                   'list': b'HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 3\r\n\r\n[1]',
                   'empty': b'HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 2\r\n\r\n{}',
                   'shortfail': b'HTTP/1.1 409 Conflict\r\nContent-Length: 100\r\n\r\n{',
                   'listfail': b'HTTP/1.1 409 Conflict\r\nContent-Length: 3\r\n\r\n[1]'}
        peers = {}
        for name, reply in replies.items():
            peer = FakePeer(reply)
            self.addCleanup(peer.close)
            peers[name] = peer.url
        a = Server(self.hw_a, peers=peers)
        self.addCleanup(a.close)
        code, data = a.call('GET', '/api/state')
        self.assertEqual(code, 200)
        for name in ('garbage', 'short', 'list', 'empty'):
            self.assertEqual(data['machines'][name], {'error': f'{name} gave a broken answer'}, name)
        for name, code, text in (('garbage', 502, 'gave a broken answer'), ('short', 502, 'gave a broken answer'),
                                 ('list', 502, 'gave a broken answer'), ('shortfail', 409, 'answered 409'),
                                 ('listfail', 409, 'answered 409')):
            self.assertEqual(a.call('POST', f'/api/machines/{name}/undo', {}), (code, {'error': f'{name} {text}'}), name)


class StandIn(unittest.TestCase):
    def setUp(self):
        self.fleet = standin.Fleet('calm')
        self.m = self.fleet.machines[0]

    def add(self, c):
        self.fleet.claims[self.m].append(c)
        return c['id']

    def raw(self, cid):
        return next(c for c in self.fleet.claims[self.m] if c['id'] == cid)

    def test_overdue_job_takes_amount_edits(self):
        cid = self.add(standin.claim('late', 'thread 1', start=-3, hours=1, job=True, cpu=2))
        self.assertEqual(self.fleet.write(self.m, 'change', {'id': cid, 'cpu': 1})[0], 200)
        self.assertEqual(self.raw(cid)['cpu'], 1.0)
        code, data = self.fleet.write(self.m, 'change', {'id': cid, 'secs': 3 * 3600 - 600})
        self.assertEqual((code, data['error']), (400, "a running job's end cannot be set before now"))

    def test_switch_kind_and_undo_with_at(self):
        cid = self.add(standin.claim('once', 'thread 1', start=2, hours=2, cpu=2))
        code, data = self.fleet.write(self.m, 'change', {'id': cid, 'daily': '03:00', 'secs': 3600})
        self.assertEqual((code, self.raw(cid)['daily']), (200, '03:00'))
        self.assertIn('was once ', self.fleet.changed_text(self.raw(cid)))
        first = data['undo']['at']
        code, data = self.fleet.write(self.m, 'change', {'id': cid, 'daily': None, 'start': time.time() + 600, 'secs': 600})
        self.assertNotIn('daily', self.raw(cid))
        self.assertEqual(self.fleet.write(self.m, 'undo', {'at': first})[0], 409)
        self.assertEqual(self.fleet.write(self.m, 'undo', {'at': data['undo']['at']})[0], 200)
        self.assertEqual(self.fleet.write(self.m, 'undo', {'at': first})[0], 200)
        self.assertNotIn('daily', self.raw(cid))
        jid = self.add(standin.claim('job', 'thread 1', start=-1, hours=2, job=True, cpu=2))
        self.assertEqual(self.fleet.write(self.m, 'change', {'id': jid, 'daily': '03:00'})[0], 400)


if __name__ == '__main__':
    unittest.main()
