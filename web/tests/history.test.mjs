import {test} from 'node:test';
import assert from 'node:assert/strict';
import {H, MIN, DAY} from '../static/hw.js';
import {series, closestSample, runWindow, reading, trace, chartMetrics} from '../static/history.js';

const m = {total: {cores: 16, ram: 32, gpu: 8}};

test('usage keeps zeroes, distinguishes missing readings and shows disk space free', () => {
  assert.equal(reading(m, 'cores', {load: 0}), 0);
  assert.equal(reading(m, 'ram', {ram_free: 2}), 30);
  assert.equal(reading(m, 'gpu', {gpu_used: 4}), 4);
  assert.equal(reading(m, 'disk', {disk_free: 27}), 27);
  for (const r of ['cores', 'ram', 'gpu', 'disk']) assert.equal(reading(m, r, {}), null);
});

test('gaps break the chart and never count towards averages', () => {
  const points = [{t: 0, load: 0}, {t: 11 * MIN, load: 4}, {t: 31 * MIN, load: 20},
    {t: 32 * MIN}, {t: 33 * MIN, load: 8}];
  const s = series(m, 'cores', points);
  assert.deepEqual(s.parts.map(p => p.length), [2, 1, 1]);
  assert.equal(s.avg, 8);
  assert.equal(s.peak, 20);
  assert.equal(s.max, 20);
  assert.equal(series(m, 'ram', points).avg, null);
  assert.equal(closestSample(points, 21 * MIN), null);
  assert.equal(closestSample(points, 7 * MIN), points[1]);
  assert.equal(closestSample([], 0), null);
  const svg = trace(s.parts, t => t / MIN, v => v, 0);
  assert.equal(svg.match(/<circle/g).length, 2);
  assert.doesNotMatch(svg, /NaN|Infinity/);
});

test('run windows fit short or long runs, stop at now and respect the API limit', () => {
  assert.deepEqual(runWindow({start: 0, end: 2 * H}, DAY), {width: 6 * H, end: 4 * H});
  assert.deepEqual(runWindow({start: 0, end: 12 * H}, 13 * H), {width: DAY, end: 13 * H});
  assert.deepEqual(runWindow({start: 0, end: 8 * DAY}, 10 * DAY), {width: 7 * DAY, end: 8 * DAY});
});

test('HDD history follows the mount and never borrows readings from another disk', () => {
  const box = {total: {}, drives: {hdd1: {mount: '/srv/media'}, hdd2: {mount: '/srv/downloads'}}};
  const points = [{t: 0, disk_free: 125}, {t: MIN, drive_free: {'/srv/downloads': 16, '/srv/media': 0}},
    {t: 2 * MIN, drive_free: {'/srv/downloads': 18}}];
  assert.equal(series(box, 'hdd1', points).avg, 0);
  assert.equal(series(box, 'hdd2', points).avg, 17);
  assert.equal(reading(box, 'hdd1', points[0]), null);
  assert.equal(reading(box, 'hdd1', points[2]), null);
});

test('busy time and pressure keep idle samples and leave older and missing drives blank', () => {
  const box = {total: {}, drives: {disk: {mount: 'home'}, hdd1: {mount: '/srv/media'}}};
  const points = [{t: 0}, {t: MIN, drive_io: {home: {busy_pct: 0}}, io_pressure: {some: 1, full: .5}},
    {t: 2 * MIN, drive_io: {'/srv/media': {busy_pct: 60}}}, {t: 3 * MIN, drive_io: {home: {busy_pct: 24}}}];
  const home = series(box, 'busy-disk', points);
  assert.equal(home.max, 100);
  assert.equal(home.avg, 12);
  assert.equal(home.parts.length, 2);
  assert.equal(series(box, 'busy-hdd1', points).avg, 60);
  assert.equal(series(box, 'pressure', points).avg, 1);
  assert.equal(reading(box, 'busy-hdd1', points[1]), null);
});

test('only the Disk I/O view includes pressure and device activity', () => {
  const box = {gpu: true, drives: {disk: {}, hdd1: {offline: true}}};
  assert.deepEqual(chartMetrics(box, false), ['cores', 'ram', 'gpu', 'disk', 'hdd1']);
  assert.deepEqual(chartMetrics(box, true), ['busy-disk', 'busy-hdd1', 'pressure']);
});
