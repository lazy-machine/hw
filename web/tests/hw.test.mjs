import {test} from 'node:test';
import assert from 'node:assert/strict';
import * as hw from '../static/hw.js';
import {driveLine, lineAmt, segments, rate, busyPct, pressureMarkup} from '../static/drives.js';

const {H, MIN, DAY, Q, COL} = hw;
const T0 = Date.UTC(2026, 11, 10, 17, 20) / 1000;

function state(over = {}) {
  return {
    host: 'box', now: T0, utc_offset: -10800, horizon: [T0, T0 + 72 * 3600], fits: 'x', total: {cpu: 16, ram: 32, gpu: 16},
    live: {load: 2, ram_free: 20, gpu_used: 4, gpu_agents: 3}, disk: {free: 100, keep_free: 40},
    presence: {user: 'sam', here: false}, runs: [], samples: [], undo: null,
    timeline: {
      cpu: [{start: T0, end: T0 + 72 * 3600, booked: 4, ceiling: 14, total: 16}],
      ram: [{start: T0, end: T0 + 72 * 3600, booked: 0, ceiling: 26, total: 32}],
      gpu: [{start: T0, end: T0 + 3600, booked: 0, ceiling: 13.5, total: 16}, {start: T0 + 3600, end: T0 + 3 * 3600, booked: 12, ceiling: 13.5, total: 16}, {start: T0 + 3 * 3600, end: T0 + 72 * 3600, booked: 0, ceiling: 13.5, total: 16}],
      disk: [{start: T0, end: T0 + 72 * 3600, booked: 0, ceiling: 60, total: 100}],
    },
    claims: [
      {id: 'aaaa0001', name: 'bench', owner: 'thread 0123456789abcdef', kind: 'booking', start: T0 + 3600, end: T0 + 3 * 3600, secs: 7200, cpu: 4, ram: 0, gpu: 12, disk: 0, note: 'n', changed_text: ''},
      {id: 'aaaa0002', name: 'ladder', owner: 'thread 7c1e', kind: 'booking', start: T0 - 3600, end: T0 + 9 * 3600, secs: 36000, cpu: 3, ram: 2, gpu: 0, disk: 0},
      {id: 'aaaa0003', name: 'ladder', owner: 'thread 7c1e', kind: 'job', start: T0 - 3000, end: T0 + 9 * 3600, secs: 36000 - 600, cpu: 3, ram: 2, gpu: 0, disk: 2,
        use: {cpu: 2.8, ram: 4.5, gpu: 0, written: .5}, over_ask: true, overdue: false},
      {id: 'aaaa0004', name: 'nightly', owner: 'thread 4f2a', kind: 'daily', daily: '00:00', start: T0 + 6.66 * 3600, end: 0, secs: 12 * 3600, cpu: 8, ram: 0, gpu: 0, disk: 0},
    ],
    ...over,
  };
}

test('times show in the machine zone', () => {
  const c = hw.clock(-10800), t = T0 * 1000;
  assert.equal(c.hm(t), '14:20');
  assert.equal(c.when(t + 10 * H, t), 'Fri 00:20');
  assert.equal(c.when(t + 2 * H, t), '16:20');
  assert.equal(c.span(t, t + 2 * H, t), '14:20–16:20');
  assert.equal(c.span(c.dayStart(t) + 20 * H, c.dayStart(t) + DAY, t), '20:00–24:00');
  assert.equal(c.date(t), 'Thu 10 Dec');
  assert.equal(c.dayStart(t), Date.UTC(2026, 11, 10, 3));
  assert.equal(hw.clock(3600).hm(t), '18:20');
});

test('amounts, lengths and ages', () => {
  assert.deepEqual([hw.n1(2), hw.n1(2.25), hw.n1(-0.04), hw.n1(126.4)], ['2', '2.3', '0', '126']);
  assert.deepEqual([hw.dur(45 * MIN), hw.dur(90 * MIN), hw.dur(50 * H)], ['45m', '1h30', '2d2h']);
  assert.deepEqual([hw.durIn(2 * H), hw.durIn(15 * MIN), hw.durIn(H + 5 * MIN)], ['2h', '15m', '1h5m']);
  assert.equal(hw.hmOff(19.5 * H), '19:30');
  assert.deepEqual([hw.ageText(5000), hw.ageText(130000), hw.ageText(2 * 3600e3)], ['5 s old', '2 min old', '2 h old']);
  assert.equal(hw.shortOwner('thread 0123456789abcdef'), '01234567');
  assert.equal(hw.shortOwner('sam'), 'sam');
});

test('one colour rule for booked totals', () => {
  assert.equal(hw.bookedColor(13.5, 13.5, 16), null);
  assert.equal(hw.bookedColor(13.54, 13.5, 16), null);
  assert.equal(hw.bookedColor(13.6, 13.5, 16).c.length, 7);
  assert.equal(hw.bookedColor(13.5 + 1e-9 + .06, 13.5, 16).k < .1, true);
  assert.equal(hw.bookedColor(16, 13.5, 16).c, COL.o);
  assert.equal(hw.bookedColor(16.04, 13.5, 16).c, COL.o);
  assert.equal(hw.bookedColor(16.1, 13.5, 16).c, COL.r);
  assert.equal(hw.bookedColor(14.75, 13.5, 16).c, hw.mix(COL.y, COL.o, .5));
  assert.equal(hw.bookedColor(1, 0, 0).c, COL.r);
  for (let i = 0; i < 200; i++) {
    const total = 1 + i % 17, ceil = total * (i % 5) / 5, booked = ceil + (i % 11) / 3;
    const v = hw.bookedColor(booked, ceil, total);
    if (booked <= total + hw.EPS && v) assert.notEqual(v.c, COL.r, `${booked} ${ceil} ${total}`);
    if (booked > total + hw.EPS) assert.equal(v.c, COL.r);
  }
});

test('measured use stays plain under 70 percent', () => {
  assert.equal(hw.useColor(.69), COL.fg);
  assert.equal(hw.useColor(.7), COL.y);
  assert.equal(hw.useColor(.89), COL.y);
  assert.equal(hw.useColor(.95), COL.o);
  assert.equal(hw.useColor(1), COL.r);
  assert.equal(hw.overAsk('gpu', 12.4, 12), false);
  assert.equal(hw.overAsk('gpu', 12.6, 12), true);
  assert.equal(hw.overAsk('ram', 4.5, 2), true);
  assert.equal(hw.overAsk('cores', 99, 1), false);
});

test('claims become lines, a job paired with its booking', () => {
  const m = hw.machine('box', state()), now = m.now;
  assert.equal(m.spec, '16 threads · 32 GB · 16 GB GPU');
  const ls = hw.buildLines(m, now), by = Object.fromEntries(ls.map(l => [l.name, l]));
  assert.equal(ls.length, 3);
  assert.equal(by.ladder.key, 'baaaa0002');
  assert.equal(by.ladder.state, 'run');
  assert.equal(by.ladder.job.use.ram, 4.5);
  assert.equal(by.bench.state, 'booked');
  assert.equal(by.nightly.b.win.daily, true);
  const iv = hw.ivsOfBooking(by.nightly.b, now, now + DAY);
  assert.equal(m.clk.hm(iv[0].s), '00:00');
  assert.equal(iv[0].e - iv[0].s, 12 * H);
  assert.equal(hw.lineAmt(by.ladder, 'disk'), 2);
  assert.deepEqual(hw.machine('x', {error: 'x did not answer'}), {id: 'x', error: 'x did not answer'});
});

test('desktop disk chart and pending edits exclude copies to another drive', async () => {
  const st = state();
  st.drives = {disk: st.disk, hdd1: {free: 300}, hdd2: {free: 200}};
  st.timeline.hdd1 = [{...st.timeline.disk[0], ceiling: 300, total: 300, booked: 44.5}];
  st.timeline.hdd2 = [{...st.timeline.disk[0], ceiling: 200, total: 200}];
  Object.assign(st.claims[2], {disk: 45, disk_path: '/srv/media/project', disk_mount: '/srv/media', disk_target: 'hdd1'});
  const s = hw.createStore({fetch: async () => ({ok: true, json: async () => ({now: T0, machines: {box: st}})})});
  await s.poll();
  const l = s.view.lines.find(l => l.name === 'ladder');
  assert.equal(l.job.diskTarget, 'hdd1');
  assert.equal(lineAmt(l, 'hdd1'), 45);
  assert.equal(lineAmt(l, 'hdd2'), 0);
  assert.equal(hw.lineAmt(l, 'disk'), 45);
  const home = driveLine(l, 'disk');
  assert.equal(home.b, l.b);
  assert.equal(home.job, null);
  const m = s.view.machines[0];
  const disk = segments(m, s.view.lines, 'disk', m.now, m.now + H, m.now);
  assert.ok(disk.every(seg => seg.items.length === 0));
  s.change('box', l.key, {[l.job.id]: {disk: 49}}, null);
  const tl = s.view.machines[0].driveTimelines;
  assert.equal(tl.disk[0].booked, 0);
  assert.equal(tl.hdd1[0].booked, 48.5);
  assert.equal(tl.hdd2[0].booked, 0);
  s.discard(l.key);
  const moved = {...l.b, diskTarget: 'hdd2', disk: 12};
  assert.deepEqual(hw.changeBody(l.b, moved), {id: l.b.id, disk_target: 'hdd2', disk: 12});
  s.change('box', l.key, {[l.b.id]: {diskTarget: 'hdd2', disk: 12}}, null);
  assert.equal(s.view.machines[0].driveTimelines.hdd2[0].booked, 12);
  s.discard(l.key);
});

test('a partial write only reduces the running job, keeping a larger booking intact', () => {
  const m = hw.machine('box', state());
  const l = hw.buildLines(m, m.now).find(l => l.job);
  l.b.disk = 10;
  m.driveTimelines = {disk: [{...m.tl.disk[0], booked: 10}]};
  const [seg] = segments(m, [l], 'disk', m.now, m.now + H, m.now);
  assert.equal(seg.items[0].v1, seg.tot);
  assert.equal(l.job.written, .5);
  assert.equal(l.job.disk, 2);
});

test('windows are laid out on the machine day', () => {
  const m = hw.machine('box', state()), now = m.now, ls = hw.buildLines(m, now);
  const sg = hw.segs(m, ls, 'gpu', now, now + 4 * H, now);
  const at = t => sg.find(s => s.a <= t && t < s.b);
  assert.equal(at(now + 30 * MIN).tot, 0);
  assert.equal(at(now + 90 * MIN).tot, 12);
  assert.equal(at(now + 90 * MIN).items.length, 1);
  assert.equal(at(now + 90 * MIN).items[0].l.name, 'bench');
  assert.equal(at(now + 3.5 * H).tot, 0);
  const ram = hw.segs(m, ls, 'ram', now, now + H, now);
  assert.equal(ram[0].items[0].x1, 4.5);
  assert.equal(hw.segs(m, ls, 'ram', now, now + H, now)[1].items[0].x1, 2);
});

test('the local estimate moves only the edited booking', () => {
  const m = hw.machine('box', state()), now = m.now;
  const was = m.claims[0], moved = hw.applyOverride(was, {f: {start: was.start + 3 * H, end: was.end + 3 * H}});
  const est = hw.estimateTimeline(m.tl.gpu, [{before: [was], after: [moved]}], 'gpu', now);
  const at = t => hw.segAt(est, t).booked;
  assert.equal(at(now + 30 * MIN), 0);
  assert.equal(at(now + 90 * MIN), 0);
  assert.equal(at(now + 2.5 * H), 0);
  assert.equal(at(now + 4.5 * H), 12);
  assert.equal(at(now + 6.5 * H), 0);
  assert.equal(hw.segAt(est, now + 4.5 * H).ceil, 13.5);
  const job = m.claims[2], bk = m.claims[1];
  const grown = hw.applyOverride(job, {f: {cores: 5}}), grownB = hw.applyOverride(bk, {f: {cores: 5}});
  const cpu = hw.estimateTimeline(m.tl.cores, [{before: [bk, job], after: [grownB, grown]}], 'cores', now);
  assert.equal(hw.segAt(cpu, now + H).booked, 6);
  const half = hw.estimateTimeline(m.tl.cores, [{before: [bk, job], after: [bk, grown]}], 'cores', now);
  assert.equal(hw.segAt(half, now + H).booked, 6);
  const less = hw.estimateTimeline(m.tl.cores, [{before: [bk, job], after: [hw.applyOverride(bk, {f: {cores: 1}}), job]}], 'cores', now);
  assert.equal(hw.segAt(less, now + H).booked, 4);
});

test('a change sends only what moved, in API units', () => {
  const m = hw.machine('box', state()), [b, , j, d] = m.claims;
  assert.equal(hw.changeBody(b, hw.applyOverride(b, {f: {}})), null);
  assert.deepEqual(hw.changeBody(b, hw.applyOverride(b, {f: {start: b.start + Q, end: b.end + Q}})), {id: b.id, start: T0 + 3600 + 900, secs: 7200});
  assert.deepEqual(hw.changeBody(b, hw.applyOverride(b, {f: {end: b.end + H}})), {id: b.id, secs: 10800});
  assert.deepEqual(hw.changeBody(b, hw.applyOverride(b, {f: {gpu: 12.5, cores: 4}})), {id: b.id, gpu: 12.5});
  assert.deepEqual(hw.changeBody(j, hw.applyOverride(j, {f: {end: j.end + H}})), {id: j.id, secs: 36000 - 600 + 3600});
  assert.deepEqual(hw.changeBody(d, hw.applyOverride(d, {f: {at: d.at - Q, len: d.len + Q}})), {id: d.id, daily: '23:45', secs: 12 * 3600 + 900});
});

function fakeServer() {
  const calls = [], undos = [];
  let st = state(), refuse = null, noState = false, n = 0;
  const reply = (code, body) => ({ok: code < 300, status: code, json: async () => body});
  const view = () => ({...st, undo: undos.length ? {what: undos.at(-1).what, at: undos.at(-1).at} : null});
  const apply = (c, b) => {
    const o = {...c};
    for (const k of ['cpu', 'ram', 'gpu', 'disk']) if (k in b) o[k] = b[k];
    if ('daily' in b && b.daily === null) { delete o.daily; o.kind = 'booking'; }
    else if ('daily' in b) Object.assign(o, {kind: 'daily', daily: b.daily});
    if ('start' in b) o.start = b.start;
    if ('secs' in b) o.secs = b.secs;
    o.end = o.start + o.secs;
    return o;
  };
  const fetch = async (url, init = {}) => {
    calls.push([url, init.body ? JSON.parse(init.body) : null]);
    if (url.startsWith('/api/state')) return reply(200, {now: T0, owner: 'sam', local: 'box', machines: {box: view(), other: {error: 'other did not answer'}}});
    const verb = url.split('?')[0].split('/').pop(), body = JSON.parse(init.body);
    const no = typeof refuse === 'function' ? refuse(verb, body) : refuse;
    if (no) return reply(400, {error: no});
    if (verb === 'undo') {
      const u = undos.at(-1);
      if (!u) return reply(409, {error: 'nothing to undo'});
      if ('at' in body && body.at !== u.at) return reply(409, {error: 'another change came after it here, so it was not undone'});
      undos.pop(); st = u.before;
      return reply(200, {ok: true, did: 'undid: ' + u.what, undo: null, state: noState ? null : view()});
    }
    const before = structuredClone(st);
    if (verb === 'change') st = {...st, claims: st.claims.map(c => c.id === body.id ? apply(c, body) : c)};
    if (verb === 'create') st = {...st, claims: [...st.claims, {id: 'new00001', name: 'sam-1', owner: 'sam', kind: 'booking', start: T0, end: T0 + 3600, secs: 3600, cpu: 1, ram: 0, gpu: 0, disk: 0}]};
    if (verb === 'drop') st = {...st, claims: st.claims.filter(c => c.id !== body.id)};
    const u = {before, what: verb, at: T0 + ++n / 1000};
    undos.push(u);
    return reply(200, {ok: true, did: verb === 'create' ? 'added sam-1' : verb, undo: {what: verb, at: u.at}, state: noState ? null : view()});
  };
  return {fetch, calls, refuse: t => { refuse = t; }, noState: v => { noState = v; }, claim: id => st.claims.find(c => c.id === id)};
}
const tick = ms => new Promise(r => setTimeout(r, ms));

test('store: an edit shows at once, goes out once, and undo reverts it', async () => {
  const srv = fakeServer(), s = hw.createStore({fetch: srv.fetch, delay: 5});
  await s.poll();
  const v = s.view;
  assert.equal(v.machines[1].error, 'other did not answer');
  const l = v.lines.find(l => l.name === 'bench');
  s.change('box', l.key, {[l.b.id]: {cores: 5}});
  s.change('box', l.key, {[l.b.id]: {cores: 6}});
  assert.equal(s.view.lines.find(x => x.key === l.key).b.cores, 6);
  await new Promise(r => setTimeout(r, 20));
  await s.flush();
  const posts = srv.calls.filter(c => c[0].includes('/change'));
  assert.equal(posts.length, 1);
  assert.deepEqual(posts[0][1], {id: l.b.id, cpu: 6});
  assert.equal(s.view.lines.find(x => x.key === l.key).b.cores, 6);
  await s.undo();
  assert.equal(s.view.lines.find(x => x.key === l.key).b.cores, 4);
});

test('store: a refused change snaps back and keeps the reason', async () => {
  const srv = fakeServer(), s = hw.createStore({fetch: srv.fetch, delay: 1});
  await s.poll();
  const l = s.view.lines.find(l => l.name === 'bench');
  srv.refuse('the booking would end before now; drop it instead');
  s.change('box', l.key, {[l.b.id]: {cores: 9}});
  assert.equal(s.view.lines.find(x => x.key === l.key).b.cores, 9);
  await new Promise(r => setTimeout(r, 10));
  await s.flush();
  assert.equal(s.view.lines.find(x => x.key === l.key).b.cores, 4);
  assert.deepEqual(s.view.refusal, {key: l.key, text: 'the booking would end before now; drop it instead'});
  s.clearRefusal();
  assert.equal(s.view.refusal, null);
});

test('store: a dead server leaves the numbers and ages the data', async () => {
  const srv = fakeServer();
  let down = false;
  const s = hw.createStore({fetch: async (...a) => { if (down) throw new Error('down'); return srv.fetch(...a); }});
  await s.poll();
  down = true;
  await s.poll();
  const v = s.view;
  assert.equal(v.stale, true);
  assert.equal(v.lines.length, 3);
  const r = await s.create('box', {secs: 3600, cpu: 1});
  assert.equal(r.error, 'no answer, check the booking');
  down = false;
  const ok = await s.create('box', {secs: 3600, cpu: 1});
  assert.equal(ok.key, 'bnew00001');
});

test('store: undo sends the time of its own change and is refused after a change from elsewhere', async () => {
  const srv = fakeServer(), s = hw.createStore({fetch: srv.fetch, delay: 1});
  await s.poll();
  const l = s.view.lines.find(l => l.name === 'ladder');
  s.change('box', l.key, {[l.b.id]: {cores: 5}, [l.job.id]: {cores: 5}});
  await tick(10); await s.flush();
  assert.deepEqual([srv.claim(l.b.id).cpu, srv.claim(l.job.id).cpu], [5, 5]);
  await srv.fetch('/api/machines/box/change?hours=1', {method: 'POST', body: JSON.stringify({id: 'aaaa0001', cpu: 1})});
  const r = await s.undo();
  assert.match(r.error, /another change/);
  assert.deepEqual([srv.claim(l.b.id).cpu, srv.claim(l.job.id).cpu, srv.claim('aaaa0001').cpu], [5, 5, 1]);
  const undos = srv.calls.filter(c => c[0].includes('/undo'));
  assert.equal(undos.length, 1);
  assert.equal(typeof undos[0][1].at, 'number');
});

test('store: undo of a paired edit reverts both writes', async () => {
  const srv = fakeServer(), s = hw.createStore({fetch: srv.fetch, delay: 1});
  await s.poll();
  const l = s.view.lines.find(l => l.name === 'ladder');
  s.change('box', l.key, {[l.b.id]: {cores: 5}, [l.job.id]: {cores: 5}});
  await tick(10); await s.flush();
  await s.undo();
  assert.deepEqual([srv.claim(l.b.id).cpu, srv.claim(l.job.id).cpu], [3, 3]);
  assert.equal(srv.calls.filter(c => c[0].includes('/undo')).length, 2);
});

test('store: a refused second write of an action undoes the first', async () => {
  const srv = fakeServer(), s = hw.createStore({fetch: srv.fetch, delay: 1});
  await s.poll();
  const l = s.view.lines.find(l => l.name === 'ladder');
  srv.refuse((verb, body) => verb === 'change' && body.id === l.job.id ? 'all amounts are zero' : null);
  s.change('box', l.key, {[l.b.id]: {cores: 0}, [l.job.id]: {cores: 0}});
  await tick(10); await s.flush();
  assert.deepEqual([srv.claim(l.b.id).cpu, srv.claim(l.job.id).cpu], [3, 3]);
  assert.equal(s.view.lines.find(x => x.key === l.key).b.cores, 3);
  assert.deepEqual(s.view.refusal, {key: l.key, text: 'all amounts are zero'});
  srv.refuse(null);
  assert.equal(s.canUndo, false);
});

test('store: a failed rollback says the earlier change stayed', async () => {
  const srv = fakeServer(), s = hw.createStore({fetch: srv.fetch, delay: 1});
  await s.poll();
  const l = s.view.lines.find(l => l.name === 'ladder');
  srv.refuse((verb, body) => verb === 'undo' ? 'another change came after it here, so it was not undone' : verb === 'change' && body.id === l.job.id ? 'all amounts are zero' : null);
  s.change('box', l.key, {[l.b.id]: {cores: 0}, [l.job.id]: {cores: 0}});
  await tick(10); await s.flush();
  assert.equal(srv.calls.filter(c => c[0].includes('/undo')).length, 1);
  assert.deepEqual(s.view.refusal, {key: l.key, text: 'all amounts are zero; the earlier change stayed'});
});

test('store: a lost reply to the rollback does not claim the earlier change stayed', async () => {
  const srv = fakeServer();
  const s = hw.createStore({delay: 1, fetch: async (url, init) => {
    const r = await srv.fetch(url, init);
    if (url.includes('/undo')) throw new Error('reset');
    return r;
  }});
  await s.poll();
  const l = s.view.lines.find(l => l.name === 'ladder');
  srv.refuse((verb, body) => verb === 'change' && body.id === l.job.id ? 'all amounts are zero' : null);
  s.change('box', l.key, {[l.b.id]: {cores: 0}, [l.job.id]: {cores: 0}});
  await tick(10); await s.flush();
  assert.deepEqual([srv.claim(l.b.id).cpu, srv.claim(l.job.id).cpu], [3, 3]);
  assert.deepEqual(s.view.refusal, {key: l.key, text: 'all amounts are zero; check the booking'});
});

test('store: a lost reply on the second write is not rolled back and polls at once', async () => {
  const srv = fakeServer();
  let lose = null;
  const s = hw.createStore({delay: 1, fetch: async (url, init) => {
    const r = await srv.fetch(url, init);
    if (lose && lose(url, init)) throw new Error('reset');
    return r;
  }});
  await s.poll();
  const l = s.view.lines.find(l => l.name === 'ladder');
  lose = (url, init) => url.includes('/change') && JSON.parse(init.body).id === l.job.id;
  const polls = () => srv.calls.filter(c => c[0].startsWith('/api/state')).length, p0 = polls();
  s.change('box', l.key, {[l.b.id]: {cores: 5}, [l.job.id]: {cores: 5}});
  await tick(10); await s.flush();
  assert.equal(srv.calls.filter(c => c[0].includes('/undo')).length, 0);
  assert.deepEqual(s.view.refusal, {key: l.key, text: 'no answer, check the booking'});
  await tick(5);
  assert.equal(polls(), p0 + 1);
  assert.deepEqual([srv.claim(l.b.id).cpu, srv.claim(l.job.id).cpu], [5, 5]);
});

test('store: a hung write times out as an unknown outcome', async () => {
  const srv = fakeServer();
  const s = hw.createStore({timeout: 30, fetch: (url, init) => url.startsWith('/api/state') ? srv.fetch(url, init) : new Promise(() => {})});
  await s.poll();
  const r = await s.create('box', {secs: 3600, cpu: 1});
  assert.equal(r.error, 'no answer, check the booking');
  assert.equal(s.busy, false);
});

test('store: a poll discarded during a write leaves the data ageing', async () => {
  const srv = fakeServer(), waiting = [];
  let hold = false;
  const s = hw.createStore({staleAfter: 20, fetch: (url, init) => {
    if (!hold || url.startsWith('/api/state')) return srv.fetch(url, init);
    return new Promise(r => waiting.push(() => r(srv.fetch(url, init))));
  }});
  await s.poll();
  hold = true;
  const w = s.create('box', {secs: 3600, cpu: 1});
  await tick(30);
  await s.poll();
  assert.equal(s.view.stale, true);
  waiting[0]();
  await w;
  await s.poll();
  assert.equal(s.view.stale, false);
});

test('store: a write answered without state counts as done and polls at once', async () => {
  const srv = fakeServer(), s = hw.createStore({fetch: srv.fetch, delay: 1});
  await s.poll();
  srv.noState(true);
  const polls = () => srv.calls.filter(c => c[0].startsWith('/api/state')).length, p0 = polls();
  const r = await s.create('box', {secs: 3600, cpu: 1});
  assert.equal(r.ok, true);
  assert.equal(r.key, null);
  await tick(5);
  assert.equal(polls(), p0 + 1);
  assert.ok(s.view.lines.some(l => l.name === 'sam-1'));
  assert.equal((await s.undo()).did, 'undid: create');
});

test('store: a hung poll times out, ages the data, and an older reply never wins', async () => {
  const srv = fakeServer();
  let mode = 'ok';
  const waiting = [];
  const s = hw.createStore({timeout: 40, staleAfter: 20, fetch: (url, init) => {
    if (!url.startsWith('/api/state') || mode === 'ok') return srv.fetch(url, init);
    return new Promise(r => waiting.push(r));
  }});
  await s.poll();
  assert.equal(s.view.stale, false);
  mode = 'hang';
  const hung = s.poll();
  await tick(30);
  assert.equal(s.view.stale, true);
  assert.ok(s.view.age >= 20);
  await hung;
  assert.equal(s.view.stale, true);
  assert.equal(s.view.lines.length, 3);
  const old = s.poll();
  mode = 'ok';
  await s.poll();
  waiting.at(-1)({ok: true, status: 200, json: async () => ({now: T0, owner: 'sam', local: 'box', machines: {box: state({claims: []})}})});
  await old;
  assert.equal(s.view.stale, false);
  assert.equal(s.view.lines.length, 3);
});

test('a booking switches between one-off and daily in one change', () => {
  const m = hw.machine('box', state()), [b, , , d] = m.claims;
  const daily = hw.applyOverride(b, {f: {kind: 'daily', at: 19 * H, len: 2 * H}});
  assert.equal(daily.win.daily, true);
  assert.deepEqual(hw.changeBody(b, daily), {id: b.id, daily: '19:00', secs: 7200});
  const late = hw.applyOverride(b, {f: {kind: 'daily', at: 13 * H - 15e3, len: 2 * H}});
  assert.deepEqual(hw.changeBody(b, late), {id: b.id, daily: '13:00', secs: 7200});
  assert.equal(hw.hmOff(24 * H - 15e3), '00:00');
  const once = hw.applyOverride(d, {f: {kind: 'booking', start: T0 * 1000 + H, end: T0 * 1000 + 3 * H}});
  assert.equal(once.win.daily, false);
  assert.deepEqual(hw.changeBody(d, once), {id: d.id, daily: null, start: T0 + 3600, secs: 7200});
});

test('typed windows and end times', () => {
  const m = hw.machine('box', state()), [b, , j, d] = m.claims, now = m.now, today = m.clk.dayStart(now);
  assert.equal(hw.parseEnd('23:45', j, m.clk, now), today + 23 * H + 45 * MIN);
  assert.equal(hw.parseEnd('9:00', j, m.clk, now), today + DAY + 9 * H);
  assert.equal(hw.parseEnd('fri 00:20', j, m.clk, now), today + DAY + 20 * MIN);
  assert.equal(hw.parseEnd('daily 3:00', j, m.clk, now), null);
  assert.deepEqual(hw.parseWhen('daily 0:00 12h', b, m.clk, now), {daily: true, at: 0, len: 12 * H});
  assert.deepEqual(hw.parseWhen('today 19:00 2h', d, m.clk, now), {daily: false, dated: true, s: today + 19 * H, e: today + 21 * H});
  assert.equal(hw.parseWhen('19:00 2h', d, m.clk, now).dated, false);
  assert.equal(hw.parseWhen('19:00 5m', b, m.clk, now), null);
});

test('the disk bar follows the shared booked colour', () => {
  assert.equal(hw.barColor('disk', 70, {tot: 70, ceil: 60, hard: 100}), hw.bookedColor(70, 60, 100).c);
  assert.notEqual(hw.barColor('disk', 70, {tot: 70, ceil: 60, hard: 100}), COL.r);
  assert.equal(hw.barColor('disk', 101, {tot: 101, ceil: 60, hard: 100}), COL.r);
  assert.equal(hw.barColor('disk', 50, {tot: 50, ceil: 60, hard: 100}), COL.fg);
  assert.equal(hw.barColor('ram', 31, {tot: 0, ceil: 26, hard: 32}), hw.useColor(31 / 32));
});

test('a job end lands on the minute typed even when the job started mid-second', () => {
  const st = state();
  st.claims[2] = {...st.claims[2], start: T0 - 3000.93};
  const m = hw.machine('box', st), j = m.claims[2], end = m.clk.dayStart(m.now) + 23 * H + 45 * MIN;
  const body = hw.changeBody(j, hw.applyOverride(j, {f: {end}}));
  assert.equal((T0 - 3000.93 + body.secs) * 1000, end);
});

test('I/O readings keep decimal places at idle and reserve both stall readings without data', () => {
  assert.deepEqual([0, .03, .1, 2, 23.5, 1234.5, null].map(rate), ['0.00', '0.03', '0.10', '2.00', '23.50', '1234.50', '–']);
  assert.deepEqual([0, .1, 100, null].map(busyPct), ['0.0%', '0.1%', '100.0%', '–']);
  const slots = p => pressureMarkup(p).replace(/<b>[^<]+<\/b>/g, '#');
  assert.equal(slots(), slots({some: 100, full: .01}));
  assert.equal(slots().match(/#/g).length, 2);
});
