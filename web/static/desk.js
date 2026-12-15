import * as hw from './hw.js';
import {RES, RI, RSTEP, resources as resOf, isDrive, onDrive, label, lineAmt, used, hardOf, segments, driveIO, rate, busyPct} from './drives.js';
import {closestSample, historyDialog, reading, series, sparklines, trace} from './history.js';

const {MIN, Q, H, DAY, RN, WD, WDC, COL, EPS, n1, esc, clamp, lerp, ic, pad2, dur, durIn, hmOff,
  ivsOfBooking, jobIv, meas, bookedColor, barColor, overAsk, ageText} = hw;
const NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;

export function mount(root, store) {
  const layoutKey = 'hw.minimized';
  let minimized = new Set();
  try {
    const saved = JSON.parse(localStorage.getItem(layoutKey));
    if (Array.isArray(saved)) minimized = new Set(saved);
  } catch {}
  const ac = new AbortController(), on = (el, ev, fn) => el.addEventListener(ev, fn, {signal: ac.signal});
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  document.title = 'hw';
  root.innerHTML = hw.ICONS + `<header class="top g" id="top">
  <span class="brand"><b>hw</b><button id="bfind" data-tip="find bookings · /" aria-label="Find bookings">${ic('find')}</button><span class="findw" id="findw"><span>/</span><input id="findin" autocomplete="off" spellcheck="false" aria-label="find"></span></span>
  <span class="views"><button id="bhist" data-tip="usage history · t">History</button><button id="bruns" data-tip="finished runs · f">Recent runs</button>
    <span class="layouts"><button id="summary" data-tip="Minimize all machines">Summary</button><button id="details" data-tip="Expand all machines">Details</button></span></span>
  <span class="ax" id="axis"></span>
  <span class="tr"><span id="clock"></span><button type="button" id="bnew" data-tip="new booking · n" aria-label="new booking">${ic('new')}</button><button type="button" id="bhelp" aria-label="help">?</button></span>
</header>
<nav id="fleetbar" aria-label="Minimized machines" hidden></nav>
<main id="fleet"></main>
<dialog id="hist" aria-label="Hardware history"></dialog>
<div id="toast" role="status"></div>
<div id="tip"></div>
<div id="help"><div class="box" id="helpbox"></div></div>`;

  let V = store.view, C = {};
  const ui = {sel: null, res: 'gpu', view: null, confirm: null, find: '', finding: false, help: false, freeze: null, drag: null, hover: null, msg: null};
  const $ = s => root.querySelector(s);
  const fleetEl = $('#fleet'), histEl = $('#hist'), toastEl = $('#toast'), tipEl = $('#tip'), fbEl = $('#fleetbar');
  const machEls = new Map(), rowEls = new Map(), frEls = new Map();
  const live = () => V.machines.filter(m => !m.error);
  const expanded = m => !minimized.has(m.id);
  const mach = id => V.machines.find(m => m.id === id);
  const M = l => mach(l.machine);
  const mine = l => l.owner === V.owner;
  const axisClk = () => (live()[0] || {clk: hw.clock(0)}).clk;
  const when = (m, t) => m.clk.when(t, V.now);
  const span = (m, s, e) => m.clk.span(s, e, V.now);
  const X = t => Math.max(0, Math.min(1000, (t - C.g0) / (C.t1 - C.g0) * 1000));
  const phone = () => innerWidth <= 900;
  const history = historyDialog(histEl, () => V);
  function setCell(el, html) { if (el._h !== html) { el.innerHTML = html; el._h = html; } }

  function recompute() {
    V = store.view;
    root.classList.toggle('multi', live().some(m => m.drives.hdd1 || m.drives.hdd2));
    const now = V.now, g0 = Math.floor((now - 6 * H) / Q) * Q, t1 = g0 + 48 * H;
    C = {g0, t1, m: {}, clashes: [], lineClash: {}, over: [], late: [], lines: V.lines};
    for (const m of live()) {
      const G = {segs: {}, now: {}, strip: []};
      for (const r of resOf(m)) {
        const sg = segments(m, C.lines, r, Math.min(g0, now), Math.max(t1, now + 42 * H), now);
        G.segs[r] = sg;
        G.now[r] = sg.find(s => s.a <= now && now < s.b) || {tot: 0, items: [], ceil: hw.ceilAt(m, r, now), hard: hardOf(m, r)};
        let cur = null;
        for (const s of sg) {
          if (s.a < now) continue;
          const over = s.tot - s.ceil, above = s.tot > s.hard + EPS;
          if (over <= EPS) { cur = null; continue; }
          const keys = s.items.filter(it => it.v1 > it.v0).map(it => it.l.key);
          if (cur && cur.e === s.a && cur.above === above) {
            cur.e = s.b; keys.forEach(k => cur.keys.add(k));
            if (over > cur.max) Object.assign(cur, {max: over, tot: s.tot, ceil: s.ceil, hard: s.hard});
          } else {
            cur = {m: m.id, r, s: s.a, e: s.b, max: over, tot: s.tot, ceil: s.ceil, hard: s.hard, above, keys: new Set(keys)};
            C.clashes.push(cur);
          }
        }
      }
      for (let i = 0; i < 192; i++) {
        const t = g0 + i * Q + Q / 2;
        let f = 0, worst = null;
        for (const r of resOf(m)) {
          const s = G.segs[r].find(s => s.a <= t && t < s.b);
          if (!s) continue;
          f = Math.max(f, s.ceil > 0 ? s.tot / s.ceil : (s.tot > 0 ? 2 : 0));
          const v = bookedColor(s.tot, s.ceil, s.hard);
          if (v && (!worst || v.k > worst.k)) worst = v;
        }
        G.strip.push({f, sv: worst});
      }
      C.m[m.id] = G;
    }
    for (const c of C.clashes) { const v = bookedColor(c.tot, c.ceil, c.hard); c.col = v.c; c.k = v.k; }
    C.clashes.sort((a, b) => a.s - b.s);
    for (const c of C.clashes) for (const k of c.keys) (C.lineClash[k] = C.lineClash[k] || []).push(c);
    for (const l of C.lines) if (l.job) {
      for (const r of ['cores', 'ram', 'gpu']) {
        const bk = lineAmt(l, r), u = l.job.use[r] || 0;
        if (overAsk(r, u, bk)) C.over.push({l, r, u, bk});
      }
      if (l.job.overdue) C.late.push(l);
    }
  }

  function tween(el, to, fmt) {
    const from = el._v == null ? to : el._v;
    el._v = to;
    cancelAnimationFrame(el._raf);
    if (reduced || Math.abs(from - to) < 1e-9) { el.textContent = fmt(to); return; }
    const t0 = performance.now();
    const step = now => { const k = Math.min(1, (now - t0) / 600), e = 1 - Math.pow(1 - k, 3); el.textContent = fmt(lerp(from, to, e)); if (k < 1) el._raf = requestAnimationFrame(step); };
    el._raf = requestAnimationFrame(step);
  }

  function presTip(m) {
    const r = m.gpu ? 'gpu' : 'cores', tl = m.tl[r], c0 = hw.ceilAt(m, r, V.now);
    const ch = tl.find(s => s.a > V.now && Math.abs(s.ceil - c0) > 1e-6);
    return `${m.presence.here ? 'here' : 'away'}${ch ? ' until ' + when(m, ch.a) : ''} · ${RN[r]} ceiling ${n1(c0)}${ch ? ' → ' + n1(ch.ceil) : ''}`;
  }

  function renderTop() {
    const clk = axisClk();
    let h = `${WDC[clk.wday(V.now)]} ${clk.hm(V.now)}`;
    if (V.stale) h = `<span class="old">${V.loaded ? ageText(V.age) : 'no answer'}</span>` + (V.loaded ? ' ' + h : '');
    setCell($('#clock'), V.loaded || V.stale ? h : '');
    let a = '';
    const axisWidth = $('#axis').clientWidth;
    const step = axisWidth >= 224 ? 6 : axisWidth >= 112 ? 12 : 24;
    for (let t = clk.dayStart(C.g0); t < C.t1 && axisWidth >= 60; t += step * H) {
      if (t <= C.g0) continue;
      const p = X(t) / 10, hh = clk.hours(t);
      if (p * axisWidth < 1200 || (100 - p) * axisWidth < 1200) continue;
      a += hh === 0 ? `<span class="day" style="left:${p}%">${WDC[clk.wday(t)]}</span>` : `<span style="left:${p}%">${pad2(hh)}</span>`;
    }
    a += `<i style="left:${X(V.now) / 10}%"></i>`;
    setCell($('#axis'), a);
  }

  function machEl(m) {
    let el = machEls.get(m.id);
    if (el && el.dead === !!m.error) return el;
    if (el) { el.remove(); machEls.delete(m.id); }
    el = document.createElement('section'); el.className = 'mach' + (m.error ? ' off' : ''); el.dataset.m = m.id; el.dead = !!m.error;
    const name = `<button class="mn" aria-expanded="true" aria-label="Minimize ${esc(m.id)}" data-tip="Minimize">${ic('next')}<span>${esc(m.id)}</span></button>`;
    if (m.error) {
      el.innerHTML = `<div class="free g"><div class="mh"><span class="pres"></span>${name}</div><div class="marks" style="grid-column:3/-1"><span class="na" data-tip="${esc(m.error)}">no answer</span></div></div>`;
    } else {
      el.innerHTML = `<div class="free g"><div class="mh"><span class="pres" data-tip="">${m.presence.user ? ic('you') : ''}</span>${name}<span class="spec" data-tip="${esc(m.fits)}">${esc(m.spec)}</span></div>` +
        RES.map(r => `<div class="res" data-r="${r}"><div class="caption"></div><div class="nr">${ic(RI[r], r === 'gpu' && !m.gpu ? 'none' : '')}<span class="num"></span><span class="of"></span></div><div class="mb"><i class="u"></i><i class="c"></i></div><div class="actual"></div></div>`).join('') +
        `<svg class="strip" viewBox="0 0 1000 30" preserveAspectRatio="none"></svg><div class="marks"></div></div>` +
        `<div class="tape g"><button class="trends g" aria-label="Usage history for ${esc(m.id)}"><span>Last 6h ${ic('next')}</span><span class="sparks"></span></button><span class="tp"></span></div>` +
        `<div class="rows" role="listbox"></div>` +
        `<div class="sys g"><span></span><span class="nm">system</span><span class="am">${RES.map(r => `<span class="a" data-r="${r}">${ic(RI[r], 'ri')}<span class="v"></span><span class="of"></span></span>`).join('')}</span></div>`;
      el.c = {pres: el.querySelector('.pres'), strip: el.querySelector('.strip'), marks: el.querySelector('.marks'), rows: el.querySelector('.rows'), tape: el.querySelector('.tp'), sparks: el.querySelector('.sparks'), sys: el.querySelector('.sys')};
    }
    const all = V.machines, after = all.slice(all.findIndex(x => x.id === m.id) + 1).map(x => machEls.get(x.id)).find(Boolean);
    fleetEl.insertBefore(el, after || null); machEls.set(m.id, el);
    return el;
  }

  function renderFree(m) {
    const el = machEl(m);
    if (m.error) return;
    const G = C.m[m.id], lv = m.live;
    const name = el.querySelector('.mn');
    name.classList.toggle('io-high', !!lv.io_pressure?.high);
    name.dataset.tip = lv.io_pressure?.high ? 'High I/O stalls · History → Disk I/O' : 'Minimize';
    if (m.presence.user) { el.c.pres.classList.toggle('away', !m.presence.here); el.c.pres.dataset.tip = presTip(m); }
    for (const r of RES) {
      const cell = el.querySelector(`.res[data-r="${r}"]`), num = cell.querySelector('.num'), mb = cell.querySelector('.mb');
      const d = m.drives[r];
      cell.style.visibility = isDrive(r) && !d ? 'hidden' : '';
      setCell(cell.querySelector('.caption'), esc(label(m, r)));
      const io = d && driveIO(m, r);
      const busy = Number.isFinite(io?.busy_pct) ? Math.round(io.busy_pct) + '%' : '–';
      setCell(cell.querySelector('.actual'), !d ? '' : d.offline ? 'Unavailable' :
        `<span class="busy"><span>I/O busy</span>${busy}</span>`);
      mb.style.visibility = G.now[r] ? '' : 'hidden';
      if (!G.now[r]) {
        cancelAnimationFrame(num._raf);
        num.textContent = '–';
        setCell(cell.querySelector('.of'), '');
        num.classList.add('none');
        cell.dataset.tip = d?.offline ? 'Drive unavailable' : '';
        continue;
      }
      num.classList.remove('none');
      const s = G.now[r], ceil = s.ceil, hard = s.hard, free = ceil - s.tot, v = bookedColor(s.tot, ceil, hard);
      tween(num, free, n1);
      setCell(cell.querySelector('.of'), '/' + n1(ceil));
      num.style.color = v ? v.c : '';
      const use = d ? s.tot : meas(m, r, lv), f = d ? (d.total - d.free) / d.total : use / hard;
      const u = mb.querySelector('.u');
      u.style.width = Math.min(100, f * 100) + '%';
      u.style.backgroundColor = barColor(d ? 'disk' : r, use, s);
      mb.querySelector('.c').style.left = (d ? 100 * (1 - d.keep_free / d.total) : ceil / hard * 100) + '%';
      cell.dataset.tip = d ? `${d.label} · ${n1(d.free)} of ${n1(d.total)} GB free · ${n1(s.tot)} booked now · ${n1(d.promised)} promised · ${n1(d.keep_free)} kept`
        : `${n1(free)} of ${n1(ceil)} bookable · ${n1(hard)} total · ${n1(use)} in use`;
      if (io) cell.dataset.tip += `\nI/O · ${busyPct(io.busy_pct)} busy · ${rate(io.read_mib_s)} read · ${rate(io.write_mib_s)} write MiB/s`;
    }
    const xn = X(V.now), Hs = 30, top = 10, yv = f => Hs - Math.min(f, 1) * (Hs - top - 1);
    let pa = '', fa = '';
    G.strip.forEach((b, i) => {
      const a = i * 1000 / G.strip.length, c = (i + 1) * 1000 / G.strip.length, y = yv(b.f), seg = `L${a} ${y}L${c} ${y}`;
      if (C.g0 + (i + 1) * Q <= V.now) pa += seg; else fa += seg;
    });
    let s = '';
    const cut = Math.round((V.now - C.g0) / Q), bw = 1000 / G.strip.length;
    if (pa) s += `<path d="M0 ${Hs}${pa}L${cut * bw} ${Hs}Z" fill="#111115" stroke="none"/>`;
    if (fa) s += `<path d="M${cut * bw} ${Hs}${fa}L1000 ${Hs}Z" fill="#1C1C21" stroke="#3A3A42" stroke-width="1" vector-effect="non-scaling-stroke"/>`;
    let run = null;
    const flush = () => { if (run) s += `<rect x="${run.a}" y="${run.y}" width="${run.b - run.a}" height="${top + 1 - run.y}" fill="${run.c}"/>`; run = null; };
    G.strip.forEach((b, i) => {
      if (!b.sv || C.g0 + (i + 1) * Q <= V.now) return flush();
      const yy = top - 2 - 7 * Math.min(1, (b.f - 1) / .5);
      if (run && run.c === b.sv.c && run.i === i && Math.abs(run.y - yy) < .01) { run.b = (i + 1) * bw; run.i = i + 1; }
      else { flush(); run = {a: i * bw, b: (i + 1) * bw, i: i + 1, y: yy, c: b.sv.c}; }
    });
    flush();
    s += `<line x1="${xn}" x2="${xn}" y1="0" y2="${Hs}" stroke="${COL.fg}" vector-effect="non-scaling-stroke"/>`;
    setCell(el.c.strip, s);
    let mk = '';
    for (const c of C.clashes) if (c.m === m.id) {
      const names = [...c.keys].map(k => (C.lines.find(l => l.key === k) || {}).name).filter(Boolean);
      mk += `<button type="button" data-key="${[...c.keys].pop()}" data-r="${c.r}" data-t="${c.s}" style="color:${c.col}" data-tip="${esc(label(m, c.r))} +${n1(c.max)}${c.above ? ' above hardware' : ''} · ${span(m, c.s, c.e)} · ${esc(names.join(', '))}">${ic('over')}</button>`;
    }
    for (const o of C.over) if (o.l.machine === m.id)
      mk += `<button type="button" data-key="${o.l.key}" data-r="${o.r}" style="color:${COL.y}" data-tip="${esc(o.l.name)} uses ${n1(o.u)} ${esc(label(m, o.r))}, booked ${n1(o.bk)}">${ic('up')}</button>`;
    for (const l of C.late) if (l.machine === m.id)
      mk += `<button type="button" data-key="${l.key}" style="color:${COL.y}" data-tip="${esc(l.name)} ${dur(V.now - l.job.end)} past its end">${ic('late')}</button>`;
    setCell(el.c.marks, mk);
    const hs = (m.runs || []).slice().sort((a, b) => a.end - b.end).slice(-12);
    const js = C.lines.filter(l => l.machine === m.id && l.job), js1 = r => js.reduce((a, l) => a + (l.job.use[r] || 0), 0);
    const sys = {cores: (lv.load || 0) - js1('cores'), ram: m.total.ram - (lv.ram_free ?? m.total.ram) - js1('ram'), gpu: m.gpu ? (lv.gpu_used || 0) - (lv.gpu_agents || 0) : 0};
    for (const r of ['cores', 'ram', 'gpu']) setCell(el.c.sys.querySelector(`.a[data-r="${r}"] .v`), sys[r] >= .05 ? n1(sys[r]) : '');
    for (const r of ['cores', 'ram', 'gpu']) el.c.sys.querySelector(`.a[data-r="${r}"] .ri`).style.visibility = sys[r] >= .05 ? '' : 'hidden';
    for (const r of RES.filter(isDrive)) el.c.sys.querySelector(`.a[data-r="${r}"] .ri`).style.visibility = 'hidden';
    const minute = Math.ceil(m.now / MIN);
    if (el.minute !== minute || el.lastSample !== m.samples.at(-1)?.t) {
      el.minute = minute;
      el.lastSample = m.samples.at(-1)?.t;
      setCell(el.c.sparks, sparklines(m));
    }
    el.runs = hs;
    setCell(el.c.tape, hs.map((h, i) => `<button type="button" data-run="${i}" aria-label="View ${esc(h.name)} in history" class="${h.exit ? 'fail' : ''}" data-tip="${esc(h.name)} · ${span(m, h.start, h.end)} · ${dur(h.end - h.start)}${h.exit ? ' · exit ' + h.exit : ''}">${ic(h.exit ? 'fail' : 'ok')}</button>`).join(''));
  }

  function setMinimized(machines, value) {
    for (const m of machines) {
      if (value) minimized.add(m.id);
      else minimized.delete(m.id);
    }
    try { localStorage.setItem(layoutKey, JSON.stringify([...minimized])); } catch {}
    if (minimized.has(selLine()?.machine)) ui.sel = ui.confirm = ui.hover = null;
    renderAll(false);
  }

  function renderFleet() {
    const compact = V.machines.filter(m => minimized.has(m.id));
    fbEl.hidden = !compact.length;
    $('#summary').ariaPressed = String(compact.length > 0 && compact.length === V.machines.length);
    $('#details').ariaPressed = String(!compact.length);
    for (const [id, el] of frEls) if (!minimized.has(id) || !mach(id) || el.dead !== !!mach(id).error) { el.remove(); frEls.delete(id); }
    let prev = null;
    for (const m of compact) {
      let el = frEls.get(m.id);
      if (!el) {
        el = document.createElement('button'); el.type = 'button'; el.className = 'fr g'; el.dataset.expand = m.id; el.dead = !!m.error;
        el.setAttribute('aria-expanded', 'false');
        const name = `<span class="nm" data-tip="Expand ${esc(m.id)}">${ic('next')}<span>${esc(m.id)}</span><small class="matches"></small></span>`;
        el.innerHTML = m.error ? `<span class="pres"></span>${name}<span class="a" style="grid-column:3/-1;justify-content:flex-start;color:var(--y)">no answer</span>`
          : `<span class="pres">${m.presence.user ? ic('you') : ''}</span>${name}` +
          RES.map(r => `<span class="a" data-r="${r}">${ic(RI[r], r === 'gpu' && !m.gpu ? 'none' : '')}<span class="v"></span><span class="of"></span></span>`).join('') +
          `<svg class="mini" viewBox="0 0 1000 12" preserveAspectRatio="none"></svg><span class="mk"></span>`;
        frEls.set(m.id, el);
      }
      const want = prev ? prev.nextSibling : fbEl.firstChild;
      if (el.parentNode !== fbEl || want !== el) fbEl.insertBefore(el, want);
      prev = el;
      fleetRow(m);
    }
  }
  function fleetRow(m) {
    const el = frEls.get(m.id), G = C.m[m.id];
    if (!el || !G || m.error) return;
    const name = el.querySelector('.nm');
    name.classList.toggle('io-high', !!m.live.io_pressure?.high);
    name.dataset.tip = m.live.io_pressure?.high ? 'High I/O stalls · History → Disk I/O' : 'Expand ' + m.id;
    if (m.presence.user) el.firstChild.classList.toggle('away', !m.presence.here);
    for (const r of RES) {
      const a = el.querySelector(`.a[data-r="${r}"]`), v = a.querySelector('.v');
      if (!G.now[r]) {
        setCell(v, '<span style="color:#2A2A30">–</span>');
        setCell(a.querySelector('.of'), '');
        continue;
      }
      const s = G.now[r], free = s.ceil - s.tot, c = bookedColor(s.tot, s.ceil, s.hard);
      setCell(v, c ? `<span style="color:${c.c}">${n1(free)}</span>` : n1(free));
      setCell(a.querySelector('.of'), '/' + n1(s.ceil));
    }
    const n = G.strip.length, bw = 1000 / n, cut = Math.round((V.now - C.g0) / Q);
    let pa = '', fa = '', sv = '', run = null;
    const flush = () => { if (run) sv += `<rect x="${run.a}" y="0" width="${run.b - run.a}" height="3" fill="${run.c}"/>`; run = null; };
    G.strip.forEach((b, i) => {
      const y = 12 - Math.min(1, b.f) * 9, seg = `L${i * bw} ${y}L${(i + 1) * bw} ${y}`;
      if (i < cut) pa += seg; else fa += seg;
      if (!b.sv || i < cut) return flush();
      if (run && run.c === b.sv.c) run.b = (i + 1) * bw; else { flush(); run = {a: i * bw, b: (i + 1) * bw, c: b.sv.c}; }
    });
    flush();
    const d = (pa ? `<path d="M0 12${pa}L${cut * bw} 12Z" fill="#16161A"/>` : '') + (fa ? `<path d="M${cut * bw} 12${fa}L1000 12Z" fill="#2A2A30"/>` : '');
    setCell(el.querySelector('.mini'), d + sv + `<line x1="${X(V.now)}" x2="${X(V.now)}" y1="0" y2="12" stroke="${COL.fg}" vector-effect="non-scaling-stroke"/>`);
    let mk = '';
    for (const c of C.clashes) if (c.m === m.id) mk += ic('over', '', `color:${c.col}`);
    for (const o of C.over) if (o.l.machine === m.id) mk += ic('up', '', `color:${COL.y}`);
    for (const l of C.late) if (l.machine === m.id) mk += ic('late', '', `color:${COL.y}`);
    setCell(el.querySelector('.mk'), mk);
  }

  function issuesList() {
    const out = [];
    for (const c of C.clashes) out.push({key: [...c.keys].pop(), r: c.r, t: c.s});
    for (const o of C.over) out.push({key: o.l.key, r: o.r, t: V.now - 1});
    for (const l of C.late) out.push({key: l.key, t: V.now - 2});
    return out.sort((a, b) => a.t - b.t);
  }

  function lineIvs(l, a, b) {
    const out = l.b ? ivsOfBooking(l.b, a, b) : [];
    if (l.job) out.push(jobIv(l.job, V.now));
    return out.filter(iv => iv.e > a && iv.s < b);
  }
  function barSVG(l) {
    const xn = X(V.now);
    let s = '';
    for (const iv of lineIvs(l, C.g0, C.t1)) {
      const a = X(iv.s), b = X(iv.e), mid = clamp(xn, a, b);
      if (mid > a) s += `<rect x="${a}" y="4" width="${mid - a}" height="2" fill="#5A5A64"/>`;
      if (b > mid) s += `<rect x="${mid}" y="3.5" width="${Math.max(1.5, b - mid)}" height="3" fill="${COL.fg}"/>`;
    }
    if (l.job && l.job.overdue) s += `<rect x="${X(l.job.end)}" y="3" width="${Math.max(0, xn - X(l.job.end))}" height="4" fill="${COL.y}"/>`;
    const cl = [...(C.lineClash[l.key] || [])].sort((a, b) => a.k - b.k);
    for (const c of cl) for (const iv of lineIvs(l, C.g0, C.t1)) {
      const a = Math.max(X(c.s), X(iv.s)), b = Math.min(X(c.e), X(iv.e));
      if (b > a) s += `<rect x="${a}" y="2.5" width="${b - a}" height="5" fill="${c.col}"/>`;
    }
    s += `<line x1="${xn}" x2="${xn}" y1="0" y2="10" stroke="#5A5A64" vector-effect="non-scaling-stroke"/>`;
    return s;
  }
  function whenHTML(l) {
    const m = M(l);
    if (l.state === 'run') return `<span${l.job.overdue ? ` style="color:${COL.y}"` : ''}>–${when(m, l.job.end)}</span>`;
    if (l.b.win.daily) return `${ic('daily', 'dd')} ${hmOff(l.b.win.at)}–${hmOff(l.b.win.at + l.b.win.len)}`;
    if (l.state === 'hold') return `–${when(m, l.b.win.e)}`;
    return span(m, l.b.win.s, l.b.win.e);
  }
  function glyphHTML(l) {
    let g;
    if (l.state === 'run') g = l.job.overdue ? ic('late', '', `color:${COL.y}`) : ic('run');
    else if (l.state === 'hold') g = ic('hold');
    else g = ic('booked', 'bk');
    return g + (mine(l) ? ic('you') : '');
  }
  function amtHTML(l, r) {
    if (l.state === 'run') {
      const u = used(l.job, r), bk = lineAmt(l, r);
      if (u < .05 && bk <= 0) return ['', ''];
      return [overAsk(r, u, bk) ? `<span style="color:${COL.y}">${n1(u)}</span>` : n1(u), '/' + n1(bk)];
    }
    const v = lineAmt(l, r);
    return [v > 0 ? n1(v) : '', ''];
  }

  function makeRow(key) {
    const el = document.createElement('div');
    el.className = 'row'; el.dataset.key = key; el.setAttribute('role', 'option');
    el.innerHTML = '<div class="ln g"><span class="gl"></span><span class="nm"></span><span class="am">' +
      RES.map(r => `<span class="a" data-r="${r}">${ic(RI[r], 'ri')}<span class="v"></span><span class="of"></span></span>`).join('') +
      '</span><svg class="bar" viewBox="0 0 1000 10" preserveAspectRatio="none"></svg><span class="wh"></span></div><div class="pnl"><div class="pin"></div></div>';
    el.c = {gl: el.querySelector('.gl'), nm: el.querySelector('.nm'), bar: el.querySelector('.bar'), wh: el.querySelector('.wh'), pin: el.querySelector('.pin')};
    for (const r of RES) { el.c[r] = el.querySelector(`.a[data-r="${r}"] .v`); el.c[r + 'o'] = el.querySelector(`.a[data-r="${r}"] .of`); }
    return el;
  }
  function inp(f, v, mode = 'decimal', ph = '') { return `<input data-f="${f}" value="${esc(v)}" inputmode="${mode}" autocomplete="off" spellcheck="false" placeholder="${ph}">`; }
  function syncInput(r, f, v) {
    const i = r.querySelector(`input[data-f="${f}"]`);
    if (i && i !== document.activeElement && i.value !== String(v)) i.value = v;
  }
  const named = l => mine(l) && l.b && !l.job;
  const found = l => { const q = ui.find.toLowerCase(); return !q || [l.name, l.owner, l.note].join(' ').toLowerCase().includes(q); };

  function fillRow(el, l) {
    const open = ui.sel === l.key, sig = [!!l.b, !!l.job, named(l), l.b && l.b.win.daily, resOf(M(l)), l.b?.diskTarget, l.job?.diskTarget].join();
    el.classList.toggle('open', open);
    el.setAttribute('aria-selected', open);
    el.classList.toggle('find-out', !found(l));
    setCell(el.c.gl, glyphHTML(l));
    const m = M(l);
    if (open && el._open && el._sig !== sig) el._open = false;
    if (open && !el._open) {
      el._open = true; el._sig = sig;
      el.c.nm.innerHTML = named(l) ? inp('name', l.b.name, 'text', 'name') : esc(l.name); el.c.nm._h = null;
      for (const r of RES) {
        const editable = resOf(m).includes(r) && (!isDrive(r) || onDrive(l.b, r) || onDrive(l.job, r));
        el.c[r].innerHTML = editable ? inp(r, n1(lineAmt(l, r))) : '';
        el.c[r]._h = null;
      }
      el.c.pin.innerHTML = panelHTML(l);
      el.sh = el.c.pin.querySelector('.shape');
      el.ymax = 0;
    }
    if (!open && el._open) {
      el._open = false; el.sh = null;
      for (const k of ['nm', ...RES]) el.c[k]._h = null;
      const pin = el.c.pin;
      setTimeout(() => { if (!el._open) pin.innerHTML = ''; }, 260);
    }
    if (open) {
      if (!named(l)) setCell(el.c.nm, esc(l.name)); else syncInput(el.c.nm, 'name', l.b.name);
      for (const r of RES) {
        setCell(el.c[r + 'o'], '');
        if (r === 'gpu' && !m.gpu) continue;
        syncInput(el.c[r].parentNode, r, n1(lineAmt(l, r)));
        el.c[r].parentNode.classList.toggle('act', ui.res === r);
      }
      syncPanel(el, l);
    } else {
      setCell(el.c.nm, esc(l.name));
      for (const r of RES) { const [v, o] = amtHTML(l, r); setCell(el.c[r], v); setCell(el.c[r + 'o'], o); el.c[r].parentNode.classList.remove('act'); }
    }
    setCell(el.c.bar, barSVG(l));
    setCell(el.c.wh, whenHTML(l));
  }

  function panelHTML(l) {
    const m = M(l);
    let h = `<div class="pg"><div class="pl">`;
    if (!mine(l)) h += `<div class="who">${ic('agent')}<span class="id">${esc(l.owner.replace(/^thread /, ''))}</span></div>`;
    h += `<div class="chg"></div>`;
    if (l.b && !l.job && m.drives.hdd1 && m.drives[l.b.diskTarget]) {
      h += `<label class="f">${ic('disk')}<select class="drive" aria-label="Booking drive">${RES.filter(r => m.drives[r]).map(r =>
        `<option value="${r}"${m.drives[r].offline ? ' disabled' : ''}>${esc(label(m, r))}</option>`).join('')}</select></label>`;
    }
    if (l.job) h += `<div class="f" data-tip="started">${ic('run')}<span>${when(m, l.job.started)}</span></div>`;
    if (l.b) h += `<div class="f">${ic(l.b.win.daily ? 'daily' : 'booked')}${inp('when', whenText(l.b, m), 'text', 'fri 19:00 2h')}</div>`;
    else h += `<div class="f">${ic('late')}${inp('end', when(m, l.job.end), 'text')}</div>`;
    h += named(l) ? `<div class="f">${ic('note')}${inp('note', l.note, 'text', '')}</div>` : l.note ? `<div class="f">${ic('note')}<span class="nt"></span></div>` : '';
    if (l.job) h += `<div class="jms"></div>`;
    h += `<div class="ref"></div><div class="acts"></div></div>`;
    h += `<div class="pr"><div class="tabs">${resOf(m).map(r => `<button type="button" data-res="${r}" data-tip="${esc(label(m, r))} · ${RES.indexOf(r) + 1}">${isDrive(r) ? esc(label(m, r)) : ic(RI[r])}</button>`).join('')}</div><svg class="shape" height="176"></svg></div></div>`;
    return h;
  }
  function syncPanel(el, l) {
    const pin = el.c.pin, m = M(l);
    if (l.b) syncInput(pin, 'when', whenText(l.b, m)); else syncInput(pin, 'end', when(m, l.job.end));
    if (named(l)) syncInput(pin, 'note', l.note);
    const nt = pin.querySelector('.nt');
    if (nt) setCell(nt, esc(l.note));
    setCell(pin.querySelector('.chg'), esc(l.changed));
    const drive = pin.querySelector('.drive');
    if (drive) drive.value = l.b.diskTarget;
    setCell(pin.querySelector('.ref'), V.refusal && V.refusal.key === l.key ? esc(V.refusal.text) : '');
    const cl = C.lineClash[l.key] || [];
    for (const b of pin.querySelectorAll('.tabs button')) {
      const r = b.dataset.res, on = r === ui.res, worst = cl.filter(c => c.r === r).sort((a, c) => c.k - a.k)[0];
      b.classList.toggle('on', on);
      b.style.color = on ? '' : worst ? worst.col : '';
    }
    const jms = pin.querySelector('.jms');
    if (jms && l.job) {
      let h = '';
      for (const r of RES) {
        const bk = lineAmt(l, r), u = used(l.job, r);
        if (bk <= 0 && u < .05) continue;
        const sc = Math.max(bk, u, .1), over = !isDrive(r) && overAsk(r, u, bk);
        h += `<div class="jm" data-r="${r}"><div class="t">${isDrive(r) ? esc(label(m, r)) : ic(RI[r])}<b><em style="font-style:normal;${over ? 'color:' + COL.y : ''}">${n1(u)}</em><span>/${n1(bk)}</span></b></div>` +
          `<div class="bar2"><i class="bk" style="width:${bk / sc * 100}%"></i><i class="us" style="width:${Math.min(u, bk) / sc * 100}%"></i><i class="ex" style="left:${bk / sc * 100}%;width:${over ? (u - bk) / sc * 100 : 0}%"></i></div></div>`;
      }
      setCell(jms, h);
    }
    let a;
    if (ui.confirm === l.key) a = `<span class="ask">${ic('drop')}<span>?</span><button type="button" data-act="yes">y</button><button type="button" data-act="no">n</button></span>`;
    else a = (l.b ? `<button type="button" data-act="drop" data-tip="drop · d">${ic('drop')}</button>` : '') +
      `<button type="button" data-act="undo" data-tip="undo · u">${ic('undo')}</button>`;
    setCell(pin.querySelector('.acts'), a);
  }

  function visibleOrder(m) {
    const ls = C.lines.filter(l => l.machine === m.id), fr = ui.freeze;
    if (fr) return ls.sort((a, b) => ((fr.indexOf(a.key) + 1 || 999) - (fr.indexOf(b.key) + 1 || 999)) || a.t - b.t);
    return ls.sort((a, b) => a.t - b.t || a.name.localeCompare(b.name));
  }
  const orderedKeys = (machines = live().filter(expanded)) => machines.flatMap(m => visibleOrder(m).filter(found).map(l => l.key));

  function renderRows(animate) {
    for (const [id, el] of frEls) {
      const count = ui.find ? C.lines.filter(l => l.machine === id && found(l)).length : 0;
      setCell(el.querySelector('.matches'), count ? count + (count === 1 ? ' match' : ' matches') : '');
    }
    const doFlip = animate && !reduced, before = new Map();
    if (doFlip) for (const [k, el] of rowEls) if (!el._leaving) before.set(k, el.getBoundingClientRect().top);
    const seen = new Set();
    for (const m of live().filter(expanded)) {
      const box = machEl(m).c.rows;
      let prev = null;
      for (const l of visibleOrder(m)) {
        seen.add(l.key);
        let el = rowEls.get(l.key);
        if (!el || el._leaving) { el = makeRow(l.key); rowEls.set(l.key, el); }
        fillRow(el, l);
        const want = prev ? prev.nextSibling : box.firstChild;
        if (el.parentNode !== box || want !== el) box.insertBefore(el, want);
        prev = el;
      }
    }
    for (const [k, el] of rowEls) if (!seen.has(k) && !el._leaving) {
      el._leaving = true; rowEls.delete(k);
      if (reduced || !el.isConnected) { el.remove(); continue; }
      el.style.overflow = 'hidden';
      el.animate([{height: el.offsetHeight + 'px', opacity: 1}, {height: '0px', opacity: 0}], {duration: 220, easing: 'ease-in'}).onfinish = () => el.remove();
    }
    if (doFlip) for (const [k, el] of rowEls) {
      const b = before.get(k);
      if (b == null) { el.animate([{opacity: 0}, {opacity: 1}], {duration: 240}); continue; }
      const dy = b - el.getBoundingClientRect().top;
      if (Math.abs(dy) > 1) el.animate([{transform: `translateY(${dy}px)`}, {transform: 'none'}], {duration: 420, easing: 'cubic-bezier(.2,.7,.2,1)'});
    }
  }

  function renderAll(animate) {
    renderTop();
    history.refreshIO();
    renderFleet();
    for (const [id, el] of machEls) if (!mach(id) || minimized.has(id)) { el.remove(); machEls.delete(id); }
    for (const m of V.machines.filter(expanded)) renderFree(m);
    renderRows(animate);
    drawShape();
    renderToast();
  }

  const PT = 22, PB = 18;
  const shapeH = () => phone() ? 156 : 176;
  function fitView(l) {
    const o = l.cur, len = o.e - o.s, now = V.now;
    const padT = Math.max(2 * H, len * .35);
    let t0 = o.s - padT, t1 = o.e + padT;
    if (o.s - now < 10 * H && o.e > now - 2 * H) t0 = Math.min(t0, now - 3 * H);
    if (t1 - t0 < 12 * H) { const c = (t0 + t1) / 2; t0 = c - 6 * H; t1 = c + 6 * H; }
    if (t1 - t0 > 72 * H) t1 = t0 + 72 * H;
    ui.view = {t0: Math.floor(t0 / Q) * Q, t1: Math.ceil(t1 / Q) * Q};
  }
  function ensureInView(l) {
    const v = ui.view;
    if (!v) return fitView(l);
    const o = l.cur, w = v.t1 - v.t0;
    if (o.e - o.s > w * .9) return fitView(l);
    if (o.s < v.t0 + w * .05) { v.t0 = o.s - w * .15; v.t1 = v.t0 + w; }
    else if (o.e > v.t1 - w * .05) { v.t1 = o.e + w * .15; v.t0 = v.t1 - w; }
  }
  let shapeRaf = 0;
  function drawShape() {
    const l = selLine();
    if (!l) return;
    const el = rowEls.get(l.key);
    if (!el || !el.sh) return;
    const svg = el.sh, W = Math.round(svg.parentElement.clientWidth), Hh = shapeH();
    if (!W) return;
    svg.setAttribute('viewBox', `0 0 ${W} ${Hh}`); svg.setAttribute('height', Hh);
    const m = M(l), clk = m.clk;
    if (!resOf(m).includes(ui.res)) ui.res = 'cores';
    const r = ui.res;
    if (!ui.view) fitView(l);
    const {t0, t1} = ui.view, now = V.now, k = W / (t1 - t0), Xs = t => (t - t0) * k, f = v => v.toFixed(1);
    const fa = Math.max(now, t0), fut = fa < t1 ? segments(m, C.lines, r, fa, t1, now) : [], hard = hardOf(m, r);
    const past = !isDrive(r) && now > t0 ? m.samples.filter(s => s.t >= t0 - 10 * MIN && s.t <= Math.min(now, t1)) : [];
    if (!isDrive(r) && now > t0 && now <= t1) past.push({...m.live, t: now});
    const usage = series(m, r, past);
    let peak = Math.max(1, hard, usage.peak);
    for (const s of fut) peak = Math.max(peak, s.tot, s.items.length ? s.items[s.items.length - 1].x1 : 0);
    let tgt = peak * 1.1;
    if (ui.drag && ui.drag.type === 'layer') tgt = Math.max(tgt, el.ymaxT || 0);
    el.ymaxT = tgt;
    if (!el.ymax || el.ymaxR !== r) { el.ymax = tgt; el.ymaxR = r; }
    el.ymax += (tgt - el.ymax) * .3;
    if (Math.abs(tgt - el.ymax) < tgt * 2e-3 || reduced) el.ymax = tgt;
    else { cancelAnimationFrame(shapeRaf); shapeRaf = requestAnimationFrame(drawShape); }
    const Y = v => Hh - PB - v / el.ymax * (Hh - PB - PT), y = v => f(Y(v));
    let g = '';
    for (let d = clk.dayStart(t0) + DAY; d < t1; d += DAY) g += `<line x1="${f(Xs(d))}" x2="${f(Xs(d))}" y1="${PT - 8}" y2="${Hh - PB}" stroke="#1E1E23"/>`;
    const hrs = (t1 - t0) / H, per = W / hrs, step = [1, 2, 3, 6, 12].find(s => s * per >= 54) || 24;
    let ax = '';
    for (let t = Math.ceil(t0 / H) * H; t < t1; t += H) {
      const hh = clk.hours(t), x = Xs(t);
      g += `<line x1="${f(x)}" x2="${f(x)}" y1="${Hh - PB}" y2="${Hh - PB + (hh % step ? 2 : 4)}" stroke="${COL.guide}"/>`;
      if (hh % step || x < 14 || x > W - 14 || Math.abs(x - Xs(now)) < 22) continue;
      ax += `<text x="${f(x)}" y="${Hh - 3}" font-size="10.5" text-anchor="middle" fill="${hh === 0 ? COL.dim : COL.guide}">${hh === 0 ? WDC[clk.wday(t)] : pad2(hh)}</text>`;
    }
    g += `<g color="#9A9AA2">${trace(usage.parts, Xs, Y, y(0))}</g>`;
    const byL = new Map();
    for (const s of fut) for (const it of s.items) {
      let a = byL.get(it.l.key);
      if (!a) byL.set(it.l.key, a = {l: it.l, groups: []});
      const gl = a.groups[a.groups.length - 1], pc = {a: s.a, b: s.b, v0: it.v0, v1: it.v1, x1: it.x1};
      if (gl && gl[gl.length - 1].b === s.a) gl.push(pc); else a.groups.push([pc]);
    }
    const hits = [];
    let lay = '', lab = '', hand = '';
    for (const {l: L, groups} of byL.values()) {
      const sel = L.key === l.key;
      const kind = L.job ? 'run' : mine(L) ? 'you' : L.b.win.daily ? 'daily' : 'once';
      const fill = sel ? COL.sel : {run: '#2A2A30', you: 'url(#pYou)', daily: 'url(#pDaily)', once: 'url(#pOnce)'}[kind];
      const edge = sel ? COL.acc : kind === 'run' || kind === 'you' ? COL.fg : COL.dim;
      const op = ui.find && !sel && !found(L) ? .25 : 1;
      for (const gp of groups) {
        const px = gp.map(p => ({x0: Xs(p.a), x1: Xs(p.b), yt: Y(p.v1), yx: Y(p.x1), yb: Y(p.v0), bk: p.v1 - p.v0}));
        const gs = gp[0].a, ge = gp[gp.length - 1].b, ji = L.job ? jobIv(L.job, now) : null;
        const occ = ji && ji.s <= gs + 1 && ji.e >= ge - 1 ? ji : (L.b ? ivsOfBooking(L.b, gs - DAY, ge + DAY).find(iv => iv.s <= gs + 1 && iv.e >= ge - 1) : null) || {s: gs, e: ge};
        const bkAny = px.some(p => p.bk > 1e-9);
        if (bkAny) {
          let d = `M${f(px[0].x0)} ${f(px[0].yb)}`;
          for (const p of px) d += `L${f(p.x0)} ${f(p.yt)}L${f(p.x1)} ${f(p.yt)}`;
          for (let i = px.length - 1; i >= 0; i--) d += `L${f(px[i].x1)} ${f(px[i].yb)}L${f(px[i].x0)} ${f(px[i].yb)}`;
          let e = `M${f(px[0].x0)} ${f(px[0].yb)}`;
          for (const p of px) e += `L${f(p.x0)} ${f(p.yt)}L${f(p.x1)} ${f(p.yt)}`;
          e += `L${f(px[px.length - 1].x1)} ${f(px[px.length - 1].yb)}`;
          lay += `<g opacity="${op}"><path d="${d}Z" fill="${fill}" stroke="#000" stroke-width="1"/><path d="${e}" fill="none" stroke="${edge}" stroke-width="1"${kind === 'daily' && !sel ? ' stroke-dasharray="3 2"' : ''}/></g>`;
        }
        for (const p of px) if (p.yx < p.yt - .5) lay += `<rect x="${f(p.x0)}" y="${f(p.yx)}" width="${f(p.x1 - p.x0)}" height="${f(p.yt - p.yx)}" fill="url(#pEx)" stroke="${COL.y}" stroke-width="1" opacity="${op}"/>`;
        let best = null;
        for (const p of px) { const w = p.x1 - p.x0, hh = p.yb - p.yt; if (hh >= 12 && (!best || w > best.w)) best = {p, w}; }
        if (best && op === 1) {
          const n = Math.floor((best.w - 8) / 6.3), t = n >= L.name.length ? L.name : n >= 5 ? L.name.slice(0, n - 1) + '…' : '';
          if (t) {
            const x = best.p.x0 + 4, yy = (best.p.yt + best.p.yb) / 2 + 3.5;
            lab += `<rect x="${f(x - 2)}" y="${f(yy - 9)}" width="${f(t.length * 6.3 + 4)}" height="12" fill="#000" fill-opacity=".75"/><text x="${f(x)}" y="${f(yy)}" font-size="10.5" fill="${sel ? COL.acc : COL.fg}">${esc(t)}</text>`;
          }
        }
        const cs = !L.job && Math.abs(gs - occ.s) < 1 && occ.s >= now, ce = Math.abs(ge - occ.e) < 1;
        if (sel) {
          const f0 = px[0], fl = px[px.length - 1], mh = p => [Math.min(p.yb - 2, (p.yt + p.yb) / 2 + 7), Math.max(p.yt + 2, (p.yt + p.yb) / 2 - 7)];
          if (cs) { const [a, b] = mh(f0); hand += `<line x1="${f(f0.x0)}" x2="${f(f0.x0)}" y1="${f(a)}" y2="${f(b)}" stroke="${COL.acc}" stroke-width="3"/>`; }
          if (ce) { const [a, b] = mh(fl); hand += `<line x1="${f(fl.x1)}" x2="${f(fl.x1)}" y1="${f(a)}" y2="${f(b)}" stroke="${COL.acc}" stroke-width="3"/>`; }
          let wp = px[0];
          for (const p of px) if (p.x1 - p.x0 > wp.x1 - wp.x0) wp = p;
          if (bkAny) { const cx = (Math.max(0, wp.x0) + Math.min(W, wp.x1)) / 2; hand += `<line x1="${f(cx - 9)}" x2="${f(cx + 9)}" y1="${f(wp.yt)}" y2="${f(wp.yt)}" stroke="${COL.acc}" stroke-width="3"/>`; }
        }
        hits.push({l: L, sel, px, cs, ce, bk: bkAny, occ});
      }
    }
    let ov = '', ol = '';
    for (const s of fut) {
      const v = bookedColor(s.tot, s.ceil, s.hard);
      if (!v) continue;
      const x0 = Xs(s.a), w = Xs(s.b) - x0, top = Math.min(s.tot, s.hard);
      if (top > s.ceil) ov += `<rect x="${f(x0)}" y="${y(top)}" width="${f(w)}" height="${f(Y(s.ceil) - Y(top))}" fill="${(bookedColor(top, s.ceil, s.hard) || v).c}" fill-opacity=".5"/>`;
      if (s.tot > s.hard + EPS) ov += `<rect x="${f(x0)}" y="${y(s.tot)}" width="${f(w)}" height="${f(Y(Math.max(s.hard, s.ceil)) - Y(s.tot))}" fill="${COL.r}" fill-opacity=".55"/>`;
      ov += `<line x1="${f(x0)}" x2="${f(x0 + w)}" y1="${y(s.tot)}" y2="${y(s.tot)}" stroke="${v.c}" stroke-width="1.5"/>`;
    }
    let run = null;
    const rns = [];
    for (const s of fut) {
      const over = s.tot - s.ceil;
      if (over > EPS) { if (run && run.b === s.a) { run.b = s.b; if (over > run.max) { run.max = over; run.s = s; } } else rns.push(run = {a: s.a, b: s.b, max: over, s}); }
      else run = null;
    }
    for (const rn of rns) {
      if (Xs(rn.b) - Xs(rn.a) < 18) continue;
      const s = rn.s, x = clamp((Xs(s.a) + Xs(s.b)) / 2, 14, W - 20);
      ol += `<text x="${f(x)}" y="${f(Math.max(10, Y(s.tot) - 4))}" font-size="10.5" fill="${bookedColor(s.tot, s.ceil, s.hard).c}" text-anchor="middle">+${n1(rn.max)}</text>`;
    }
    let cd = '';
    const cs = segments(m, C.lines, r, t0, t1, now);
    cs.forEach((s, i) => { cd += (i ? `V${y(s.ceil)}` : `M0 ${y(s.ceil)}`) + `H${f(Xs(s.b))}`; });
    let lines = `<line x1="0" x2="${W}" y1="${y(hard)}" y2="${y(hard)}" stroke="${COL.guide}" stroke-dasharray="1 2"/><path d="${cd}" fill="none" stroke="${COL.fg}" stroke-width="1"/><line x1="0" x2="${W}" y1="${y(0)}" y2="${y(0)}" stroke="#2A2A30"/>`;
    const cEnd = cs.length ? cs[cs.length - 1].ceil : hw.ceilAt(m, r, t1);
    lines += `<text x="${W - 2}" y="${f(Y(cEnd) - 3)}" font-size="10" fill="${COL.dim}" text-anchor="end">${n1(cEnd)}</text>`;
    if (Math.abs(Y(hard) - Y(cEnd)) > 10) lines += `<text x="${W - 2}" y="${f(Y(hard) - 3)}" font-size="10" fill="${COL.guide}" text-anchor="end">${n1(hard)}</text>`;
    let nl = '';
    if (now >= t0 && now <= t1) nl = `<line x1="${f(Xs(now))}" x2="${f(Xs(now))}" y1="${PT - 8}" y2="${Hh - PB + 4}" stroke="${COL.fg}"/><text x="${f(Xs(now))}" y="${Hh - 3}" font-size="10.5" text-anchor="middle" fill="${COL.fg}">${clk.hm(now)}</text>`;
    let hv = '';
    const hov = ui.hover;
    if (hov && !ui.drag && hov.t >= t0 && hov.t <= t1) {
      const x = Xs(hov.t);
      let t, col = COL.dim;
      if (hov.t < now) {
        const sm = closestSample(past, hov.t);
        if (sm && reading(m, r, sm) != null) t = `${clk.hm(sm.t)} ${n1(reading(m, r, sm))}`;
      }
      else { const s = fut.find(s => s.a <= hov.t && hov.t < s.b); if (s) { t = `${when(m, hov.t)} ${n1(s.tot)}/${n1(s.ceil)}`; const v = bookedColor(s.tot, s.ceil, s.hard); if (v) col = v.c; } }
      if (t) {
        const right = x < W - 120;
        hv = `<line x1="${f(x)}" x2="${f(x)}" y1="${PT - 8}" y2="${Hh - PB}" stroke="${COL.guide}"/><rect x="${f(right ? x + 3 : x - t.length * 6.3 - 7)}" y="1" width="${f(t.length * 6.3 + 4)}" height="13" fill="#000"/><text x="${f(right ? x + 5 : x - 5)}" y="11" font-size="10.5" fill="${col}" text-anchor="${right ? 'start' : 'end'}">${t}</text>`;
      }
    }
    svg.innerHTML = g + lay + ov + lines + nl + lab + ol + hand + ax + hv;
    Object.assign(el, {hits, sk: k, sY: Y, sH: Hh - PB - PT});
  }

  const selLine = () => C.lines && C.lines.find(l => l.key === ui.sel) || null;
  function msg(html, persist) { ui.msg = {html, t: performance.now(), persist}; renderToast(); }
  function renderToast() {
    let h = '';
    const ref = V.refusal, shown = ref && ui.sel === ref.key && rowEls.get(ref.key) && rowEls.get(ref.key)._open;
    if (ui.confirm) { const l = C.lines.find(x => x.key === ui.confirm); h = `<span style="color:${COL.acc}">${ic('drop')} ${esc(l ? l.name : '')}${l && l.job ? ' ' + ic('run') : ''} ?</span><button type="button" data-act="yes">y</button><button type="button" data-act="no">n</button>`; }
    else if (ref && !shown) h = `<span style="color:${COL.y}">${esc(ref.text)}</span>`;
    else if (ui.msg && (ui.msg.persist || performance.now() - ui.msg.t < 4500)) h = ui.msg.html;
    if (toastEl._h !== h) { toastEl.innerHTML = h; toastEl._h = h; }
    toastEl.classList.toggle('on', !!h);
  }
  function clashHTML(c) { return `<span style="color:${c.col}">${isDrive(c.r) ? esc(label(mach(c.m), c.r)) : ic(RI[c.r])} +${n1(c.max)}</span> <span class="dim">${span(mach(c.m), c.s, c.e)}</span>`; }
  function defaultRes(l) {
    const cl = (C.lineClash[l.key] || []).slice().sort((a, b) => b.k - a.k)[0];
    if (cl) return cl.r;
    const m = M(l);
    return resOf(m).filter(r => lineAmt(l, r) > 0).sort((a, b) => lineAmt(l, b) / (hardOf(m, b) || 1) - lineAmt(l, a) / (hardOf(m, a) || 1))[0] || 'cores';
  }
  function select(key, opts = {}) {
    if (document.activeElement && document.activeElement.matches('input[data-f]')) document.activeElement.blur();
    ui.confirm = null; ui.sel = key; ui.hover = null;
    const l = selLine();
    if (l) {
      ui.res = opts.r || defaultRes(l); ui.view = null; fitView(l);
      if (opts.t && (opts.t < ui.view.t0 || opts.t > ui.view.t1)) { const w = ui.view.t1 - ui.view.t0; ui.view = {t0: opts.t - w * .3, t1: opts.t + w * .7}; }
    }
    if (l && minimized.has(l.machine)) setMinimized([M(l)], false);
    else { renderRows(false); renderToast(); }
    requestAnimationFrame(drawShape);
    const el = key && rowEls.get(key);
    if (el && opts.scroll !== false) setTimeout(() => el.scrollIntoView({block: 'nearest', behavior: reduced ? 'auto' : 'smooth'}), 240);
  }
  function move(d) {
    const ks = orderedKeys();
    if (!ks.length) return;
    const i = ks.indexOf(ui.sel);
    select(i < 0 ? (d > 0 ? ks[0] : ks[ks.length - 1]) : ks[clamp(i + d, 0, ks.length - 1)]);
  }

  function whenShort(l) {
    const m = M(l);
    if (l.job) return '–' + when(m, l.job.end);
    return l.b.win.daily ? `${ic('daily')} ${hmOff(l.b.win.at)}–${hmOff(l.b.win.at + l.b.win.len)}` : span(m, l.b.win.s, l.b.win.e);
  }
  function edit(l, edits, extra = '', wait) {
    const before = new Set((C.lineClash[l.key] || []).map(c => c.r + c.s));
    if (Object.keys(edits).length) store.change(l.machine, l.key, edits, wait);
    const nl = C.lines.find(x => x.key === l.key) || l;
    if (ui.sel === nl.key) { ensureInView(nl); drawShape(); }
    const cl = C.lineClash[nl.key] || [];
    let h = `${esc(nl.name)} <span class="dim">${extra || whenShort(nl)}</span>`;
    if (cl.length) h += ' · ' + cl.slice(0, 3).map(clashHTML).join(' · ');
    else if (before.size) h += ` · <span class="dim">${ic('ok')}</span>`;
    msg(h);
  }
  function amtEdits(l, r, v) {
    const edits = {};
    for (const c of [l.b, l.job]) {
      if (c && (!isDrive(r) || onDrive(c, r))) edits[c.id] = {[isDrive(r) ? 'disk' : r]: v};
    }
    return edits;
  }
  function endEdits(l, ne) {
    const e = {[l.job.id]: {end: ne}}, dd = ne - l.job.end;
    if (l.b) e[l.b.id] = l.b.win.daily ? {len: clamp(l.b.win.len + dd, Q, DAY)} : {end: ne};
    return e;
  }
  const winEdits = (l, w) => ({[l.b.id]: w.daily ? {kind: 'daily', at: w.at, len: w.len} : {kind: 'booking', start: w.s, end: w.e}});

  function nudge(d) {
    const l = selLine();
    if (!l) return move(1);
    if (l.job) return msg(`${esc(l.name)} <span class="dim">${ic('run')} ${when(M(l), l.job.started)} ·</span> [ ]`);
    const w = l.b.win;
    edit(l, winEdits(l, w.daily ? {daily: true, at: w.at + d, len: w.len} : {s: w.s + d, e: w.e + d}));
  }
  function stretch(d) {
    const l = selLine();
    if (!l) return;
    if (l.job) return edit(l, endEdits(l, Math.max(V.now + Q, Math.round((l.job.end + d) / Q) * Q)));
    const w = l.b.win;
    edit(l, winEdits(l, w.daily ? {daily: true, at: w.at, len: clamp(w.len + d, Q, DAY)} : {s: w.s, e: Math.max(Math.max(w.s, V.now) + Q, w.e + d)}));
  }
  function amount(dir, big) {
    const l = selLine();
    if (!l) return;
    const r = ui.res, m = M(l);
    if (!resOf(m).includes(r) || isDrive(r) && !onDrive(l.b, r) && !onDrive(l.job, r)) return;
    const v = Math.max(0, Math.round((lineAmt(l, r) + dir * RSTEP[r] * (big ? 4 : 1)) / RSTEP[r]) * RSTEP[r]);
    edit(l, amtEdits(l, r, v), `${ic(RI[r])} ${n1(v)}`);
  }
  function askDrop() {
    const l = selLine();
    if (!l) return;
    if (!l.b) return msg(`${esc(l.name)} <span class="dim">${ic('run')} · no booking</span>`);
    ui.confirm = l.key; renderRows(false); renderToast();
  }
  async function confirmDrop(yes) {
    const key = ui.confirm; ui.confirm = null;
    const l = C.lines.find(x => x.key === key);
    if (!yes || !l) { renderRows(false); return renderToast(); }
    const ks = orderedKeys(), i = ks.indexOf(key);
    renderRows(false); renderToast();
    const r = await store.drop(l.machine, l.b.id, key);
    if (!r || r.error) return;
    if (l.job) ui.sel = 'j' + l.job.id;
    else { const rest = orderedKeys(); ui.sel = rest[Math.min(i, rest.length - 1)] || null; }
    ui.view = null;
    const nl = selLine(); if (nl) fitView(nl);
    renderAll(true);
    msg(`${ic('drop')} ${esc(l.name)} <span class="dim">· u</span>`);
  }
  async function doUndo() {
    const r = await store.undo();
    if (!r) return;
    if (r.error) return msg(`<span class="dim">${ic('undo')} ${esc(r.error)}</span>`);
    const l = selLine(); if (l) ensureInView(l);
    renderAll(true);
    msg(`<span class="dim">${ic('undo')}</span> ${esc(r.did.replace(/^undid: /, ''))}`);
  }

  function whenText(b, m) {
    const w = b.win, clk = m.clk;
    if (w.daily) return `daily ${hmOff(w.at)} ${durIn(w.len)}`;
    const dd = Math.round((clk.dayStart(w.s) - clk.dayStart(V.now)) / DAY);
    const day = dd === 0 ? 'today' : dd === 1 ? 'tomorrow' : dd > 0 && dd < 7 ? WD[clk.wday(w.s)] : clk.iso(w.s);
    return `${day} ${clk.hm(w.s)} ${durIn(w.e - w.s)}`;
  }
  async function newBooking() {
    const sl = selLine(), m = sl ? M(sl) : live()[0];
    if (!m) return;
    const last = [...C.lines].reverse().find(l => mine(l) && l.b);
    const s = Math.ceil((V.now + MIN) / Q) * Q;
    const body = {start: s / 1000, secs: 7200, cpu: last ? last.b.cores : 4, ram: last ? last.b.ram : 8};
    if (m.gpu && last && last.b.gpu) body.gpu = last.b.gpu;
    if (!body.cpu && !body.ram && !body.gpu) body.cpu = 4;
    const r = await store.create(m.id, body);
    if (!r || r.error || !r.key) return;
    ui.freeze = orderedKeys();
    select(r.key);
    renderAll(true);
    const el = rowEls.get(r.key), i = el && el.querySelector('input[data-f="name"]');
    if (i) { i.focus(); i.select(); }
    msg(`${ic('new')} ${ic('you')} <span class="dim">${esc(m.id)}</span>`);
  }

  function applyField(inp) {
    const row = inp.closest('.row'), l = row && C.lines.find(x => x.key === row.dataset.key);
    if (!l) return;
    const f = inp.dataset.f, v = inp.value, m = M(l);
    let ok = true, e = null, wait = null;
    if (RES.includes(f)) {
      const x = parseFloat(v.replace(',', '.'));
      ok = x >= 0 && x < 1000;
      if (ok) { e = amtEdits(l, f, x); ui.res = f; wait = undefined; }
    } else if (f === 'when') {
      const w = hw.parseWhen(v, l.b, m.clk, V.now);
      ok = !!w && (w.daily === l.b.win.daily || !l.job && (w.daily || w.dated));
      if (ok) e = winEdits(l, w);
    } else if (f === 'end') {
      const x = hw.parseEnd(v, l.job, m.clk, V.now);
      ok = x != null;
      if (ok) e = endEdits(l, x);
    } else if (f === 'name') {
      ok = NAME.test(v.trim());
      if (ok) e = {[l.b.id]: {name: v.trim()}};
    } else if (f === 'note') e = {[l.b.id]: {note: v}};
    inp.style.color = ok ? '' : COL.dim;
    if (!e) return;
    if (f === 'name' || f === 'note') store.change(l.machine, l.key, e, null);
    else edit(l, e, RES.includes(f) ? `${ic(RI[f])} ${n1(e[Object.keys(e)[0]][isDrive(f) ? 'disk' : f])}` : '', wait);
  }

  const findIn = $('#findin');
  function openFind() { ui.finding = true; $('#findw').classList.add('on'); findIn.focus(); findIn.select(); }
  function closeFind(clear) { ui.finding = false; if (clear) { ui.find = ''; findIn.value = ''; } $('#findw').classList.toggle('on', !!ui.find); findIn.blur(); renderRows(true); drawShape(); }
  on(findIn, 'input', () => { ui.find = findIn.value.trim(); renderRows(false); drawShape(); });
  function setHelp(v) { ui.help = v; $('#help').classList.toggle('on', v); }
  function setRes(r) { const l = selLine(); if (!l || !resOf(M(l)).includes(r)) return; ui.res = r; renderRows(false); drawShape(); }
  function pan(dir) { const v = ui.view; if (!v) return; const w = v.t1 - v.t0, d = dir * w * .25; v.t0 += d; v.t1 += d; drawShape(); }
  function nextIssue() {
    const is = issuesList();
    if (!is.length) return msg(`<span class="dim">${ic('ok')}</span>`);
    const cur = is.findIndex(i => i.key === ui.sel && i.r === ui.res);
    const it = is[(cur + 1) % is.length];
    select(it.key, {r: it.r, t: it.t});
  }
  function openHistory() { history.open(selLine()?.machine || live()[0]?.id); }

  on(document, 'keydown', e => {
    if (histEl.open || histEl.contains(e.target)) return;
    const t = e.target, k = e.key;
    const undo = (e.ctrlKey || e.metaKey) && k.toLowerCase() === 'z' && !e.shiftKey;
    if (t.matches('select') && k !== 'Escape' && !undo) return;
    if (V.refusal && !['Shift', 'Control', 'Alt', 'Meta'].includes(k)) store.clearRefusal();
    if (ui.help) { setHelp(false); e.preventDefault(); return; }
    if (t === findIn) {
      if (k === 'Escape') { e.preventDefault(); closeFind(true); }
      else if (k === 'Enter' || k === 'ArrowDown') { e.preventDefault(); closeFind(false); const ks = orderedKeys(live()); if (ks.length) select(ks[0]); }
      return;
    }
    if (t.matches && t.matches('input[data-f]')) {
      if (k === 'Enter') { e.preventDefault(); t.blur(); }
      else if (k === 'Escape') { e.preventDefault(); const row = t.closest('.row'); if (row) store.discard(row.dataset.key); t.blur(); }
      else if ((k === 'ArrowUp' || k === 'ArrowDown') && RES.includes(t.dataset.f)) {
        e.preventDefault();
        const st = RSTEP[t.dataset.f] * (e.shiftKey ? 4 : 1);
        t.value = n1(Math.max(0, (parseFloat(t.value) || 0) + (k === 'ArrowUp' ? st : -st)));
        applyField(t);
      } else if (k === 'Tab') {
        const row = t.closest('.row'), ord = ['name', 'when', 'end', ...RES, 'note'];
        const all = [...row.querySelectorAll('input[data-f]')].filter(i => i.offsetParent).sort((a, b) => ord.indexOf(a.dataset.f) - ord.indexOf(b.dataset.f));
        const i = all.indexOf(t), n = all[(i + (e.shiftKey ? -1 : 1) + all.length) % all.length];
        e.preventDefault(); n.focus(); n.select();
      }
      return;
    }
    if (e.ctrlKey || e.metaKey || e.altKey) { if (undo) { e.preventDefault(); doUndo(); } return; }
    if (ui.confirm) { e.preventDefault(); confirmDrop(k === 'y' || k === 'Y'); return; }
    if (k === 'Enter' && t.closest('button')) return;
    const A = {
      j: () => move(1), ArrowDown: () => move(1), k: () => move(-1), ArrowUp: () => move(-1),
      g: () => { const ks = orderedKeys(); if (ks.length) select(ks[0]); }, G: () => { const ks = orderedKeys(); if (ks.length) select(ks[ks.length - 1]); },
      h: () => nudge(-Q), l: () => nudge(Q), H: () => nudge(-H), L: () => nudge(H),
      ArrowLeft: () => nudge(e.shiftKey ? -H : -Q), ArrowRight: () => nudge(e.shiftKey ? H : Q),
      '[': () => stretch(-Q), ']': () => stretch(Q), '{': () => stretch(-H), '}': () => stretch(H),
      '1': () => setRes('cores'), '2': () => setRes('ram'), '3': () => setRes('gpu'), '4': () => setRes('disk'), '5': () => setRes('hdd1'), '6': () => setRes('hdd2'),
      '+': () => amount(1, false), '=': () => amount(1, false), '-': () => amount(-1, false), '_': () => amount(-1, true),
      e: () => { const l = selLine(); if (!l) return move(1); const el = rowEls.get(l.key), i = el && el.querySelector('input[data-f="when"], input[data-f="end"]'); if (i) { i.focus(); i.select(); } },
      Enter: () => { const l = selLine(); if (!l) move(1); else A.e(); },
      n: newBooking, d: askDrop, u: doUndo,
      ',': () => pan(-1), '.': () => pan(1), '!': nextIssue, f: () => history.open(), t: openHistory,
      '/': openFind, '?': () => setHelp(true),
      Escape: () => { if (ui.find) closeFind(true); else if (ui.sel) select(null); },
    };
    const fn = A[k];
    if (fn) { e.preventDefault(); fn(); }
  });

  on(fleetEl, 'change', e => {
    if (!e.target.matches('select.drive')) return;
    const l = selLine();
    if (!l?.b || l.job) return;
    ui.res = e.target.value;
    edit(l, {[l.b.id]: {diskTarget: ui.res}}, esc(label(M(l), ui.res)), 0);
  });
  on(document, 'focusin', e => { const t = e.target; if (t.matches && t.matches('input[data-f]')) { t._key = (t.closest('.row') || {dataset: {}}).dataset.key; if (!ui.freeze) ui.freeze = orderedKeys(); if (RES.includes(t.dataset.f)) setRes(t.dataset.f); } });
  on(document, 'focusout', e => {
    const t = e.target;
    if (!(t.matches && t.matches('input[data-f]'))) return;
    if (t._key) store.commit(t._key);
    const nx = e.relatedTarget;
    if (nx && nx.matches && nx.matches('input[data-f]')) return;
    if (ui.freeze && !ui.drag) { ui.freeze = null; recompute(); renderAll(true); }
  });
  on(document, 'input', e => { if (e.target.matches('input[data-f]')) applyField(e.target); });

  on(document, 'click', e => {
    const b = e.target.closest('button');
    if (!b || !root.contains(b)) return;
    const act = b.dataset.act;
    if (act === 'yes') return confirmDrop(true);
    if (act === 'no') return confirmDrop(false);
    if (act === 'drop') return askDrop();
    if (act === 'undo') return doUndo();
    if (b.dataset.res) return setRes(b.dataset.res);
    if (b.closest('.marks') && b.dataset.key) return select(b.dataset.key, {r: b.dataset.r, t: +b.dataset.t || 0});
    if (b.classList.contains('trends')) return history.open(b.closest('.mach').dataset.m, null, 6 * H);
    if (b.closest('.tp')) {
      const el = b.closest('.mach');
      return history.open(el.dataset.m, el.runs[b.dataset.run]);
    }
    if (b.id === 'bfind') return openFind();
    if (b.id === 'bhist') return openHistory();
    if (b.id === 'bruns') return history.open();
    if (b.id === 'summary' || b.id === 'details') {
      setMinimized(V.machines, b.id === 'summary');
      window.scrollTo(0, 0);
      return;
    }
    if (b.dataset.expand || b.classList.contains('mn')) {
      const id = b.dataset.expand || b.closest('.mach').dataset.m;
      setMinimized([mach(id)], !b.dataset.expand);
      const target = frEls.get(id) || machEls.get(id);
      (target.querySelector('.mn') || target).focus({preventScroll: true});
      if (b.dataset.expand || !e.detail) target.scrollIntoView({block: 'nearest'});
      return;
    }
    if (b.id === 'bnew') return newBooking();
    if (b.id === 'bhelp') return setHelp(true);
  });
  on($('#help'), 'click', () => setHelp(false));
  on(document, 'pointerdown', () => { if (V.refusal) store.clearRefusal(); tipEl.style.display = 'none'; });

  on(fleetEl, 'pointerdown', e => {
    const ln = e.target.closest('.ln');
    if (!ln || e.button) return;
    const row = ln.closest('.row');
    if (!row || row._leaving) return;
    const key = row.dataset.key;
    if (e.target.closest('input')) return;
    const a = e.target.closest('.a');
    e.preventDefault();
    if (ui.sel === key) {
      if (a) { const i = a.querySelector('input'); if (i) { setRes(a.dataset.r); i.focus(); i.select(); } return; }
      select(null);
    } else select(key, {r: a ? a.dataset.r : undefined});
  });

  function ptr(e, el) { const r = el.getBoundingClientRect(); return {x: e.clientX - r.left, y: e.clientY - r.top}; }
  function hitShape(el, p, touch) {
    const tx = touch ? 14 : 6, ty = touch ? 12 : 5;
    const hs = [...(el.hits || [])].sort((a, b) => (a.sel ? 1 : 0) - (b.sel ? 1 : 0));
    for (let n = hs.length - 1; n >= 0; n--) {
      const h = hs[n], f0 = h.px[0], fl = h.px[h.px.length - 1];
      if (p.x < f0.x0 - tx || p.x > fl.x1 + tx) continue;
      for (const pc of h.px) {
        const inX = p.x >= pc.x0 - (pc === f0 ? tx : 0) && p.x <= pc.x1 + (pc === fl ? tx : 0);
        if (!inX) continue;
        if (p.y < Math.min(pc.yt, pc.yx) - ty || p.y > pc.yb + 1) continue;
        let mode = 'move';
        const ex = Math.min(tx, Math.max(3, (fl.x1 - f0.x0) / 3));
        if (h.sel && h.cs && Math.abs(p.x - f0.x0) <= ex) mode = 'start';
        else if (h.sel && h.ce && Math.abs(p.x - fl.x1) <= ex) mode = 'end';
        else if (h.sel && h.bk && Math.abs(p.y - pc.yt) <= ty && pc.bk > 1e-9) mode = 'amt';
        if (h.l.job && (mode === 'move' || mode === 'start')) mode = 'locked';
        return {...h, mode};
      }
    }
    return null;
  }
  const CUR = {move: 'grab', start: 'ew-resize', end: 'ew-resize', amt: 'ns-resize', locked: 'default'};
  on(fleetEl, 'pointerdown', e => {
    const svg = e.target.closest('.shape');
    if (!svg || e.button) return;
    const row = svg.closest('.row'), el = rowEls.get(row.dataset.key);
    if (!el || row.dataset.key !== ui.sel) return;
    const p = ptr(e, svg), h = hitShape(el, p, e.pointerType !== 'mouse');
    e.preventDefault();
    const pan0 = () => { ui.drag = {type: 'pan', el, svg, x0: p.x, v0: {...ui.view}, moved: false}; svg.setPointerCapture(e.pointerId); };
    if (!h) return pan0();
    if (!h.sel) { select(h.l.key, {r: ui.res}); return; }
    if (h.mode === 'locked') return pan0();
    const l = selLine(), r = ui.res;
    ui.drag = {type: 'layer', el, svg, l, key: l.key, mode: h.mode, x0: p.x, y0: p.y, k: el.sk, ymax: el.ymax, sH: el.sH, r,
      orig: {win: l.b ? {...l.b.win} : null, amt: lineAmt(l, r), jend: l.job ? l.job.end : 0}, occ: h.occ, moved: false};
    ui.freeze = orderedKeys();
    svg.setPointerCapture(e.pointerId);
    svg.style.cursor = h.mode === 'move' ? 'grabbing' : CUR[h.mode];
  });
  on(fleetEl, 'pointermove', e => {
    const d = ui.drag, svg = e.target.closest && e.target.closest('.shape');
    if (!d) {
      if (!svg) return;
      const el = rowEls.get(svg.closest('.row').dataset.key);
      if (!el || !ui.view || !el.sk) return;
      const p = ptr(e, svg);
      ui.hover = {t: ui.view.t0 + p.x / el.sk};
      if (e.pointerType === 'mouse') { const h = hitShape(el, p, false); svg.style.cursor = h ? (h.sel ? CUR[h.mode] : 'pointer') : 'default'; }
      drawShape();
      return;
    }
    const p = ptr(e, d.svg);
    if (Math.abs(p.x - d.x0) > 2 || Math.abs(p.y - (d.y0 || 0)) > 2) d.moved = true;
    if (d.type === 'pan') { const dt = (p.x - d.x0) / d.el.sk; ui.view = {t0: d.v0.t0 - dt, t1: d.v0.t1 - dt}; drawShape(); return; }
    const ed = dragApply(d, p, e.shiftKey);
    if (!ed) return;
    store.change(d.l.machine, d.key, ed, null);
    const nl = C.lines.find(x => x.key === d.key) || d.l, cl = C.lineClash[nl.key] || [];
    const lbl = d.mode === 'amt' ? `${ic(RI[d.r])} ${n1(lineAmt(nl, d.r))}` : whenShort(nl);
    msg(`${esc(nl.name)} <span class="dim">${lbl}</span>${cl.length ? ' · ' + cl.slice(0, 3).map(clashHTML).join(' · ') : ''}`, true);
  });
  function dragApply(d, p, fine) {
    const g = (fine ? 5 : 15) * MIN, dt = (p.x - d.x0) / d.k, sn = t => Math.round(t / g) * g;
    const l = d.l, o = d.orig, now = V.now;
    if (d.mode === 'amt') {
      const r = d.r, units = -(p.y - d.y0) * d.ymax / d.sH;
      return amtEdits(l, r, Math.max(0, Math.round((o.amt + units) / RSTEP[r]) * RSTEP[r]));
    }
    if (l.job) {
      if (d.mode !== 'end') return null;
      const ne = Math.max(now + Q, sn(o.jend + dt)), e = {[l.job.id]: {end: ne}};
      if (l.b) e[l.b.id] = o.win.daily ? {len: clamp(o.win.len + (ne - o.jend), Q, DAY)} : {end: ne};
      return e;
    }
    const w = o.win;
    if (w.daily) {
      const occS = d.occ.s, occE = d.occ.e;
      if (d.mode === 'move') { const ns = sn(occS + dt); return {[l.b.id]: {at: w.at + ns - occS, len: w.len}}; }
      if (d.mode === 'end') return {[l.b.id]: {at: w.at, len: clamp(sn(occE + dt) - occS, Q, DAY)}};
      const ns = Math.min(sn(occS + dt), occE - Q), len = clamp(occE - ns, Q, DAY);
      return {[l.b.id]: {at: w.at + (occE - len) - occS, len}};
    }
    if (d.mode === 'move') { const len = w.e - w.s; let s = sn(w.s + dt); if (s + len < now + Q) s = Math.ceil((now + Q - len) / g) * g; return {[l.b.id]: {start: s, end: s + len}}; }
    if (d.mode === 'start') return {[l.b.id]: {start: Math.min(Math.max(sn(w.s + dt), Math.floor(now / g) * g), w.e - Q), end: w.e}};
    return {[l.b.id]: {start: w.s, end: Math.max(sn(w.e + dt), Math.max(w.s, now) + Q)}};
  }
  function endDrag() {
    const d = ui.drag;
    if (!d) return;
    ui.drag = null;
    d.svg.style.cursor = '';
    if (d.type === 'pan') { drawShape(); return; }
    ui.freeze = null;
    store.commit(d.key);
    recompute(); renderAll(true);
    const l = C.lines.find(x => x.key === d.key) || d.l;
    if (d.moved) edit(l, {}, d.mode === 'amt' ? `${ic(RI[d.r])} ${n1(lineAmt(l, d.r))}` : '');
    else msg('');
  }
  on(fleetEl, 'pointerup', endDrag);
  on(fleetEl, 'pointercancel', endDrag);
  on(fleetEl, 'pointerleave', () => { if (!ui.drag && ui.hover) { ui.hover = null; drawShape(); } });
  on(fleetEl, 'pointerout', e => { if (!ui.drag && ui.hover && e.target.closest && e.target.closest('.shape') && !(e.relatedTarget && e.relatedTarget.closest && e.relatedTarget.closest('.shape'))) { ui.hover = null; drawShape(); } });

  on(document, 'pointerover', e => {
    if (e.pointerType !== 'mouse') return;
    const t = e.target.closest && e.target.closest('[data-tip]');
    if (!t || !t.dataset.tip) { tipEl.style.display = 'none'; return; }
    tipEl.textContent = t.dataset.tip;
    tipEl.style.display = 'block';
    const r = t.getBoundingClientRect(), w = tipEl.offsetWidth;
    tipEl.style.left = clamp(r.left + r.width / 2 - w / 2, 8, innerWidth - w - 8) + 'px';
    tipEl.style.top = (r.bottom + 6 + tipEl.offsetHeight > innerHeight ? r.top - tipEl.offsetHeight - 6 : r.bottom + 6) + 'px';
  });

  function helpHTML() {
    const sw = c => `<span class="sw" style="background:${c}"></span>`;
    const keys = [['j k ↓ ↑', 'open next, previous line; g G first, last; esc close'], ['h l ← →', '15 min sooner, later; shift 1 h'], ['[ ]  { }', 'end 15 min earlier, later; 1 h'],
      ['1 2 3 4 5 6', `${RN.cores}, RAM, GPU, home drive, first HDD, second HDD`], ['+ −', 'more, less of that resource; shift 4 steps'], ['e  enter', 'type the window: 19:30 2h · fri 9:00 3h · tomorrow 8-12 · daily 0:00 12h'],
      ['n', 'new booking for you'], ['d', 'drop the booking (y / n); a running job keeps running'], ['u', 'undo'], [', .', 'pan the shape'],
      ['!', 'next thing that needs a look'], ['t', 'usage history · ← → step through readings'], ['f', 'recent runs across machines'], ['/', 'find'],
      ['pointer', 'drag a layer in time, pull its ends, pull its top; drag empty space to pan']];
    const lg = [['cpu', RN.cores], ['ram', 'RAM'], ['gpu', 'GPU memory'], ['disk', 'disk'], ['you', 'you, at the desk (grey: away)'], ['agent', 'an agent thread'],
      ['run', 'running'], ['hold', 'booked, window open'], ['booked', 'booked, later'], ['daily', 'daily'], ['ok', 'finished'], ['fail', 'failed'],
      ['over', 'over the ceiling'], ['up', 'uses more than booked'], ['late', 'past its expected end'], ['drop', 'drop'], ['undo', 'undo']];
    return `<dl>${keys.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('')}</dl>` +
      `<div class="lg">${lg.map(([i, t]) => `<span>${ic(i, '', i === 'fail' ? 'color:' + COL.r : '')}${t}</span>`).join('')}</div>` +
      `<div class="lg"><span>${sw(COL.y)}${sw(COL.o)} into your reserve, deeper is more orange</span><span>${sw(COL.r)} above the hardware, or a failed run</span>` +
      `<span>${sw(COL.y)} measured use from 70 %, or a job over its booking</span><span>${sw(COL.acc)} selection</span></div>` +
      `<div class="dim">Select a machine name to minimize it, or its summary row to expand it. Summary and Details apply to all machines.</div>
      <div class="dim">numerals: what agents can still book now, /what they may book in all. bar under them: measured use. choose the destination drive in the booking editor. strip: how full each machine is booked, 6 h back to 42 h ahead. running lines: used /booked; disk: written /booked. system: use no job accounts for.</div>`;
  }
  $('#helpbox').innerHTML = helpHTML();

  let lastRef = null;
  function onData() {
    recompute();
    if (V.refusal && V.refusal !== lastRef) ui.msg = null;
    lastRef = V.refusal;
    if (ui.sel && !C.lines.some(l => l.key === ui.sel)) { ui.sel = null; ui.confirm = null; }
    const typing = document.activeElement && document.activeElement.matches && document.activeElement.matches('input[data-f]');
    renderAll(!ui.drag && !ui.freeze && !typing);
  }
  const unsub = store.subscribe(onData);
  const tick = setInterval(renderToast, 1000);
  on(window, 'resize', () => renderAll(false));
  recompute();
  renderAll(false);
  return () => { history.destroy(); ac.abort(); unsub(); clearInterval(tick); cancelAnimationFrame(shapeRaf); root.classList.remove('multi'); root.innerHTML = ''; };
}
