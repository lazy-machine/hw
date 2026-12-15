export const MIN = 6e4, Q = 15 * MIN, H = 60 * MIN, DAY = 24 * H;
export const RES = ['cores', 'ram', 'gpu', 'disk'];
export const KEY = {cores: 'cpu', ram: 'ram', gpu: 'gpu', disk: 'disk'};
export const RI = KEY;
export const RN = {cores: 'Cores', ram: 'RAM', gpu: 'GPU', disk: 'disk'};
export const RSTEP = {cores: 1, ram: .5, gpu: .5, disk: 1};
export const WD = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
export const WDC = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const COL = {fg: '#EBEBEB', hi: '#F0F0F0', dim: '#828287', guide: '#5A5A64', y: '#FFE128', o: '#FF8C00', r: '#FF3232', acc: '#8CAAFF', sel: '#2D3042'};
export const NARROW = '(max-width: 699.98px)';
export const HOURS = 168;
export const EPS = .05;

export const pad2 = n => String(n).padStart(2, '0');
export const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
export const lerp = (a, b, k) => a + (b - a) * k;
export const n1 = v => { const r = Math.round(v * 10) / 10; return Math.abs(r) >= 100 ? String(Math.round(r)) : (Number.isInteger(r) ? String(r) : r.toFixed(1)); };
export const esc = s => String(s).replace(/[&<>"]/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;'}[c]));
export function mix(c0, c1, k) {
  const p = c => [1, 3, 5].map(j => parseInt(c.slice(j, j + 2), 16));
  const a = p(c0), b = p(c1);
  return '#' + a.map((x, j) => pad2(Math.round(lerp(x, b[j], clamp(k, 0, 1))).toString(16))).join('').toUpperCase();
}

export function clock(offSec = 0) {
  const off = offSec * 1000, d = t => new Date(t + off);
  const dayStart = t => Math.floor((t + off) / DAY) * DAY - off;
  const hm = t => { const x = d(t); return pad2(x.getUTCHours()) + ':' + pad2(x.getUTCMinutes()); };
  const wday = t => d(t).getUTCDay();
  const when = (t, now) => dayStart(t) === dayStart(now) ? hm(t) : WDC[wday(t)] + ' ' + hm(t);
  const span = (s, e, now) => e - dayStart(s) === DAY ? when(s, now) + '–24:00' : when(s, now) + '–' + (dayStart(s) === dayStart(e) ? hm(e) : when(e, now));
  const date = t => { const x = d(t); return `${WDC[x.getUTCDay()]} ${pad2(x.getUTCDate())} ${MON[x.getUTCMonth()]}`; };
  const iso = t => d(t).toISOString().slice(0, 10);
  const hours = t => d(t).getUTCHours();
  return {off, dayStart, hm, wday, when, span, date, iso, hours};
}
export function dur(ms) {
  const mm = Math.max(0, Math.round(ms / MIN)), h = Math.floor(mm / 60), m = mm % 60;
  if (h === 0) return m + 'm';
  if (h < 48) return m ? h + 'h' + pad2(m) : h + 'h';
  return Math.floor(h / 24) + 'd' + (h % 24 ? h % 24 + 'h' : '');
}
export const durIn = ms => { const mm = Math.round(ms / MIN), h = Math.floor(mm / 60), m = mm % 60; return (h ? h + 'h' : '') + (m || !h ? m + 'm' : ''); };
export const hmOff = o => { const mm = Math.round(o / MIN); return pad2(Math.floor(mm / 60) % 24) + ':' + pad2(mm % 60); };
export const hm2ms = s => { const [a, b] = s.split(':').map(Number); return (a * 60 + b) * MIN; };
export function ageText(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  return s < 60 ? `${s} s old` : s < 3600 ? `${Math.floor(s / 60)} min old` : `${Math.floor(s / 3600)} h old`;
}
export const shortOwner = o => String(o || '').startsWith('thread ') ? o.slice(7, 15) : String(o || '');

export function bookedColor(booked, ceiling, total) {
  if (!(booked > ceiling + EPS)) return null;
  if (booked > total + EPS) return {c: COL.r, k: 2};
  const room = total - ceiling, k = room > 0 ? clamp((booked - ceiling) / room, 0, 1) : 1;
  return {c: mix(COL.y, COL.o, k), k};
}
export const useColor = f => f < .7 ? COL.fg : f < .9 ? COL.y : f < .95 ? mix(COL.y, COL.o, (f - .9) / .05) : mix(COL.o, COL.r, (f - .95) / .05);
export const barColor = (r, use, s) => r === 'disk' ? (bookedColor(s.tot, s.ceil, s.hard) || {c: COL.fg}).c : useColor(s.hard > 0 ? use / s.hard : 0);
export const overAsk = (r, use, asked) => r === 'gpu' ? use > asked + .5 : r === 'ram' ? use > asked * 1.2 + 1 : false;

export const ICONS = `<svg width="0" height="0" style="position:absolute" aria-hidden="true"><defs>
<symbol id="i-cpu" viewBox="0 0 14 14"><rect x="3.5" y="3.5" width="7" height="7"/><path d="M5.5 1.5v2M8.5 1.5v2M5.5 10.5v2M8.5 10.5v2M1.5 5.5h2M1.5 8.5h2M10.5 5.5h2M10.5 8.5h2"/></symbol>
<symbol id="i-ram" viewBox="0 0 14 14"><rect x="1" y="3.5" width="12" height="5.5"/><path d="M3.5 9v2.5M6 9v2.5M8.5 9v2.5M11 9v2.5"/></symbol>
<symbol id="i-gpu" viewBox="0 0 14 14"><rect x="1" y="3" width="12" height="7.5"/><circle cx="5.5" cy="6.75" r="2"/><path d="M10 5v3.5M3 12.5h5"/></symbol>
<symbol id="i-disk" viewBox="0 0 14 14"><ellipse cx="7" cy="3.75" rx="5" ry="1.9"/><path d="M2 3.75v6.5c0 1.05 2.25 1.9 5 1.9s5-.85 5-1.9v-6.5M2 7c0 1.05 2.25 1.9 5 1.9S12 8.05 12 7"/></symbol>
<symbol id="i-you" viewBox="0 0 14 14"><circle cx="7" cy="4.5" r="2.4"/><path d="M2.5 12.5c0-2.6 2-4.2 4.5-4.2s4.5 1.6 4.5 4.2"/></symbol>
<symbol id="i-agent" viewBox="0 0 14 14"><rect x="2.5" y="4.5" width="9" height="7.5"/><path d="M7 2v2.5M5.25 7.5v1.5M8.75 7.5v1.5"/></symbol>
<symbol id="i-run" viewBox="0 0 14 14"><path d="M4.5 2.75L11 7l-6.5 4.25z"/></symbol>
<symbol id="i-booked" viewBox="0 0 14 14"><circle cx="7" cy="7" r="3.75"/></symbol>
<symbol id="i-hold" viewBox="0 0 14 14"><circle cx="7" cy="7" r="3.75"/><path d="M7 7h.01"/><circle cx="7" cy="7" r=".9"/></symbol>
<symbol id="i-daily" viewBox="0 0 14 14"><path d="M11.6 7.6A4.7 4.7 0 1 1 10.2 3.5"/><path d="M10.7 1.2v2.6H8.1"/></symbol>
<symbol id="i-ok" viewBox="0 0 14 14"><path d="M3 7.5l2.75 2.75L11.25 4.5"/></symbol>
<symbol id="i-fail" viewBox="0 0 14 14"><path d="M4 4l6 6M10 4l-6 6"/></symbol>
<symbol id="i-over" viewBox="0 0 14 14"><path d="M1 6.5h3.5M9.5 6.5H13"/><rect x="4.5" y="2.5" width="5" height="9.5"/></symbol>
<symbol id="i-up" viewBox="0 0 14 14"><path d="M2.5 12.5h9M7 10V2.5M4.25 5.25L7 2.5l2.75 2.75"/></symbol>
<symbol id="i-late" viewBox="0 0 14 14"><circle cx="7" cy="7" r="5.25"/><path d="M7 4v3.25h2.5"/></symbol>
<symbol id="i-machine" viewBox="0 0 14 14"><rect x="1.5" y="2.5" width="11" height="7.5"/><path d="M4.5 12.5h5M7 10v2.5"/></symbol>
<symbol id="i-drop" viewBox="0 0 14 14"><path d="M2.5 4h9M5.5 4V2.5h3V4M3.5 4l.75 8h5.5l.75-8"/></symbol>
<symbol id="i-undo" viewBox="0 0 14 14"><path d="M5 2.75L2.25 5.5 5 8.25"/><path d="M2.25 5.5h6.25a3 3 0 0 1 0 6H6"/></symbol>
<symbol id="i-new" viewBox="0 0 14 14"><path d="M7 2.5v9M2.5 7h9"/></symbol>
<symbol id="i-note" viewBox="0 0 14 14"><path d="M2.5 4h9M2.5 7h9M2.5 10h5.5"/></symbol>
<symbol id="i-prev" viewBox="0 0 14 14"><path d="m8.75 2.5-4.5 4.5 4.5 4.5"/></symbol>
<symbol id="i-next" viewBox="0 0 14 14"><path d="M5.25 2.5 9.75 7l-4.5 4.5"/></symbol>
<symbol id="i-find" viewBox="0 0 14 14"><circle cx="6" cy="6" r="4"/><path d="m9 9 3.5 3.5"/></symbol>
<pattern id="pOnce" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="6" height="6" fill="#0F0F12"/><line x1=".5" y1="0" x2=".5" y2="6" stroke="#46464E" stroke-width="1.2"/></pattern>
<pattern id="pDaily" width="4" height="4" patternUnits="userSpaceOnUse"><rect width="4" height="4" fill="#0F0F12"/><line x1="0" y1=".5" x2="4" y2=".5" stroke="#46464E" stroke-width="1"/></pattern>
<pattern id="pYou" width="5" height="5" patternUnits="userSpaceOnUse"><rect width="5" height="5" fill="#141418"/><circle cx="2.5" cy="2.5" r=".85" fill="#9A9AA2"/></pattern>
<pattern id="pEx" width="4" height="4" patternUnits="userSpaceOnUse" patternTransform="rotate(-45)"><rect width="4" height="4" fill="#000"/><line x1=".5" y1="0" x2=".5" y2="4" stroke="#FFE128" stroke-width="1"/></pattern>
<pattern id="sampleFill" width="4" height="4" patternUnits="userSpaceOnUse" patternTransform="rotate(40)"><path d="M0 0v4" stroke="#808087" stroke-width="1.4"/></pattern>
</defs></svg>`;
export const ic = (id, cls = '', style = '') => `<svg class="i ${cls}"${style ? ` style="${style}"` : ''} aria-hidden="true"><use href="#i-${id}"/></svg>`;

function claimIn(c, clk) {
  const s = x => x * 1000, out = {
    id: c.id, name: c.name, owner: c.owner, note: c.note || '', kind: c.kind, changed: c.changed_text || '',
    diskTarget: c.disk_target || (c.disk_mount && c.disk_mount !== 'home' ? 'other' : 'disk'),
    start: s(c.start), end: s(c.end), len: s(c.secs), cores: c.cpu || 0, ram: c.ram || 0, gpu: c.gpu || 0, disk: c.disk || 0,
  };
  if (c.kind === 'daily') out.at = hm2ms(c.daily);
  if (c.kind === 'job') Object.assign(out, {written: (c.use && c.use.written) || c.written || 0, overdue: !!c.overdue, overAsk: !!c.over_ask,
    use: c.use ? {cores: c.use.cpu || 0, ram: c.use.ram || 0, gpu: c.use.gpu || 0} : {cores: 0, ram: 0, gpu: 0}});
  return withShape(out, clk);
}
function withShape(c, clk) {
  if (c.kind === 'daily') c.win = {daily: true, at: c.at, len: c.len};
  else if (c.kind === 'booking') { c.end = c.start + c.len; c.win = {daily: false, s: c.start, e: c.end}; }
  else { c.end = c.start + c.len; c.started = c.start; }
  Object.defineProperty(c, 'clk', {value: clk, enumerable: false});
  return c;
}

export function machine(name, st) {
  if (!st || st.error) return {id: name, error: (st && st.error) || 'no answer'};
  const s = x => x * 1000, clk = clock(st.utc_offset || 0);
  const total = {cores: st.total.cpu, ram: st.total.ram, gpu: st.total.gpu || 0};
  const tl = {}, drives = st.drives || {disk: {label: 'Home disk', mount: 'home', ...st.disk}};
  for (const r of new Set([...RES, ...Object.keys(drives)])) tl[r] = ((st.timeline || {})[KEY[r] || r] || []).map(g => ({a: s(g.start), b: s(g.end), booked: g.booked, ceil: g.ceiling, hard: g.total}));
  return {
    id: name, clk, off: st.utc_offset || 0, now: s(st.now), total, gpu: total.gpu > 0, tl, drives, fits: st.fits || '',
    spec: `${n1(total.cores)} threads · ${n1(total.ram)} GB` + (total.gpu ? ` · ${n1(total.gpu)} GB GPU` : ''),
    claims: (st.claims || []).map(c => claimIn(c, clk)),
    samples: (st.samples || []).map(x => ({...x, t: s(x.t)})).sort((a, b) => a.t - b.t),
    live: st.live || {load: 0, ram_free: total.ram, gpu_used: 0, gpu_agents: 0}, disk: st.disk || {}, presence: st.presence || {},
    runs: (st.runs || []).map(r => ({...r, start: s(r.start), end: s(r.end), machine: name})), undo: st.undo || null,
  };
}
export const resOf = m => RES.filter(r => r !== 'gpu' || m.gpu);
export const hardOf = (m, r) => r === 'disk' ? (m.tl.disk[0] || {hard: 0}).hard : m.total[r];
export const meas = (m, r, s) => r === 'cores' ? s.load || 0 : r === 'ram' ? m.total.ram - (s.ram_free ?? m.total.ram) : r === 'gpu' ? s.gpu_used || 0 : 0;

export function ivsOfBooking(b, from, to) {
  if (!b.win.daily) return [{s: b.win.s, e: b.win.e}];
  const out = [], clk = b.clk;
  for (let d = clk.dayStart(from) - DAY; d < to; d += DAY) {
    const s = d + b.win.at, e = s + b.win.len;
    if (e > from && s < to) out.push({s, e});
  }
  return out;
}
export const jobIv = (j, now) => ({s: j.started, e: Math.max(j.end, now + Q)});
export const claimIvs = (c, from, to, now) => c.kind === 'job' ? [jobIv(c, now)].filter(iv => iv.e > from && iv.s < to) : ivsOfBooking(c, from, to).filter(iv => iv.e > from && iv.s < to);
export const lineAmt = (l, r) => Math.max(l.b ? l.b[r] || 0 : 0, l.job ? l.job[r] || 0 : 0);

export function buildLines(m, now) {
  const books = m.claims.filter(c => c.kind !== 'job'), used = new Set(), out = [];
  for (const j of m.claims.filter(c => c.kind === 'job')) {
    const b = books.find(b => !used.has(b) && b.name === j.name && b.owner === j.owner);
    if (b) used.add(b);
    out.push({key: b ? 'b' + b.id : 'j' + j.id, b: b || null, job: j});
  }
  for (const b of books) if (!used.has(b)) out.push({key: 'b' + b.id, b, job: null});
  for (const l of out) {
    const src = l.b || l.job;
    Object.assign(l, {name: src.name, owner: src.owner, machine: m.id, note: (l.b && l.b.note) || (l.job && l.job.note) || '',
      changed: (l.b && l.b.changed) || (l.job && l.job.changed) || ''});
    if (l.job) { l.cur = jobIv(l.job, now); l.state = 'run'; l.t = l.cur.s; }
    else {
      const cur = ivsOfBooking(l.b, now - DAY, now + 8 * DAY).find(iv => iv.e > now) || ivsOfBooking(l.b, now - DAY, now + DAY)[0];
      l.cur = cur; l.t = cur.s; l.state = cur.s <= now ? 'hold' : 'booked';
    }
  }
  return out;
}

export function segAt(tl, t) {
  if (!tl || !tl.length) return null;
  if (t < tl[0].a) return tl[0];
  return tl.find(s => s.a <= t && t < s.b) || tl[tl.length - 1];
}
export function hold(group, r, t, now) {
  let jobs = 0, books = 0;
  for (const c of group) {
    if (!claimIvs(c, t, t + 1, now).some(iv => iv.s <= t && t < iv.e)) continue;
    const v = r === 'disk' ? Math.max(0, (c.disk || 0) - (c.written || 0)) : c[r] || 0;
    if (c.kind === 'job') jobs += v; else books += v;
  }
  return Math.max(jobs, books);
}
export function estimateTimeline(tl, groups, r, now) {
  if (!tl.length || !groups.length) return tl;
  const a = tl[0].a, b = tl[tl.length - 1].b, pts = new Set(tl.map(s => s.a));
  for (const g of groups) for (const c of [...g.before, ...g.after]) for (const iv of claimIvs(c, a, b, now)) for (const t of [iv.s, iv.e]) if (t > a && t < b) pts.add(t);
  const ts = [...pts].sort((x, y) => x - y);
  ts.push(b);
  const out = [];
  for (let i = 0; i < ts.length - 1; i++) {
    const s0 = ts[i], s1 = ts[i + 1], mid = (s0 + s1) / 2, base = segAt(tl, mid);
    let booked = base.booked;
    for (const g of groups) booked += hold(g.after, r, mid, now) - hold(g.before, r, mid, now);
    out.push({a: s0, b: s1, booked: Math.max(0, booked), ceil: base.ceil, hard: base.hard, est: true});
  }
  return out;
}

export function segs(m, lines, r, a, b, now, exAll = false) {
  const L = lines.filter(l => l.machine === m.id)
    .map(l => ({l, bi: l.b ? ivsOfBooking(l.b, a, b) : [], ji: l.job ? jobIv(l.job, now) : null}))
    .sort((x, y) => (y.l.job ? 1 : 0) - (x.l.job ? 1 : 0) || x.l.t - y.l.t || x.l.name.localeCompare(y.l.name));
  const pts = [a, b], tl = m.tl[r];
  for (const x of L) { for (const iv of x.bi) pts.push(iv.s, iv.e); if (x.ji) pts.push(x.ji.s, x.ji.e); }
  for (const s of tl) pts.push(s.a, s.b);
  pts.push(now, now + Q);
  const ts = [...new Set(pts.filter(t => t >= a && t <= b))].sort((p, q) => p - q);
  const out = [];
  for (let i = 0; i < ts.length - 1; i++) {
    const sa = ts[i], sb = ts[i + 1], mid = (sa + sb) / 2;
    let base = 0;
    const items = [];
    for (const x of L) {
      const inB = x.bi.some(iv => iv.s <= mid && mid < iv.e), inJ = !!x.ji && x.ji.s <= mid && mid < x.ji.e;
      if (!inB && !inJ) continue;
      let amt = Math.max(inB ? x.l.b[r] || 0 : 0, inJ ? x.l.job[r] || 0 : 0), ex = 0;
      if (inJ && mid >= now) {
        if (r === 'disk') amt = Math.max(0, amt - (x.l.job.written || 0));
        else if (exAll || mid < now + Q) ex = Math.max(0, (x.l.job.use[r] || 0) - amt);
      }
      if (amt + ex <= 1e-9) continue;
      items.push({l: x.l, v0: base, v1: base + amt, x1: base + amt + ex});
      base += amt + ex;
    }
    const g = segAt(tl, mid) || {booked: 0, ceil: 0, hard: hardOf(m, r)};
    const known = tl.length && mid >= tl[0].a && mid < tl[tl.length - 1].b;
    out.push({a: sa, b: sb, items, tot: known ? g.booked : base, ceil: g.ceil, hard: g.hard});
  }
  return out;
}
export const ceilAt = (m, r, t) => { const g = segAt(m.tl[r], t); return g ? g.ceil : 0; };

export function applyOverride(c, o) {
  if (!o) return c;
  const n = {...c, ...o.f};
  if (n.kind === 'daily') n.at = ((n.at % DAY) + DAY) % DAY;
  if (n.kind !== 'daily' && 'end' in o.f) n.len = n.end - n.start;
  if (n.kind !== 'daily' && 'start' in o.f && !('end' in o.f)) n.end = n.start + n.len;
  return withShape(n, c.clk);
}

export function parseWhen(text, b, clk, now, point = false) {
  const today = clk.dayStart(now);
  const toks = text.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!toks.length) return null;
  const curLen = b.win.daily ? b.win.len : b.win.e - b.win.s;
  let daily = false, day = null, tm = null, len = null, end = null, x;
  for (const t of toks) {
    if (t === 'daily' || t === 'every') { daily = true; continue; }
    if (t === 'today' || t === 'td') { day = today; continue; }
    if (t === 'tomorrow' || t === 'tm') { day = today + DAY; continue; }
    if (t === 'now') { tm = 'now'; continue; }
    if ((x = t.match(/^(\d{4})-(\d{2})-(\d{2})$/))) { day = Date.UTC(+x[1], +x[2] - 1, +x[3]) - clk.off; continue; }
    const wd = WD.findIndex(w => /^[a-z]+$/.test(t) && t.startsWith(w));
    if (wd >= 0) { let d = today; while (clk.wday(d) !== wd) d += DAY; day = d; continue; }
    if ((x = t.match(/^(\d{1,2})(?::(\d{2}))?[-–](\d{1,2})(?::(\d{2}))?$/))) { tm = (+x[1] * 60 + (+x[2] || 0)) * MIN; end = (+x[3] * 60 + (+x[4] || 0)) * MIN; continue; }
    if ((x = t.match(/^\+?(?:(\d+)d)?(?:(\d+)h)?(?:(\d+)m)?$/)) && (x[1] || x[2] || x[3])) { len = ((+x[1] || 0) * 1440 + (+x[2] || 0) * 60 + (+x[3] || 0)) * MIN; continue; }
    if ((x = t.match(/^(\d{1,2})(?::(\d{2}))?$/)) && +x[1] <= 24 && (+x[2] || 0) < 60) { tm = (+x[1] * 60 + (+x[2] || 0)) * MIN; continue; }
    return null;
  }
  if (end != null && tm !== 'now') len = ((end - tm) % DAY + DAY) % DAY || DAY;
  if (point) len = 0;
  else if (len == null) len = curLen;
  if (len < Q && !point) return null;
  if (daily) {
    if (tm === 'now') tm = now - today;
    if (tm == null) tm = b.win.daily ? b.win.at : b.win.s - clk.dayStart(b.win.s);
    return {daily: true, at: tm % DAY, len: Math.min(len, DAY)};
  }
  if (tm === 'now') return {daily: false, dated: true, s: now, e: now + len};
  if (tm == null) tm = b.win.daily ? b.win.at : b.win.s - clk.dayStart(b.win.s);
  const d0 = day == null ? today : day;
  let s = d0 + tm;
  if (day == null && s + len <= now) s = d0 + DAY + tm;
  return {daily: false, dated: day != null, s, e: s + len};
}
export function parseEnd(text, j, clk, now) {
  const w = parseWhen(text, {win: {daily: false, s: j.started, e: j.end}}, clk, now, true);
  if (!w || w.daily) return null;
  let e = w.s;
  while (e <= now) e += DAY;
  return e;
}

export function changeBody(was, now) {
  const body = {};
  if (now.kind !== was.kind && now.kind === 'daily') { body.daily = hmOff(now.at); body.secs = Math.round(now.len / 1000); }
  else if (now.kind !== was.kind) { body.daily = null; body.start = now.start / 1000; body.secs = Math.round((now.end - now.start) / 1000); }
  else if (was.kind === 'booking') {
    if (now.start !== was.start) body.start = now.start / 1000;
    if (now.start !== was.start || now.end !== was.end) body.secs = Math.round((now.end - now.start) / 1000);
  } else if (was.kind === 'daily') {
    if (now.at !== was.at) body.daily = hmOff(now.at);
    if (now.len !== was.len) body.secs = Math.round(now.len / 1000);
  } else if (now.end !== was.end) body.secs = (now.end - was.start) / 1000;
  for (const r of RES) if ((now[r] || 0) !== (was[r] || 0)) body[KEY[r]] = now[r];
  if (now.diskTarget !== was.diskTarget) body.disk_target = now.diskTarget;
  if (now.name !== was.name) body.name = now.name;
  if (now.note !== was.note) body.note = now.note;
  return Object.keys(body).length ? {id: was.id, ...body} : null;
}

export function createStore(opts = {}) {
  const hours = opts.hours || HOURS, every = opts.every || 3000, delay = opts.delay ?? 700, limit = opts.timeout || 8000, staleAfter = opts.staleAfter || every + 5000;
  const get = opts.fetch || ((...a) => fetch(...a));
  const doc = opts.document || (typeof document !== 'undefined' ? document : null);
  let raw = null, models = [], fetchedAt = 0, lastOk = 0, failing = false, view = null, timer = 0, running = false;
  let inflight = 0, lastWriteEnd = 0, chain = Promise.resolve(), ver = 0, pollSeq = 0, pollCtl = null, ticker = 0;
  const ov = new Map(), pend = new Map(), undoStack = [], listeners = new Set();
  const S = {refusal: null};

  const emit = () => { view = null; for (const f of listeners) f(); };
  const nowMs = () => raw ? raw.now * 1000 + (Date.now() - fetchedAt) : Date.now();
  const model = id => models.find(m => m.id === id);
  function setMachine(id, st) {
    if (!raw) return;
    raw.machines[id] = st;
    const i = models.findIndex(m => m.id === id);
    if (i >= 0) models[i] = machine(id, st);
  }

  const late = () => !!raw && Date.now() - lastOk > staleAfter;
  async function poll() {
    clearTimeout(timer);
    if (pollCtl) pollCtl.abort();
    const my = ++pollSeq, ctl = pollCtl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const t0 = Date.now();
    let j = null, cut = 0;
    try {
      const req = (async () => {
        const r = await get(`/api/state?hours=${hours}`, {cache: 'no-store', signal: ctl && ctl.signal});
        if (!r.ok) throw new Error(String(r.status));
        return r.json();
      })();
      j = await Promise.race([req, new Promise((_, no) => { cut = setTimeout(() => { if (ctl) ctl.abort(); no(new Error('timeout')); }, limit); })]);
    } catch {
      j = null;
    }
    clearTimeout(cut);
    if (my !== pollSeq) return;
    pollCtl = null;
    if (j) {
      if (!inflight && t0 >= lastWriteEnd) {
        raw = j; fetchedAt = lastOk = Date.now();
        models = Object.entries(j.machines).map(([n, st]) => machine(n, st));
      }
      failing = false;
    } else failing = true;
    emit();
    if (running && !(doc && doc.hidden)) timer = setTimeout(poll, every);
  }
  const onVis = () => { if (!running) return; if (doc.hidden) clearTimeout(timer); else poll(); };

  async function send(id, verb, body) {
    inflight++;
    const ctl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    let r = null, j = null, cut = 0;
    try {
      const req = (async () => {
        const res = await get(`/api/machines/${encodeURIComponent(id)}/${verb}?hours=${hours}`,
          {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body), signal: ctl && ctl.signal});
        let data = null;
        try { data = await res.json(); } catch { data = null; }
        return [res, data];
      })();
      [r, j] = await Promise.race([req, new Promise((_, no) => { cut = setTimeout(() => { if (ctl) ctl.abort(); no(new Error('timeout')); }, limit); })]);
    } catch {
      r = null;
    } finally {
      clearTimeout(cut); inflight--; lastWriteEnd = Date.now();
    }
    if (r && r.status >= 400 && r.status < 500) return {error: (j && j.error) || `the server answered ${r.status}`, refused: true};
    if (!r || !r.ok || !j || !j.ok) {
      setTimeout(poll, 0);
      return {error: r && j && j.error ? j.error + '; check the booking' : 'no answer, check the booking'};
    }
    if (j.state) setMachine(id, j.state);
    else setTimeout(poll, 0);
    return {ok: true, did: j.did, state: j.state || null, at: j.undo ? j.undo.at : null};
  }
  const queue = fn => (chain = chain.then(fn, fn));

  function build() {
    const now = nowMs();
    const ms = models.map(m => {
      if (m.error) return m;
      const claims = m.claims.map(c => applyOverride(c, ov.get(m.id + '/' + c.id)));
      const keys = new Set(m.claims.filter(c => ov.has(m.id + '/' + c.id)).map(c => c.name + '\n' + c.owner));
      const groups = [...keys].map(k => ({before: m.claims.filter(c => c.name + '\n' + c.owner === k), after: claims.filter(c => c.name + '\n' + c.owner === k)}));
      const tl = {};
      for (const r of RES) tl[r] = estimateTimeline(m.tl[r], groups, r, now);
      const driveTimelines = {};
      for (const key of Object.keys(m.drives)) {
        const onDrive = c => c.diskTarget === key;
        const edits = groups.map(g => ({before: g.before.filter(onDrive), after: g.after.filter(onDrive)}));
        driveTimelines[key] = estimateTimeline(m.tl[key], edits, 'disk', now);
      }
      const out = {...m, claims, tl, driveTimelines};
      out.lines = buildLines(out, now);
      return out;
    });
    return {now, owner: raw ? raw.owner : '', local: raw ? raw.local : '', machines: ms, lines: ms.flatMap(m => m.lines || []),
      loaded: !!raw, stale: failing || late(), age: Date.now() - lastOk, refusal: S.refusal};
  }

  function change(mid, key, edits, wait = delay) {
    S.refusal = null;
    for (const [id, f] of Object.entries(edits)) {
      const k = mid + '/' + id, o = ov.get(k) || {f: {}};
      ov.set(k, {f: {...o.f, ...f}, v: ++ver});
    }
    const p = pend.get(key) || {mid, ids: new Set()};
    for (const id of Object.keys(edits)) p.ids.add(id);
    clearTimeout(p.timer);
    if (wait !== null) p.timer = setTimeout(() => commit(key), wait);
    pend.set(key, p);
    emit();
  }
  function discard(key) {
    const p = pend.get(key);
    if (!p) return;
    clearTimeout(p.timer); pend.delete(key);
    for (const id of p.ids) ov.delete(p.mid + '/' + id);
    emit();
  }
  async function undoAll(mid, ats) {
    let res = null;
    for (const at of [...ats].reverse()) if ((res = await send(mid, 'undo', {at})).error) break;
    return res;
  }
  function commit(key) {
    const p = pend.get(key);
    if (!p) return chain;
    pend.delete(key); clearTimeout(p.timer);
    return queue(async () => {
      const m = model(p.mid), done = [];
      let failed = false;
      for (const id of p.ids) {
        const k = p.mid + '/' + id, o = ov.get(k), was = m && m.claims.find(c => c.id === id);
        if (!o) continue;
        const body = was && changeBody(was, applyOverride(was, o));
        if (!body) { ov.delete(k); continue; }
        const r = await send(p.mid, 'change', body);
        if (r.error) {
          for (const x of p.ids) ov.delete(p.mid + '/' + x);
          const back = r.refused && done.length ? await undoAll(p.mid, done) : null;
          S.refusal = {key, text: back && back.error ? r.error + (back.refused ? '; the earlier change stayed' : '; check the booking') : r.error};
          failed = true;
          break;
        }
        if (ov.get(k) && ov.get(k).v === o.v) ov.delete(k);
        if (r.at != null) done.push(r.at);
      }
      if (done.length && !failed) undoStack.push({mid: p.mid, ats: done});
      emit();
    });
  }
  function flush() { for (const k of [...pend.keys()]) commit(k); return chain; }

  function act(mid, verb, body, key) {
    S.refusal = null;
    emit();
    return queue(async () => {
      const res = await send(mid, verb, body);
      if (res.error) S.refusal = {key, text: res.error};
      else if (res.at != null) undoStack.push({mid, ats: [res.at]});
      emit();
      return res;
    });
  }
  async function create(mid, body) {
    await flush();
    const r = await act(mid, 'create', body, 'new');
    if (!r || r.error) return r;
    const name = r.did.replace(/^added /, ''), c = r.state && r.state.claims.filter(c => c.name === name && c.owner === raw.owner && c.kind !== 'job').pop();
    return {...r, key: c ? 'b' + c.id : null};
  }
  async function drop(mid, id, key) { await flush(); return act(mid, 'drop', {id}, key); }
  async function undo() {
    await flush();
    S.refusal = null;
    return queue(async () => {
      let entry = undoStack.pop();
      if (!entry) {
        const m = models.filter(m => !m.error && m.undo).sort((a, b) => b.undo.at - a.undo.at)[0];
        if (!m) { emit(); return {error: 'nothing to undo'}; }
        entry = {mid: m.id, ats: [m.undo.at]};
      }
      const res = await undoAll(entry.mid, entry.ats);
      emit();
      return res;
    });
  }

  return {
    get view() { const v = view || (view = build()); v.stale = failing || late(); v.age = Date.now() - lastOk; return v; },
    subscribe(f) { listeners.add(f); return () => listeners.delete(f); },
    start() {
      if (running) return;
      running = true;
      if (doc) doc.addEventListener('visibilitychange', onVis);
      ticker = setInterval(() => { if (late() && !(doc && doc.hidden)) emit(); }, 1000);
      poll();
    },
    stop() { running = false; clearTimeout(timer); clearInterval(ticker); if (doc) doc.removeEventListener('visibilitychange', onVis); },
    poll, change, commit, discard, flush, create, drop, undo,
    clearRefusal() { if (S.refusal) { S.refusal = null; emit(); } },
    get canUndo() { return undoStack.length > 0 || models.some(m => !m.error && m.undo); },
    get busy() { return inflight > 0 || pend.size > 0; },
  };
}
