import argparse
import importlib.machinery
import importlib.util
import json
import os
import shutil
from pathlib import Path
import subprocess
import sys
import tempfile
import time
import unittest
from unittest.mock import patch

SCRIPT = Path(__file__).with_name('hw')
os.environ['HW_PEERS'] = ''
os.environ['HW_CONFIG'] = str(SCRIPT.with_name('machines.example.json'))
loader = importlib.machinery.SourceFileLoader('hw', str(SCRIPT))
hw = importlib.util.module_from_spec(importlib.util.spec_from_loader('hw', loader))
loader.exec_module(hw)

NOW = 1_800_000_000.0
CAP = {'cpu': 14.0, 'ram': 25.0, 'gpu': 14.5}


def claim(name, start, hours, **ask):
    return {'id': name, 'name': name, 'owner': 'x', 'start': start, 'end': start + hours * 3600,
            'secs': hours * 3600, 'cpu': 0.0, 'ram': 0.0, 'gpu': 0.0, **ask}


def ask(**kw):
    return {'cpu': 0.0, 'ram': 0.0, 'gpu': 0.0, **kw}


class Logic(unittest.TestCase):
    def test_peers_are_reached_by_tailnet_address(self):
        status = {'Peer': {
            'a': {'HostName': 'arch-machine', 'DNSName': 'arch-machine-1.tail.ts.net.', 'Online': False,
                  'TailscaleIPs': ['100.1.1.1', 'fd7a::1']},
            'b': {'HostName': 'arch-machine', 'DNSName': 'arch-machine.tail.ts.net.', 'Online': True,
                  'TailscaleIPs': ['fd7a::2', '100.2.2.2']},
            'c': {'HostName': 'Galaxy A12', 'DNSName': 'galaxy-a12.tail.ts.net.', 'TailscaleIPs': ['100.3.3.3']},
            'd': {'HostName': 'nowhere', 'DNSName': 'nowhere.tail.ts.net.', 'TailscaleIPs': []}}}
        done = subprocess.CompletedProcess([], 0, stdout=json.dumps(status))
        with patch.object(hw.subprocess, 'run', return_value=done):
            found = hw.tailnet_addresses()
        self.assertEqual(found, {'arch-machine-1': '100.1.1.1', 'arch-machine': '100.2.2.2', 'galaxy-a12': '100.3.3.3',
                                 'galaxy a12': '100.3.3.3'})
        machines = {'arch-machine': {}, 'Galaxy-A12': {}, 'offline-box': {}, hw.HOST: {}}
        with patch.dict(os.environ), patch.object(hw, 'machines', return_value=machines), \
                patch.object(hw, 'tailnet_addresses', return_value=found):
            del os.environ['HW_PEERS']
            self.assertEqual(hw.peer_urls(), {'arch-machine': 'http://100.2.2.2:8470', 'Galaxy-A12': 'http://100.3.3.3:8470',
                                              'offline-box': 'http://offline-box:8470'})

    def test_without_tailscale_peers_keep_their_names(self):
        for failure in (FileNotFoundError(), subprocess.TimeoutExpired('tailscale', 2)):
            with patch.object(hw.subprocess, 'run', side_effect=failure):
                self.assertEqual(hw.tailnet_addresses(), {})
        for out in ('', 'not json', '[]', '{"Peer": null}', '{"Peer": {"node": null}}'):
            with patch.object(hw.subprocess, 'run', return_value=subprocess.CompletedProcess([], 1, stdout=out)):
                self.assertEqual(hw.tailnet_addresses(), {})

    def test_vram_counts_compute_queue_memory_once(self):
        drm = 'drm-pdev: gpu\ndrm-client-id: 1\ndrm-memory-vram: 176128 KiB'
        files = {'/proc/10/fdinfo/1': drm, '/proc/10/fdinfo/2': drm, '/proc/20/fdinfo/1': drm,
                 '/sys/class/kfd/kfd/proc/10/vram_57480': str(227 << 20),
                 '/proc/30/fdinfo/1': 'drm-pdev: gpu\ndrm-client-id: 2\ndrm-memory-vram: 1024 KiB'}
        with patch.object(hw.glob, 'glob', side_effect=lambda pattern: [f for f in files if f.startswith(pattern[:-1])]), \
                patch.object(hw, 'read', side_effect=files.get):
            for pids in ([10, 20, 30, 10], [30, 20, 10]):
                self.assertEqual(hw.vram(pids), 228 / 1024)
            files['/sys/class/kfd/kfd/proc/10/vram_57480'] = str(32 << 20)
            self.assertEqual(hw.vram([10]), 172 / 1024)
            files['/sys/class/kfd/kfd/proc/10/vram_57480'] = ''
            self.assertEqual(hw.vram([10]), 172 / 1024)

    def test_attached_trees_overlap_and_reused_pid(self):
        c = {'roots': {'10': 'old', '20': 'a', '30': 'b'}}
        with patch.object(hw, 'process_stamp', side_effect={10: 'new', 20: 'a', 30: 'b'}.get), \
                patch.object(hw, 'tree', side_effect={20: [20, 30], 30: [30, 40]}.get):
            self.assertEqual(hw.tracked_pids(c), {20, 30, 40})

    def test_run_counts_only_processes_outside_scope_as_extra(self):
        c = {'cgroup': '/run', 'pid': 10, 'roots': {'20': 'a'}}
        files = {f'{hw.CGROOT}/run/memory.stat': f'anon {hw.GIB}',
                 f'{hw.CGROOT}/run/cpu.stat': 'usage_usec 2000000',
                 '/proc/20/status': 'RssAnon: 1048576 kB',
                 '/proc/30/status': 'VmRSS: 2097152 kB\nRssAnon: 524288 kB\nRssShmem: 524288 kB\nRssFile: 1048576 kB'}
        with patch.object(hw, 'cgroup_pids', return_value=[10, 20]), patch.object(hw, 'started', return_value=NOW), \
                patch.object(hw, 'process_stamp', return_value='a'), patch.object(hw, 'tree', return_value=[20, 30]), \
                patch.object(hw, 'read', side_effect=lambda path: files.get(path, '')), patch.object(hw, 'vram', return_value=3) as gpu:
            self.assertEqual(hw.usage(c), dict(alive=True, since=NOW, ram=2, cpu_secs=2, gpu=3))
            gpu.assert_called_once_with({10, 20, 30})

    def test_run_without_scope_keeps_both_trees(self):
        c = {'pid': 10, 'pidstart': NOW, 'roots': {'20': 'a'}}
        with patch.object(hw, 'started', return_value=NOW) as start, patch.object(hw, 'process_stamp', return_value='a'), \
                patch.object(hw, 'tree', side_effect={10: [10, 11], 20: [20, 21]}.get):
            self.assertEqual(hw.tracked_pids(c), {10, 11, 20, 21})
            start.return_value = NOW + 100
            self.assertEqual(hw.tracked_pids(c), {20, 21})

    def test_unbooked_sibling_still_visible(self):
        with tempfile.TemporaryDirectory() as d, patch.object(hw, 'CGROOT', d):
            group = Path(d, 'user.slice', f'user-{os.getuid()}.slice', 'shared.scope')
            group.mkdir(parents=True)
            (group / 'cgroup.procs').write_text('10 20')
            with patch.object(hw, 'tracked_pids', return_value={10}), \
                    patch.object(hw, 'measure', return_value=dict(gpu=20, ram=0, cpu_secs=0, since=time.time())) as measure:
                self.assertEqual(hw.unbooked([{}])[0][0], 'shared.scope')
                measure.assert_called_once_with(pids={20})

    def test_duration(self):
        self.assertEqual(hw.duration('90m'), 5400)
        self.assertEqual(hw.duration('1h30m'), 5400)
        self.assertEqual(hw.duration('2d'), 172800)
        for bad in ('', '90', 'soon', '1h 30m'):
            with self.assertRaises(argparse.ArgumentTypeError):
                hw.duration(bad)

    def test_overlap_on_one_resource(self):
        held = [claim('train', NOW, 10, gpu=12.0, cpu=2.0)]
        hit = hw.conflicts(ask(gpu=13.0), NOW + 3600, NOW + 7200, held, CAP, NOW)
        self.assertEqual(list(hit), ['gpu'])
        self.assertEqual(hw.conflicts(ask(gpu=2.0), NOW, NOW + 3600, held, CAP, NOW), {})
        self.assertEqual(hw.conflicts(ask(cpu=12.0), NOW, NOW + 3600, held, CAP, NOW), {})
        self.assertEqual(hw.conflicts(ask(gpu=13.0), NOW + 11 * 3600, NOW + 12 * 3600, held, CAP, NOW), {})

    def test_later_booking_blocks_a_long_job(self):
        held = [claim('night', NOW + 4 * 3600, 2, gpu=13.0)]
        self.assertEqual(hw.conflicts(ask(gpu=8.0), NOW, NOW + 3 * 3600, held, CAP, NOW), {})
        t, holders = hw.conflicts(ask(gpu=8.0), NOW, NOW + 5 * 3600, held, CAP, NOW)['gpu']
        self.assertEqual(t, NOW + 4 * 3600)
        self.assertEqual(holders[0][1]['name'], 'night')

    def test_ask_above_machine(self):
        self.assertEqual(hw.conflicts(ask(gpu=20.0), NOW, NOW + 60, [], CAP, NOW)['gpu'][1], [])

    def test_daily_window_repeats(self):
        night = {**claim('bench', 0, 12, gpu=13.0), 'daily': '00:00'}
        midnight = hw.moment('00:00')
        for day in (0, 1, 5):
            lo = midnight + day * 86400 + 3600
            self.assertIn('gpu', hw.conflicts(ask(gpu=8.0), lo, lo + 3600, [night], CAP, NOW))
            lo += 12 * 3600
            self.assertEqual(hw.conflicts(ask(gpu=8.0), lo, lo + 3600, [night], CAP, NOW), {})

    def test_overdue_job_still_holds(self):
        late = {**claim('train', NOW - 7200, 1, gpu=12.0), 'job': True}
        self.assertIn('gpu', hw.conflicts(ask(gpu=8.0), NOW, NOW + 60, [late], CAP, NOW))

    def test_running_job_covers_its_own_booking(self):
        night = {**claim('bench', NOW - 3600, 12, gpu=7.0)}
        job = {**claim('bench', NOW - 3600, 12, gpu=7.0), 'job': True}
        self.assertEqual(hw.conflicts(ask(gpu=7.0), NOW, NOW + 60, [night, job], CAP, NOW), {})

    def test_first_slot_is_when_the_holder_ends(self):
        held = [claim('train', NOW, 10, gpu=12.0), claim('next', NOW + 10 * 3600, 2, gpu=10.0)]
        self.assertEqual(hw.first_slot(ask(gpu=13.0), NOW, 3600, held, CAP, NOW), NOW + 12 * 3600)
        self.assertEqual(hw.first_slot(ask(gpu=4.0), NOW, 3600, held, CAP, NOW), NOW + 10 * 3600)

    def test_more_is_bookable_while_the_user_is_away(self):
        start = hw.moment('00:00')

        def cap(t):
            away = (t - start) % 86400 < 6 * 3600
            return {**CAP, 'gpu': 14.0 if away else 12.0}

        self.assertEqual(hw.conflicts(ask(gpu=13.0), start, start + 5 * 3600, [], cap, NOW), {})
        t, holders = hw.conflicts(ask(gpu=13.0), start, start + 8 * 3600, [], cap, NOW)['gpu']
        self.assertEqual((t, holders), (start + 6 * 3600, []))
        self.assertEqual(hw.conflicts(ask(gpu=12.0), start, start + 8 * 3600, [], cap, NOW), {})
        self.assertEqual(hw.first_slot(ask(gpu=13.0), start + 7 * 3600, 3600, [], cap, NOW), start + 86400)

    def test_usual_hours(self):
        got = hw.slots(['mon-fri 18-24', 'sat 10-02'])
        self.assertIn((0, 18), got)
        self.assertIn((4, 23), got)
        self.assertNotIn((0, 17), got)
        self.assertNotIn((5, 9), got)
        self.assertIn((5, 23), got)
        self.assertIn((6, 1), got)
        self.assertNotIn((6, 2), got)
        self.assertEqual(len(hw.slots(['sun-mon 0-1'])), 2)
        with self.assertRaises(SystemExit):
            hw.slots(['weekdays 9 to 5'])
    def test_presence_is_live_for_an_hour_then_usual_hours(self):
        p = hw.Presence.__new__(hw.Presence)
        p.now, p.user, p.live = NOW, 'someone', False
        later = hw.datetime.fromtimestamp(NOW + 2 * 3600)
        p.slots = {(d, h) for d in range(7) for h in range(24)}
        self.assertFalse(p.online(NOW + 60))
        self.assertTrue(p.online(NOW + 2 * 3600))
        p.live, p.slots = True, set()
        self.assertTrue(p.online(NOW + 60))
        self.assertFalse(p.online(later.timestamp()))

    def test_subvolumes_sharing_free_space_count_as_one_drive(self):
        mounts = '1 0 0:31 /@ / rw\n2 1 0:31 /@home /home rw\n3 1 0:54 / /tmp rw'
        with patch.object(hw, 'read', return_value=mounts), patch.object(hw, 'device', side_effect=lambda p=None: p):
            self.assertEqual(hw.disk_mount('/var/tmp/output'), 'home')
            self.assertEqual(hw.disk_mount('/tmp/output'), '/tmp')

    def test_drive_only_booking_does_not_measure_the_shared_hdd_folder(self):
        root = '/srv/media/agents'
        slot = {'disk_path': root, 'disk': 45, '_left': 60}
        with patch.object(hw, 'profile', return_value={'disk': {'cold': [root]}}), patch.object(hw, 'history', return_value=[]):
            def run_folder(booked, given=None):
                a = argparse.Namespace(name='move', cpu=None, ram=None, gpu=None, disk=None, secs=None, disk_path=given)
                hw.fill(a, {**slot, 'disk_path': booked})
                self.assertEqual(a.disk, 45)
                return a.disk_path

            for cwd in (str(Path.home()), '/srv/media', root):
                with patch.object(os, 'getcwd', return_value=cwd), self.assertRaisesRegex(SystemExit, '--disk-path'):
                    run_folder(root)
            with patch.object(os, 'getcwd', return_value=root + '/project'):
                self.assertEqual(run_folder(root), root + '/project')
            self.assertEqual(run_folder(root, root + '/custom'), root + '/custom')
            self.assertEqual(run_folder(root + '/project'), root + '/project')

    def test_example_profile_routes_cold_files_to_its_own_hdd(self):
        with patch.object(hw, 'HOST', 'homeserver'):
            drives = hw.drive_states(hw.profile()['disk'])
            self.assertEqual({d['mount']: d['label'] for d in drives.values()},
                             {'home': 'SATA SSD', '/srv/cold': 'Cold HDD'})
            self.assertEqual(hw.disk_mount('/srv/cold/agents/project'), '/srv/cold')

    def test_io_follows_btrfs_source_to_whole_drive(self):
        mounts = '/dev/nvme0n1p2 /home btrfs rw 0 0\ntmpfs /tmp tmpfs rw 0 0\n/dev/sda1 /srv/media ext4 rw 0 0'
        drives = {'disk': {'mount': 'home'}, 'tmp': {'mount': '/tmp'}, 'hdd': {'mount': '/srv/media', 'offline': True}}
        with patch.object(hw, 'read', return_value=mounts), patch.object(Path, 'home', return_value=Path('/home/agent')), \
                patch.object(Path, 'resolve', autospec=True, side_effect=lambda p, **kw: Path('/sys/block/nvme0n1/nvme0n1p2') if kw else p), \
                patch.object(Path, 'exists', return_value=True), patch.object(os, 'stat') as stat:
            stat.return_value.st_rdev = os.makedev(259, 2)
            self.assertEqual(hw.io_devices(drives), {'home': Path('/sys/block/nvme0n1')})
            stat.assert_called_once_with('/dev/nvme0n1p2')

    def test_io_uses_elapsed_time_and_skips_missing_and_reset_counters(self):
        a, b = Path('/sys/block/a'), Path('/sys/block/b')
        with patch.object(hw, 'read', side_effect=lambda p: '1 2 100 4 5 6 200 8 9 300 11' if p.parent == a else 'broken'):
            self.assertEqual(hw.io_counters([a, b])[1], {a: (100, 200, 300)})
        self.assertEqual(hw.io_rates((100, 200, 300), (4196, 2248, 1300), 2),
                         {'read_mib_s': 1, 'write_mib_s': .5, 'busy_pct': 50})
        self.assertEqual(hw.io_rates((1, 2, 3), (1, 2, 1010), 1)['busy_pct'], 100)
        self.assertIsNone(hw.io_rates((1, 2, 3), (1, 1, 4), 1))
        self.assertIsNone(hw.io_rates(None, (1, 2, 3), 1))
        self.assertIsNone(hw.io_rates((1, 2, 3), (1, 2, 4), 0))

    def test_io_shared_interval_pressure_and_unavailable_drives(self):
        snapshots = [(10, {'a': (1, 2, 3), 'b': (0, 0, 0)}), (10.5, {'a': (1025, 2, 303), 'b': (0, 0, 0)}),
                     (13.5, {'a': (1025, 6146, 303)})]
        pressure = 'some avg10=12.20 avg60=0.1\nfull avg10=10.00 avg60=0.01'
        with patch.object(hw, '_last_io', (0, {})), patch.object(hw, 'io_devices', return_value={'home': 'a', '/media': 'b'}), \
                patch.object(hw, 'io_counters', side_effect=snapshots), patch.object(hw, 'read', side_effect=[pressure, '']), \
                patch.object(time, 'sleep') as wait:
            first, second = hw.disk_io({}), hw.disk_io({})
            wait.assert_called_once_with(.25)
        self.assertEqual(first['io_pressure'], {'some': 12.2, 'full': 10, 'high': True})
        self.assertEqual(first['drive_io']['home'], {'read_mib_s': 1, 'write_mib_s': 0, 'busy_pct': 60})
        self.assertEqual(first['drive_io']['/media']['busy_pct'], 0)
        self.assertEqual(second, {'drive_io': {'home': {'read_mib_s': 0, 'write_mib_s': 1, 'busy_pct': 0}}})

    def test_disk_promises_count_per_filesystem(self):
        if hw.device('/dev/shm') == hw.device():
            self.skipTest('one filesystem')
        now = time.time()
        home = {'id': '1', 'name': 'b', 'owner': 'o', 'disk': 8.0, 'disk_path': str(Path.home()), 'start': now - 60, 'end': now + 60}
        held = [{**home, 'id': '2', 'name': 'a', 'disk': 30.0, 'written': 10.0, 'disk_path': '/dev/shm/x'}, home,
                {**home, 'id': '3', 'job': True, 'disk': 5.0}]
        self.assertEqual(hw.promised(held), 8.0)
        self.assertEqual(hw.promised(held, '/dev/shm'), 20.0)
        later = {**home, 'start': now + 3600, 'end': now + 7200}
        self.assertEqual(hw.promised([later, held[2]]), 13.0)


class EndToEnd(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.env = {**os.environ, 'HW_DIR': self.temp.name, 'HW_HOST': 'testbox', 'HW_OWNER': 'tester'}

    def hw(self, *args, owner='tester'):
        return subprocess.run([sys.executable, str(SCRIPT), *args], env={**self.env, 'HW_OWNER': owner},
                              capture_output=True, text=True)

    def claims(self):
        return [json.loads(p.read_text()) for p in Path(self.temp.name, 'claims').glob('*.json')]

    def test_run_measures_and_later_runs_reuse_it(self):
        r = self.hw('run', 'job', '--cpu', '1', '--for', '1m', '--', sys.executable, '-c', 'import sys; print("hi"); sys.exit(3)')
        self.assertEqual(r.returncode, 3, r.stderr)
        self.assertEqual(r.stdout, 'hi\n')
        self.assertIn('exit 3', r.stderr)
        row = json.loads(Path(self.temp.name, 'history.jsonl').read_text())
        self.assertEqual((row['name'], row['exit'], row['asked']['cpu']), ('job', 3, 1.0))
        self.assertEqual(list(Path(self.temp.name, 'claims').glob('*.json')), [])
        r = self.hw('run', 'job', '--', 'true')
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertIn('from earlier runs of job', r.stderr)

    def test_attach_and_restart(self):
        def launch():
            child = subprocess.Popen([sys.executable, '-c', 'import sys; sys.stdin.read()'], stdin=subprocess.PIPE)
            self.addCleanup(child.communicate)
            return child

        client, server = launch(), launch()
        self.assertEqual(self.hw('book', 'play', '--cpu', '1', '--for', '1h', '--note', 'test').returncode, 0)
        original, = self.claims()
        attach = ('attach', 'play', '--pid', str(client.pid))
        self.assertNotEqual(self.hw(*attach, owner='other').returncode, 0)
        self.assertNotEqual(self.hw(*attach, '--pid', '-1').returncode, 0)
        self.assertEqual(self.claims(), [original])
        r = self.hw(*attach, '--pid', str(server.pid))
        self.assertEqual(r.returncode, 0, r.stderr)
        job, = json.loads(self.hw('status', '--json').stdout)['claims']
        self.assertEqual(job['kind'], 'job')
        self.assertGreater(job['use']['ram'], 0)
        self.assertEqual({k: job[k] for k in original}, original)
        server.communicate()
        self.assertIn('running  play', self.hw().stdout)
        replacement = launch()
        self.assertEqual(self.hw('attach', 'play', '--pid', str(replacement.pid)).returncode, 0)
        self.assertEqual(set(self.claims()[0]['roots']), {str(client.pid), str(replacement.pid)})
        client.communicate()
        self.assertIn('running  play', self.hw().stdout)
        replacement.communicate()
        self.assertEqual(self.hw().returncode, 0)
        self.assertEqual(self.claims(), [])

    def test_attach_to_run_with_remaining_reservation(self):
        server = subprocess.Popen(['cat'], stdin=subprocess.PIPE)
        self.addCleanup(server.communicate)
        self.assertEqual(self.hw('book', 'bench', '--cpu', '2', '--for', '1h').returncode, 0)
        slot, = self.claims()
        run = subprocess.Popen([sys.executable, str(SCRIPT), 'run', 'bench', '--cpu', '1', '--for', '1m',
                                '--disk-path', self.temp.name, '--', sys.executable, '-c',
                                'print("ready", flush=True); input()'], env=self.env,
                               stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
        self.addCleanup(run.communicate)
        self.assertEqual(run.stdout.readline().strip(), 'ready')
        result = self.hw('attach', 'bench', '--pid', str(server.pid))
        self.assertEqual(result.returncode, 0, result.stderr)
        job, = [c for c in self.claims() if c.get('job')]
        self.assertEqual(set(job['roots']), {str(server.pid)})
        self.assertTrue(hw.process_stamp(job['pid']))
        _, err = run.communicate('\n', timeout=15)
        self.assertEqual(run.returncode, 0, err)
        self.assertIn('running  bench', self.hw().stdout)
        server.communicate()
        self.hw()
        self.assertEqual(self.claims(), [slot])

    def test_first_run_needs_asks(self):
        r = self.hw('run', 'new', '--', 'true')
        self.assertNotEqual(r.returncode, 0)
        self.assertIn('no earlier run', r.stderr)

    def test_conflict_is_reported_not_started(self):
        marker = Path(self.temp.name, 'ran')
        self.assertEqual(self.hw('book', 'hold', '--cpu', '1', '--for', '1h', '--note', 'mine').returncode, 0)
        r = self.hw('run', 'big', '--cpu', str(os.cpu_count()), '--for', '10m', '--', 'touch', str(marker))
        self.assertEqual(r.returncode, 3, r.stdout + r.stderr)
        self.assertIn('hold holds 1', r.stdout)
        self.assertIn('tester "mine"', r.stdout)
        self.assertIn('first free slot', r.stdout)
        self.assertFalse(marker.exists())
        r = self.hw('run', 'big', '--cpu', str(os.cpu_count()), '--for', '10m', '--anyway', '--', 'touch', str(marker))
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
        self.assertTrue(marker.exists())

    def test_book_extend_done(self):
        self.assertEqual(self.hw('book', 'slot', '--cpu', '2', '--at', '03:00', '--for', '2h').returncode, 0)
        out = self.hw().stdout
        self.assertIn('booked   slot  2 cores', out)
        self.assertIn('extend', self.hw('help').stdout)
        self.assertEqual(self.hw('extend', 'slot', '--for', '3h').returncode, 0)
        self.assertEqual([c['end'] - c['start'] for c in self.claims()], [5 * 3600])
        self.assertEqual(self.hw('done', 'slot').returncode, 0)
        self.assertNotIn('slot', self.hw().stdout)

    def test_disk_is_checked_and_measured(self):
        work = Path(self.temp.name, 'work')
        work.mkdir()
        r = self.hw('run', 'huge', '--disk', '999999', '--for', '1m', '--', 'true')
        self.assertEqual(r.returncode, 3, r.stdout + r.stderr)
        self.assertIn('disk: asks 999999 GB', r.stdout)
        self.assertNotIn('first free slot', r.stdout)
        write = 'open("out.bin", "wb").write(bytes(64 << 20))'
        r = self.hw('run', 'writer', '--disk', '1', '--for', '1m', '--disk-path', str(work), '--',
                    sys.executable, '-c', f'import os; os.chdir({str(work)!r}); {write}')
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
        row = json.loads(Path(self.temp.name, 'history.jsonl').read_text().splitlines()[-1])
        self.assertAlmostEqual(row['disk'], 0.06, delta=0.02)

    def test_two_bookings_at_once_cannot_both_win(self):
        most = str(os.cpu_count() * 0.6)
        runs = [subprocess.Popen([sys.executable, str(SCRIPT), 'book', f'job{i}', '--cpu', most, '--for', '1h'],
                                 env=self.env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL) for i in range(6)]
        self.assertEqual(sorted(r.wait() for r in runs), [0, 3, 3, 3, 3, 3])

    def test_stop_signal_reaches_the_job_and_is_recorded(self):
        import signal
        ready = Path(self.temp.name, 'ready')
        code = f'import time, pathlib; pathlib.Path({str(ready)!r}).touch(); time.sleep(60)'
        run = subprocess.Popen([sys.executable, str(SCRIPT), 'run', 'sleeper', '--cpu', '1', '--for', '5m', '--',
                                sys.executable, '-c', code], env=self.env, stderr=subprocess.PIPE, text=True)
        for _ in range(100):
            if ready.exists():
                break
            time.sleep(0.1)
        self.assertIn('running  sleeper', self.hw().stdout)
        claim_file = next(Path(self.temp.name, 'claims').glob('*.json'))
        os.kill(json.loads(claim_file.read_text())['pid'], signal.SIGTERM)
        self.assertEqual(run.wait(timeout=20), 143)
        with run.stderr:
            self.assertIn('exit -15', run.stderr.read())
        self.assertNotIn('sleeper', self.hw().stdout)
        self.assertEqual(json.loads(Path(self.temp.name, 'history.jsonl').read_text())['name'], 'sleeper')

    def test_daily_booking_stays_and_covers_its_own_run(self):
        self.assertEqual(self.hw('book', 'nightly', '--cpu', str(os.cpu_count()), '--daily', '00:00', '--for', '24h').returncode, 0)
        self.assertEqual(self.hw('run', 'other', '--cpu', '1', '--for', '1m', '--', 'true').returncode, 3)
        self.assertEqual(self.hw('run', 'nightly', '--cpu', str(os.cpu_count()), '--for', '1m', '--', 'true').returncode, 0)
        self.assertIn('booked   nightly', self.hw().stdout)

    def test_same_name_from_another_owner_is_kept_and_counted(self):
        cores = str(os.cpu_count())
        self.assertEqual(self.hw('book', 'train', '--cpu', cores, '--at', '03:00', '--for', '2h', owner='other').returncode, 0)
        r = self.hw('run', 'train', '--cpu', '1', '--for', '1m', '--', 'true')
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
        self.assertEqual([c['owner'] for c in self.claims()], ['other'])
        r = self.hw('book', 'train', '--cpu', '1', '--at', '03:30', '--for', '1h')
        self.assertEqual(r.returncode, 3, r.stdout)
        self.assertIn('other', r.stdout)
        r = self.hw('done', 'train')
        self.assertNotEqual(r.returncode, 0)
        self.assertIn('belongs to other', r.stderr)
        self.assertEqual(self.hw('done', 'train', '--owner', 'other').returncode, 0)

    def test_daily_booking_is_checked_on_later_days(self):
        cores = str(os.cpu_count())
        later = hw.datetime.fromtimestamp(hw.moment('04:00') + 2 * 86400)
        self.assertEqual(self.hw('book', 'oneoff', '--cpu', cores, '--at', f'{later:%Y-%m-%d %H:%M}', '--for', '1h').returncode, 0)
        r = self.hw('book', 'nightly', '--cpu', '1', '--daily', '03:30', '--for', '2h', owner='other')
        self.assertEqual(r.returncode, 3, r.stdout)
        self.assertIn('oneoff holds', r.stdout)

    def test_extend_is_checked(self):
        cores = str(os.cpu_count())
        self.assertEqual(self.hw('book', 'first', '--cpu', cores, '--at', '03:00', '--for', '1h').returncode, 0)
        self.assertEqual(self.hw('book', 'second', '--cpu', cores, '--at', '04:00', '--for', '1h', owner='other').returncode, 0)
        r = self.hw('extend', 'first', '--for', '90m')
        self.assertEqual(r.returncode, 3, r.stdout)
        self.assertIn('second holds', r.stdout)
        self.assertEqual({c['name']: c['secs'] for c in self.claims()}['first'], 3600)
        self.assertNotIn('Book it', r.stdout)
        self.assertEqual(self.hw('extend', 'first', '--for', '90m', '--anyway').returncode, 0)
        self.assertEqual({c['name']: c['secs'] for c in self.claims()}['first'], 3600 + 5400)

    def test_refusal_names_the_window_that_is_in_the_way(self):
        cores = str(os.cpu_count())
        self.assertEqual(self.hw('book', 'night', '--cpu', cores, '--daily', '00:00', '--for', '24h', owner='other').returncode, 0)
        r = self.hw('run', 'wide', '--cpu', '2', '--for', '10m', '--', 'true')
        self.assertEqual(r.returncode, 3)
        line = next(l for l in r.stdout.splitlines() if 'night holds' in l)
        start, end = (hw.datetime.strptime(f'2026 {v}', '%Y %b %d %H:%M') for v in __import__('re').search(r'from (.{12}) until (.{12})', line).groups())
        self.assertLess(start, end)

    def test_settings_come_from_the_config_file(self):
        path = Path(self.temp.name) / 'machines.json'
        self.env['HW_CONFIG'] = str(path)
        self.assertEqual(self.hw().stderr, '')
        path.write_text('{"testbox": {"disk": {"label": "Scratch SSD"}}}')
        r = self.hw()
        self.assertIn('Scratch SSD', r.stdout)
        self.assertEqual(r.stderr, '')
        path.write_text('{"testbox": ')
        r = self.hw()
        self.assertEqual(r.returncode, 0)
        self.assertIn('not valid JSON', r.stderr)

    def test_unknown_host_is_said_once(self):
        self.assertIn("no settings for host 'testbox'", self.hw().stderr)

    def test_reused_cpu_ask_is_not_rounded_up_a_whole_core(self):
        row = {'name': 'spin', 'owner': 'tester', 'host': 'testbox', 'start': 0, 'secs': 600, 'exit': 0, 'cpu': 1.01,
               'ram': 0.2, 'gpu': 0, 'disk': 0, 'asked': {'cpu': 1, 'ram': 1, 'gpu': 0, 'disk': 0}, 'asked_secs': 600}
        Path(self.temp.name, 'history.jsonl').write_text(json.dumps(row) + '\n')
        self.assertIn('1 cores, 0.5 GB RAM for 15m', self.hw('run', 'spin', '--', 'true').stderr)

    def test_printed_slot_can_be_booked(self):
        import re
        import shlex
        cores = str(os.cpu_count())
        self.assertEqual(self.hw('book', 'hold', '--cpu', cores, '--for', '7m', owner='other').returncode, 0)
        r = self.hw('run', 'next', '--cpu', '2', '--for', '5m', '--', 'true')
        self.assertEqual(r.returncode, 3, r.stdout)
        command = re.search(r'Book it: hw (book .*?), then start', r.stdout).group(1)
        r = self.hw(*shlex.split(command))
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)

    def test_a_booked_slot_is_honoured_when_its_time_comes(self):
        cores = str(os.cpu_count())
        self.assertEqual(self.hw('book', 'mine', '--cpu', cores, '--for', '10m').returncode, 0)
        self.assertEqual(self.hw('run', 'theirs', '--cpu', '1', '--for', '1m', '--', 'true', owner='other').returncode, 3)
        r = self.hw('run', 'mine', '--', 'true')
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
        self.assertIn('from your booking of mine', r.stderr)
        self.assertEqual(self.claims(), [])

    def test_a_booking_fills_only_the_asks_left_out(self):
        self.assertEqual(self.hw('book', 'mine', '--cpu', '2', '--ram', '2', '--for', '10m').returncode, 0)
        r = self.hw('run', 'mine', '--cpu', '1', '--', 'true')
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
        self.assertIn('1 cores, 2 GB RAM', r.stderr)

    def test_a_small_run_does_not_shrink_its_booking_for_others(self):
        cores = os.cpu_count()
        self.assertEqual(self.hw('book', 'mine', '--cpu', str(cores), '--daily', '00:00', '--for', '24h').returncode, 0)
        ready = Path(self.temp.name, 'ready')
        run = subprocess.Popen([sys.executable, str(SCRIPT), 'run', 'mine', '--cpu', '1', '--for', '5m', '--', sys.executable, '-c',
                                f'import time, pathlib; pathlib.Path({str(ready)!r}).touch(); time.sleep(3)'],
                               env={**self.env, 'HW_OWNER': 'tester'}, stderr=subprocess.DEVNULL)
        for _ in range(100):
            if ready.exists():
                break
            time.sleep(0.1)
        r = self.hw('book', 'theirs', '--cpu', str(cores - 1), '--for', '2m', owner='other')
        run.wait()
        self.assertEqual(r.returncode, 3, r.stdout)

    def test_a_small_run_keeps_its_larger_booking(self):
        big = str(max(2, (os.cpu_count() or 2) - 1))
        self.assertEqual(self.hw('book', 'train', '--cpu', big, '--for', '2h').returncode, 0)
        self.assertEqual(self.hw('run', 'train', '--cpu', '1', '--for', '30m', '--', 'true').returncode, 0)
        self.assertEqual([c['cpu'] for c in self.claims()], [float(big)])
        self.assertEqual(self.hw('book', 'other', '--cpu', big, '--for', '1h', owner='someone').returncode, 3)
        self.assertIn('from your booking of train', self.hw('run', 'train', '--', 'true').stderr)
        self.assertEqual(self.claims(), [])

    def test_a_move_only_books_the_destination_disk(self):
        if hw.device('/dev/shm') == hw.device():
            self.skipTest('one filesystem')
        with tempfile.TemporaryDirectory(dir='/dev/shm') as dest, tempfile.TemporaryDirectory(dir=Path.home()) as source:
            args = ('--disk', '0.01', '--disk-path', dest, '--for', '1m')
            booked = self.hw('book', 'move', *args)
            self.assertEqual(booked.returncode, 0, booked.stdout + booked.stderr)
            self.assertIn('on /dev/shm', booked.stdout)
            state = json.loads(self.hw('status', '--json').stdout)
            self.assertEqual(state['claims'][0]['disk_mount'], '/dev/shm')
            self.assertEqual(state['disk']['promised'], 0)
            self.assertTrue(all(s['booked'] == 0 for s in state['timeline']['disk']))
            self.assertIn('on /dev/shm', self.hw().stdout)
            other = self.hw('run', 'move', '--disk', '0.02', '--disk-path', source, '--for', '2m', '--', 'true')
            self.assertEqual(other.returncode, 0, other.stdout + other.stderr)
            self.assertEqual([c['disk_path'] for c in self.claims()], [dest])
            run = self.hw('run', 'move', *args, '--', 'true')
            self.assertEqual(run.returncode, 0, run.stdout + run.stderr)
            self.assertEqual(self.claims(), [])
            self.assertIn('on /dev/shm', self.hw('log', 'move').stdout)
            self.assertEqual(json.loads(self.hw('status', '--json').stdout)['runs'][-1]['disk_mount'], '/dev/shm')

    def test_disk_guidance(self):
        for verb in ('run', 'book'):
            out = self.hw(verb, '--help').stdout
            self.assertIn('receiving drive', out)
            self.assertIn('Exclude space freed', out)

    def test_a_run_with_less_disk_keeps_its_booking(self):
        self.assertEqual(self.hw('book', 'd', '--cpu', '1', '--disk', '0.2', '--disk-path', self.temp.name, '--for', '1h').returncode, 0)
        self.assertEqual(self.hw('run', 'd', '--disk', '0.1', '--', 'true').returncode, 0)
        self.assertEqual([c['disk'] for c in self.claims()], [0.2])

    def test_a_run_does_not_count_its_own_disk_booking_against_itself(self):
        room = int(shutil.disk_usage(self.temp.name).free / 2**30 * 2 / 3)
        if room < 1:
            self.skipTest('no room on the temp disk')
        self.assertEqual(self.hw('book', 'd', '--cpu', '1', '--disk', str(room), '--disk-path', self.temp.name, '--for', '1h').returncode, 0)
        r = self.hw('run', 'd', '--cpu', '2', '--', 'true')
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)

    def test_a_daily_booking_is_a_day_at_most(self):
        self.assertIn('24h at most', self.hw('book', 'long', '--cpu', '1', '--daily', '03:00', '--for', '25h').stderr)
        self.assertEqual(self.hw('book', 'long', '--cpu', '1', '--daily', '03:00', '--for', '23h').returncode, 0)
        self.assertIn('24h at most', self.hw('extend', 'long', '--for', '2h').stderr)
        self.assertEqual([c['secs'] for c in self.claims()], [82800])

    def test_a_disk_booking_remembers_the_folder_it_was_made_in(self):
        self.assertEqual(self.hw('book', 'w', '--disk', '1', '--for', '10m').returncode, 0)
        self.assertEqual([c['disk_path'] for c in self.claims()], [os.getcwd()])

    def test_a_second_run_inside_one_booking_is_checked(self):
        cores = os.cpu_count() or 2
        if cores < 4:
            self.skipTest('needs four cores')
        mine = str(cores // 2)
        self.assertEqual(self.hw('book', 'train', '--cpu', mine, '--for', '1h').returncode, 0)
        self.assertEqual(self.hw('book', 'theirs', '--cpu', str(cores - cores // 2), '--for', '1h', owner='someone').returncode, 0)
        first = self.hw('run', 'train', '--for', '10m', '--bg', '--', 'sleep', '3')
        self.assertEqual(first.returncode, 0, first.stdout + first.stderr)
        second = self.hw('run', 'train', '--for', '10m', '--', 'true')
        self.assertEqual(second.returncode, 3, second.stdout + second.stderr)
        self.assertIn('theirs holds', second.stdout)
        time.sleep(4)

    def test_a_run_counts_its_own_later_disk_booking(self):
        room = shutil.disk_usage(self.temp.name).free / 2**30
        if room < 1:
            self.skipTest('no room on the temp disk')
        ask = str(round(room * 0.6, 2))
        later = time.strftime('%Y-%m-%d %H:%M', time.localtime(time.time() + 3 * 3600))
        self.assertEqual(self.hw('book', 'd', '--disk', ask, '--disk-path', self.temp.name, '--at', later, '--for', '1h').returncode, 0)
        r = self.hw('run', 'd', '--disk', ask, '--disk-path', self.temp.name, '--for', '10m', '--', 'true')
        self.assertEqual(r.returncode, 3, r.stdout + r.stderr)

    def test_daily_booking_is_checked_in_the_window_running_now(self):
        cores = str(os.cpu_count())
        self.assertEqual(self.hw('book', 'hold', '--cpu', cores, '--for', '30m').returncode, 0)
        started = hw.datetime.now() - hw.timedelta(minutes=5)
        r = self.hw('book', 'daily', '--cpu', '2', '--daily', f'{started:%H:%M}', '--for', '1h', owner='other')
        self.assertEqual(r.returncode, 3, r.stdout)

    def test_extend_of_a_running_job_leaves_its_daily_booking_alone(self):
        self.assertEqual(self.hw('book', 'nightly', '--cpu', '1', '--daily', '00:00', '--for', '24h').returncode, 0)
        ready = Path(self.temp.name, 'ready')
        run = subprocess.Popen([sys.executable, str(SCRIPT), 'run', 'nightly', '--for', '5m', '--', sys.executable, '-c',
                                f'import time, pathlib; pathlib.Path({str(ready)!r}).touch(); time.sleep(3)'],
                               env={**self.env, 'HW_OWNER': 'tester'}, stderr=subprocess.DEVNULL)
        for _ in range(100):
            if ready.exists():
                break
            time.sleep(0.1)
        r = self.hw('extend', 'nightly', '--for', '1h')
        run.wait()
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
        self.assertEqual([c['secs'] for c in self.claims() if c.get('daily')], [86400])

    def test_daily_extend_ignores_holds_outside_its_new_tail(self):
        cores = str(os.cpu_count())
        far = hw.datetime.now() + hw.timedelta(hours=6)
        self.assertEqual(self.hw('book', 'daily', '--cpu', cores, '--daily', f'{far:%H:%M}', '--for', '1h').returncode, 0)
        self.assertEqual(self.hw('book', 'hold', '--cpu', cores, '--for', '30m', owner='other').returncode, 0)
        r = self.hw('extend', 'daily', '--for', '1h')
        self.assertEqual(r.returncode, 0, r.stdout)

    def test_file_cache_is_not_counted_as_memory(self):
        big = Path(self.temp.name, 'big.bin')
        big.write_bytes(bytes(300 << 20))
        code = f'import time; open({str(big)!r}, "rb").read(1); d = open({str(big)!r}, "rb"); [d.read(1 << 20) for _ in range(300)]; time.sleep(2.5)'
        r = self.hw('run', 'reader', '--ram', '1', '--for', '1m', '--', sys.executable, '-c', code)
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertLess(json.loads(Path(self.temp.name, 'history.jsonl').read_text())['ram'], 0.15)

    def test_missing_command_books_nothing(self):
        for flags in ([], ['--bg']):
            r = self.hw('run', 'ghost', '--cpu', '1', '--for', '1m', *flags, '--', 'no-such-command-here')
            self.assertEqual(r.returncode, 127)
            self.assertIn('command not found', r.stderr)
        self.assertEqual(self.claims(), [])

    def test_failed_run_does_not_shrink_the_next_ask(self):
        self.assertEqual(self.hw('run', 'job', '--cpu', '3', '--ram', '2', '--for', '30m', '--', 'false').returncode, 1)
        r = self.hw('run', 'job', '--', 'true')
        self.assertIn('3 cores, 2 GB RAM for 30m', r.stderr)

    def test_a_run_that_ends_at_once_does_not_shrink_the_next_ask(self):
        self.assertEqual(self.hw('run', 'job', '--cpu', '3', '--ram', '2', '--for', '30m', '--', 'true').returncode, 0)
        self.assertIn('3 cores, 2 GB RAM for 30m', self.hw('run', 'job', '--', 'true').stderr)

    def test_bad_amounts_are_refused(self):
        for bad in ('-4', 'nan', 'inf', 'lots'):
            r = self.hw('book', 'x', '--cpu', bad, '--for', '1h')
            self.assertEqual(r.returncode, 2, bad)
        self.assertEqual(self.claims(), [])

    @unittest.skipUnless(shutil.which('systemd-run'), 'needs a user service manager')
    def test_booking_stays_while_a_started_process_still_runs(self):
        r = self.hw('run', 'launcher', '--cpu', '1', '--for', '5m', '--', 'sh', '-c', 'sleep 4 >/dev/null 2>&1 & exit 0')
        self.assertEqual(r.returncode, 0, r.stderr)
        if 'still run' not in r.stderr:
            self.skipTest('no user service manager to track the job')
        self.assertIn('running  launcher', self.hw().stdout)
        time.sleep(5)
        self.assertNotIn('launcher', self.hw().stdout)

    def test_dead_job_is_dropped(self):
        claims = Path(self.temp.name, 'claims')
        claims.mkdir()
        dead = {**claim('ghost', time.time(), 1, cpu=4.0), 'job': True, 'pid': 2**22 - 3, 'pidstart': 1.0}
        (claims / 'ghost.json').write_text(json.dumps(dead))
        self.assertNotIn('ghost', self.hw().stdout)
        self.assertFalse((claims / 'ghost.json').exists())


if __name__ == '__main__':
    unittest.main()
