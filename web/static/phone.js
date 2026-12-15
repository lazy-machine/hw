import * as hw from './hw.js';
import {RES, RI, RSTEP, resources as resOf, isDrive, onDrive, label, lineAmt, used, hardOf, segments as segs} from './drives.js';
import {historyDialog} from './history.js';

const {MIN, Q, H, DAY, COL, n1, esc, clamp, ic, pad2, dur, ivsOfBooking, meas, bookedColor, useColor, barColor, overAsk, ageText, shortOwner} = hw;
const NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;
const unit = r => r === 'cores' ? 'cores' : 'GB';
const shortName = (m, r) => r === 'cores' ? 'CPU' : label(m, r);
const editResources = (m, l) => resOf(m).filter(r => !isDrive(r) || onDrive(l.b, r) || onDrive(l.job, r));
const btn = (a, label, html, cls = '', attrs = '') => `<button data-a="${esc(a)}" aria-label="${esc(label)}" title="${esc(label)}" class="${cls}" ${attrs}>${html}</button>`;
const tool = (a, label, icon, attrs = '') => btn(a, label, ic(icon), 'iconbtn', attrs);
const warn = s => { const v = bookedColor(s.tot, s.ceil, s.hard); return v ? v.c : ''; };
const point = (r, a) => [r * Math.sin(a), -r * Math.cos(a)].map(v => v.toFixed(2)).join(' ');
const turn = 2 * Math.PI;
const arc = (r, a, b) => `M${point(r, a)} A${r} ${r} 0 ${b - a > Math.PI ? 1 : 0} 1 ${point(r, b)}`;
function ring(inner, outer, a, b) {
  b = Math.min(b, a + turn - .00001);
  return arc(outer, a, b) + ` L${point(inner, b)} A${inner} ${inner} 0 ${b - a > Math.PI ? 1 : 0} 0 ${point(inner, a)} Z`;
}

export function mount(root, store) {
  const ac = new AbortController(), on = (el, ev, fn) => el.addEventListener(ev, fn, {signal: ac.signal});
  document.title = 'hw';
  root.innerHTML = hw.ICONS + `<main>
<header class="barhead" id="homebar"><button class="action" data-a="history">${ic("late")} History</button><div class="tools"><time id="stamp"></time><button data-a="find" class="iconbtn" aria-label="Find booking">${ic('find')}</button><button data-a="help" class="iconbtn" aria-label="Help">?</button></div></header>
<header class="barhead" id="editbar"></header>
<div id="fleet" aria-label="Fleet capacity"></div>
<div id="capacity"></div>
<div id="work"><section id="day" aria-label="Capacity dial"><div class="datebar" id="datebar"></div><svg id="clockface" viewBox="-157 -157 314 314" aria-label="24 hour capacity dial"></svg><div class="dialfoot" id="dialfoot"></div></section>
<section id="ledger" aria-label="Bookings"></section><section id="edit" aria-label="Booking editor" hidden></section></div>
</main><div id="notice" role="status"></div>
<dialog id="hist" aria-label="Hardware history"></dialog>
<dialog id="dialog"><div class="linehead"><h2 id="modalTitle"></h2><button data-a="close" class="iconbtn" aria-label="Close">×</button></div><div id="modalBody"></div></dialog>`;
  const $ = s => root.querySelector(s);
  let V = store.view;
  const history = historyDialog($('#hist'), () => V);
  const ui = {machine: null, resource: 'gpu', day: null, edit: null, creating: false};
  const live = () => V.machines.filter(m => !m.error);
  const mach = id => V.machines.find(m => m.id === id);
  const current = () => { const m = mach(ui.machine); return m && !m.error ? m : live()[0] || null; };
  const lines = () => V.lines;
  const editing = () => ui.edit && lines().find(l => l.key === ui.edit) || null;
  const mine = l => l.owner === V.owner;
  const ownerIcon = who => ic(who === V.owner ? 'you' : 'agent');
  const today = m => m.clk.dayStart(V.now);

  function windowAt(l, day) {
    if (l.job) return l.cur;
    if (!l.b.win.daily) return {s: l.b.win.s, e: l.b.win.e};
    const s = day + l.b.win.at;
    return {s, e: s + l.b.win.len};
  }
  function openDay(l) {
    if (l.job || l.b.win.daily) return;
    const m = mach(l.machine);
    if (l.b.win.e <= ui.day || l.b.win.s >= ui.day + DAY) ui.day = m.clk.dayStart(Math.max(l.b.win.s, V.now));
  }
  function meter(value, hard, cap, color) {
    return `<span class="meter"><i style="width:${hard > 0 ? clamp(value / hard * 100, 0, 100) : 0}%;background:${color}"></i><b style="left:${hard > 0 ? clamp(cap / hard * 100, 0, 100) : 0}%"></b></span>`;
  }

  function renderFleet() {
    const m0 = current(), clk = m0 ? m0.clk : hw.clock(0);
    $('#stamp').innerHTML = (V.stale ? `<span class="old">${V.loaded ? ageText(V.age) : 'no answer'}</span>${V.loaded ? ' · ' : ''}` : '') + (V.loaded ? esc(clk.date(V.now) + ' · ' + clk.hm(V.now)) : '');
    let detail = '';
    $('#fleet').innerHTML = V.machines.map(m => {
      if (m.error) return `<section class="machine off"><div class="machinehead"><span class="mname">${ic('machine')}${esc(m.id)}</span><span class="marks na" title="${esc(m.error)}">no answer</span></div></section>`;
      const selected = m.id === (m0 && m0.id);
      const segments = Object.fromEntries(resOf(m).map(r => [r, segs(m, lines(), r, V.now, V.now + DAY, V.now)]));
      const over = Object.values(segments).flat().filter(warn).sort((a, b) => (bookedColor(b.tot, b.ceil, b.hard).k - bookedColor(a.tot, a.ceil, a.hard).k) || (b.tot - b.ceil) - (a.tot - a.ceil))[0];
      const ls = lines().filter(l => l.machine === m.id && l.job);
      const extra = ls.some(l => resOf(m).some(r => overAsk(r, used(l.job, r), lineAmt(l, r)))), late = ls.some(l => l.job.overdue);
      const marks = (over ? ic('over', '', 'color:' + warn(over)) : '') + (extra ? ic('up', '', 'color:' + COL.y) : '') + (late ? ic('late', '', 'color:' + COL.y) : '');
      if (selected) detail = capacity(m, segments);
      const quick = hw.RES.filter(r => segments[r]).map(r => {
        const s = segments[r][0], free = n1(s.ceil - s.tot);
        return btn('resource:' + m.id + ':' + r, `${m.id}, ${shortName(m, r)}, ${free} ${unit(r)} available`,
          ic(RI[r]) + free, '', `style="color:${warn(s) || 'inherit'}"`);
      }).join('');
      const high = m.live.io_pressure?.high;
      return `<section class="machine"><div class="machinehead">${btn('machine:' + m.id, 'Select ' + m.id + (high ? ', high I/O stalls' : ''), ic('machine') + esc(m.id), high ? 'mname io-high' : 'mname', `aria-pressed="${selected}"`)}${marks ? btn('issues:' + m.id, m.id + ' capacity warnings', marks, 'marks') : ''}</div><div class="quick">${quick}</div></section>`;
    }).join('');
    $('#capacity').innerHTML = detail;
  }

  function capacity(m, segments) {
    const p = m.presence, presence = p.user ? esc(p.user) + (p.here ? ' here' : ' away') : '';
    const select = (r, text, html, cls) => btn('resource:' + m.id + ':' + r, text, html, cls, `aria-pressed="${ui.resource === r}"`);
    const cells = resOf(m).filter(r => !isDrive(r)).map(r => {
      const s = segments[r][0], free = s.ceil - s.tot, value = meas(m, r, m.live);
      const name = shortName(m, r);
      return select(r, `${name}, ${n1(free)} ${unit(r)} available of ${n1(s.ceil)} bookable`,
        `<span class="inline">${ic(RI[r])}${name}</span><span class="value"><span class="num" style="color:${warn(s) || COL.fg}">${n1(free)}</span> / ${n1(s.ceil)}</span>` +
        meter(value, s.hard, s.ceil, barColor(r, value, s)) +
        `<span class="measured">${r === 'cores' ? 'Load' : 'Used'} <b>${value.toFixed(1)}</b> / ${n1(s.hard)}</span>`, 'resource');
    }).join('');
    const drives = RES.filter(r => m.drives[r]).map(r => {
      const d = m.drives[r], name = `<span class="inline">${esc(d.label)}</span>`;
      if (d.offline) return `<div class="resource drive">${name}<span>Unavailable</span></div>`;
      const s = segments[r][0], available = n1(s.ceil - s.tot);
      return select(r, `${d.label}, ${available} GB available of ${n1(s.ceil)} bookable, ${n1(d.free)} GB free`,
        name + `<span class="value"><span class="num" style="color:${warn(s) || COL.fg}">${available}</span> / ${n1(s.ceil)}</span>` +
        `<span>${n1(d.free)} GB free</span>`, 'resource drive');
    }).join('');
    return `<div class="caphead"><span>Available / limit · cores &amp; GB</span><span>${presence}</span></div><div class="resources">${cells}</div>` +
      `<div class="resources storage">${drives}</div>`;
  }

  function renderDial() {
    const m = current();
    if (!m) { $('#clockface').innerHTML = ''; $('#datebar').innerHTML = ''; $('#dialfoot').innerHTML = ''; return; }
    const clk = m.clk, r = ui.resource, day = ui.day, end = day + DAY, isToday = day === today(m);
    const sg = segs(m, lines(), r, day, end, V.now, true), hard = hardOf(m, r), base = 62, rim = 117;
    const scale = Math.max(hard * 1.08, ...sg.map(s => s.tot), ...sg.map(s => s.items.length ? s.items[s.items.length - 1].x1 : 0)) || 1;
    const radius = v => base + (rim - base) * clamp(v / scale, 0, 1);
    const angle = t => turn * clamp((t - day) / (end - day), 0, 1);
    const radial = (a, r1, r2, stroke, width) => `<path d="M${point(r1, a)} L${point(r2, a)}" stroke="${stroke}" stroke-width="${width}"/>`;
    let chart = `<circle r="${rim}" fill="#111113"/><circle r="${base}" fill="#000"/>`;
    const labels = new Map(), pieces = new Map();
    for (const s of sg) {
      const a = angle(s.a), b = angle(s.b);
      for (const it of s.items) {
        let list = pieces.get(it.l.key);
        if (!list) { list = []; pieces.set(it.l.key, list); }
        const past = s.b <= V.now, prev = list.at(-1);
        if (prev && prev.b === a && prev.past === past && prev.it.v0 === it.v0 && prev.it.x1 === it.x1) prev.b = b;
        else list.push({a, b, it, past});
      }
    }
    for (const [key, list] of pieces) {
      for (const {a, b, it, past} of list) {
        const sel = it.l.key === ui.edit;
        const fill = sel ? COL.sel : past ? '#242428' : mine(it.l) ? 'url(#pYou)' : it.l.job ? '#55555a' : it.l.b && it.l.b.win.daily ? 'url(#pDaily)' : 'url(#pOnce)';
        const edge = sel ? COL.acc : past ? '#55555c' : '#a5a5ac';
        chart += `<path class="layer" data-a="pick:${key}" d="${ring(radius(it.v0), radius(it.x1), a, b)}" fill="${fill}" stroke="${edge}" stroke-width=".7"><title>${esc(it.l.name)} · ${n1(it.x1 - it.v0)} ${unit(r)}</title></path>`;
        const prev = labels.get(key);
        if (!prev || b - a > prev.b - prev.a) labels.set(key, {a, b, inner: radius(it.v0), outer: radius(it.x1), name: it.l.name});
      }
    }
    for (const s of sg) {
      if (s.b <= V.now || !warn(s)) continue;
      for (const it of s.items) {
        for (const [lower, upper, color] of [[s.ceil, s.hard, (bookedColor(Math.min(it.x1, s.hard), s.ceil, s.hard) || bookedColor(s.tot, s.ceil, s.hard)).c], [s.hard, it.x1, COL.r]]) {
          const low = Math.max(it.v0, lower), high = Math.min(it.x1, upper);
          if (high > low) chart += `<path pointer-events="none" d="${ring(radius(low), radius(high), angle(s.a), angle(s.b))}" fill="${color}"/>`;
        }
      }
    }
    if (!isDrive(r)) {
      const samples = m.samples.filter(v => v.t >= day && v.t < end && v.t <= V.now);
      if (isToday && (samples.at(-1)?.t ?? 0) < V.now) samples.push({...m.live, t: V.now});
      if (samples.length > 1) {
        const trace = samples.map(v => point(radius(meas(m, r, v)), angle(v.t))).join(' L');
        const a = angle(samples[0].t), b = angle(samples.at(-1).t);
        chart += `<path pointer-events="none" d="M${trace} L${point(base, b)} A${base} ${base} 0 ${b - a > Math.PI ? 1 : 0} 0 ${point(base, a)} Z" fill="url(#sampleFill)"/><path pointer-events="none" d="M${trace}" fill="none" stroke="#d5d5d7" stroke-width="1.3"/>`;
      }
    }
    chart += `<circle r="${radius(hard)}" fill="none" stroke="#67676b" stroke-width=".6" pointer-events="none"/>`;
    for (const s of sg) chart += `<path d="${arc(radius(s.ceil), angle(s.a), Math.min(angle(s.b), turn - .00001))}" fill="none" stroke="#ddd" stroke-width=".85" stroke-dasharray="2.3 2.8" pointer-events="none"/>`;
    let n = 0;
    for (const item of labels.values()) {
      const mid = (item.inner + item.outer) / 2, length = (item.b - item.a) * mid;
      if (length < item.name.length * 6.3 + 20 || item.outer - item.inner < 14) continue;
      const reverse = Math.cos((item.a + item.b) / 2) < 0, rad = mid + (reverse ? 3 : -3);
      const path = reverse ? `M${point(rad, item.b)} A${rad} ${rad} 0 ${item.b - item.a > Math.PI ? 1 : 0} 0 ${point(rad, item.a)}` : arc(rad, item.a, item.b);
      chart += `<path id="label${++n}" d="${path}" fill="none" pointer-events="none"/><text fill="#eee" font-size="9.5" stroke="#151516" stroke-width="2.8" paint-order="stroke" pointer-events="none"><textPath href="#label${n}" startOffset="50%">${esc(item.name)}</textPath></text>`;
    }
    for (let i = 0; i < 96; i++) {
      const a = turn * i / 96, major = i % 12 === 0, hour = i % 4 === 0;
      chart += radial(a, major ? 119 : 122, major ? 127 : hour ? 127 : 124, major ? '#d3d3d5' : '#747478', major ? 1.2 : .8);
      if (major) {
        const [x, y] = point(140, a).split(' ').map(Number);
        chart += `<text x="${x}" y="${y + 4}" font-size="11" fill="${i % 24 === 0 ? '#e5e5e7' : '#96969c'}">${pad2(i / 4)}</text>`;
      }
    }
    if (isToday) {
      const a = angle(V.now), [x, y] = point(130, a).split(' ');
      chart += radial(a, base - 4, 131, '#f2f2f2', 1.7) + `<circle cx="${x}" cy="${y}" r="2.5" fill="#f2f2f2"/>`;
    }
    const selected = editing();
    const covered = selected ? sg.filter(s => s.items.some(it => it.l.key === selected.key)) : [];
    const peak = covered.reduce((max, s) => !max || s.tot > max.tot ? s : max, null);
    const label = peak ? 'PEAK BOOKED' : isToday ? 'LOCAL TIME' : 'LOCAL DAY';
    const value = peak ? n1(peak.tot) : isToday ? clk.hm(V.now) : clk.date(day).split(' ').slice(0, 2).join(' ');
    const caption = peak ? ' / ' + n1(hard) + ' ' + unit(r) : isDrive(r) ? 'Storage · GB' : shortName(m, r) + ' · ' + unit(r);
    if (selected) {
      const w = windowAt(selected, day), a = angle(w.s), b = angle(w.e);
      if (b > a) chart += `<path d="${arc(120, a, Math.min(b, turn - .00001))}" fill="none" stroke="${COL.acc}" stroke-width="2" pointer-events="none"/>`;
    }
    chart += `<text y="-15" font-size="9" letter-spacing="1.5" fill="#aaaab0">${label}</text><text y="11" font-size="27" letter-spacing="-1.8" fill="${(peak && warn(peak)) || '#f0f0f0'}">${value}</text><text y="31" font-size="11" fill="#aaaab0">${caption}</text>`;
    $('#clockface').innerHTML = chart;
    const timeline = isDrive(r) ? m.driveTimelines[r] : m.tl[r];
    const last = timeline.at(-1)?.b ?? V.now;
    const nav = `<div class="tools">${tool('day:-1', 'Previous day', 'prev', day <= today(m) - DAY ? 'disabled' : '')}<time>${clk.date(day)}</time>${tool('day:1', 'Next day', 'next', day + DAY >= last ? 'disabled' : '')}</div>`;
    $('#datebar').innerHTML = `<h2>${esc(shortName(m, r))}${isDrive(r) ? '' : ' day'}</h2>${nav}`;
    const ref = isToday ? V.now : day, cap = hw.segAt(timeline, ref)?.ceil ?? 0, change = sg.find(s => s.a > ref && Math.abs(s.ceil - cap) > 1e-6);
    $('#dialfoot').innerHTML = `<span>Ceiling <strong>${n1(cap)}</strong> / ${n1(hard)} ${unit(r)}</span><span>${change ? clk.hm(change.a) + ' → <strong>' + n1(change.ceil) + '</strong> ' + unit(r) : ''}</span>`;
  }

  function row(l, w, isLive) {
    const m = current(), active = ui.resource;
    const r = lineAmt(l, active) > 0 ? active : resOf(m).find(k => lineAmt(l, k) > 0) || active;
    const amount = lineAmt(l, r), v = isLive ? used(l.job, r) : amount;
    const color = isLive ? (overAsk(r, v, amount) ? COL.y : useColor(v / hardOf(m, r))) : COL.fg;
    const time = isLive ? '→ ' + m.clk.when(l.job.end, V.now) : m.clk.span(w.s, w.e, V.now);
    const late = isLive && l.job.overdue;
    return btn('pick:' + l.key + (l.b && l.b.win.daily && !isLive ? ':' + w.s : ''), 'Open ' + l.name,
      `<span class="rowmain"><span class="inline">${isLive ? (late ? ic('late', '', 'color:' + COL.y) : ic('run')) : ic(l.b.win.daily ? 'daily' : 'booked')}<span>${esc(l.name)}</span></span><time${late ? ` style="color:${COL.y}"` : ''}>${esc(time)}</time></span>
    <span class="rownote"><span class="inline">${ownerIcon(l.owner)}${esc(shortOwner(l.owner))}</span><span class="value">${isDrive(r) ? esc(label(m, r)) : ic(RI[r])}<span style="color:${color}">${n1(v)}</span>${isLive ? ' / ' + n1(amount) : ''} ${unit(r)}${meter(v, hardOf(m, r), amount, color)}</span></span>`, 'line');
  }
  function renderLedger() {
    const m = current();
    if (!m) { $('#ledger').innerHTML = ''; return; }
    const r = ui.resource, isToday = ui.day === today(m);
    const local = lines().filter(l => l.machine === m.id);
    const jobs = isToday ? local.filter(l => l.job) : [];
    const dayEnd = ui.day + DAY;
    const schedule = local.filter(l => l.b && !l.job).flatMap(l => {
      const w = isToday ? ivsOfBooking(l.b, V.now, ui.day + 8 * DAY).find(iv => iv.e > V.now) : ivsOfBooking(l.b, ui.day, dayEnd).find(iv => iv.e > ui.day && iv.s < dayEnd);
      return w ? [{l, w}] : [];
    }).sort((a, b) => a.w.s - b.w.s);
    const measured = meas(m, r, m.live), agent = jobs.reduce((sum, l) => sum + used(l.job, r), 0);
    const system = isDrive(r) ? '' : `<div class="footline"><span>system, unbooked</span><span>${n1(Math.max(0, measured - agent))} ${unit(r)}</span></div>`;
    $('#ledger').innerHTML = `<div class="sectionhead">${btn('new', 'Add booking', ic('new') + ' Book time', 'action')}</div>` +
      (isToday ? jobs.map(l => row(l, l.cur, true)).join('') + system : '') +
      `<div class="rowlabel">${isToday ? 'Upcoming' : m.clk.date(ui.day)} · ${schedule.length}</div>` +
      schedule.map(({l, w}) => row(l, w, false)).join('') +
      `<div class="actions">${btn('recent', 'Recent runs', ic('late') + ' Recent runs', 'action secondary')}${btn('undo', 'Undo last change', ic('undo') + ' Undo', 'action secondary', store.canUndo ? '' : 'disabled')}</div>`;
  }

  function editPressure(l, w) {
    const m = current(), conflicts = [];
    for (const r of resOf(m)) {
      if (!lineAmt(l, r)) continue;
      const start = Math.max(w.s, V.now), end = w.e;
      if (start >= end) continue;
      for (const s of segs(m, lines(), r, start, end, V.now, true)) {
        if (!warn(s) || !s.items.some(it => it.l.key === l.key)) continue;
        conflicts.push({s, r, rank: (s.tot > s.hard + hw.EPS ? 2 : 1) + (r === ui.resource ? .2 : 0) + (m.clk.dayStart(s.a) === ui.day ? .1 : 0)});
      }
    }
    const hit = conflicts.sort((a, b) => b.rank - a.rank || a.s.a - b.s.a)[0];
    if (!hit) return '';
    const {s, r} = hit, above = s.tot > s.hard + hw.EPS;
    return `<div class="pressure" style="color:${warn(s)}">${ic('over')}<span>${m.clk.when(s.a, V.now)} · ${esc(shortName(m, r))} +${n1(s.tot - (above ? s.hard : s.ceil))} ${unit(r)} ${above ? 'above hardware' : 'into reserve'}</span></div>`;
  }
  function stepRow(mode, label, value, steps, format) {
    return `<div class="field"><div class="fieldname"><span>${label}</span><output>${value}</output></div><div class="delta">` +
      steps.map(d => btn(mode + ':' + d, label + ' ' + format(d), format(d))).join('') + '</div></div>';
  }
  const timeStep = d => (d < 0 ? '−' : '+') + (Math.abs(d) === 60 ? '1h' : Math.abs(d) + 'm');
  function renderEditor() {
    const l = editing();
    $('#edit').hidden = !l;
    if (!l || document.activeElement?.id === 'destination') return;
    const m = current(), clk = m.clk, w = windowAt(l, ui.day), r = ui.resource, step = RSTEP[r];
    $('#editbar').innerHTML = btn('cancel', 'Back to bookings', ic('prev') + esc(l.machine), 'action') + `<div class="tools">${tool('day:-1', 'Previous day', 'prev', ui.day <= today(m) - DAY ? 'disabled' : '')}<time>${clk.date(ui.day)}</time>${tool('day:1', 'Next day', 'next')}</div>`;
    const title = ui.creating && l.b ? `<input aria-label="Booking name" id="bookingName" maxlength="64" value="${esc(l.b.name)}">` : `<h2>${esc(l.name)}</h2>`;
    const chips = editResources(m, l).map(k => btn('choose:' + k, `Edit ${shortName(m, k)} amount`, ic(RI[k]) + n1(lineAmt(l, k)), '', `aria-pressed="${k === r}"`)).join('');
    const drive = l.b && !l.job && m.drives.hdd1 && m.drives[l.b.diskTarget] ?
      `<label class="destination">Booking drive<select id="destination">${RES.filter(k => m.drives[k]).map(k =>
        `<option value="${k}"${l.b.diskTarget === k ? ' selected' : ''}${m.drives[k].offline ? ' disabled' : ''}>${esc(label(m, k))}</option>`).join('')}</select></label>` : '';
    const kind = l.job ? `<span class="kind">${ic('run')}Running</span>` : btn('repeat', 'Toggle daily repeat', ic('daily') + (l.b.win.daily ? 'Daily' : 'Once'), 'action', `aria-pressed="${l.b.win.daily}"`);
    const ref = V.refusal && V.refusal.key === l.key ? `<div class="ref">${esc(V.refusal.text)}</div>` : '';
    $('#edit').innerHTML = `<div class="editorhead">${title}${btn('details', 'Booking details', ic('note'), 'iconbtn')}</div>
    <div class="editmeta"><span class="inline">${ownerIcon(l.owner)}${esc(l.owner.replace(/^thread /, ''))}</span>${kind}</div>` +
      (l.changed ? `<div class="chg">${esc(l.changed)}</div>` : '') + ref +
      editPressure(l, w) + (l.job ? '' : stepRow('move', 'Start', clk.when(w.s, V.now), [-60, -15, 15, 60], timeStep)) + stepRow('length', l.job ? 'End' : 'Duration', l.job ? clk.when(l.job.end, V.now) : dur(w.e - w.s), [-60, -15, 15, 60], timeStep) +
      `<div class="field"><div class="fieldname"><span>Allocation</span><output>${esc(shortName(m, r))} · ${n1(lineAmt(l, r))} ${unit(r)}</output></div><div class="amounts">${chips}</div><div class="delta">` +
      [-step * 4, -step, step, step * 4].map(d => btn('amount:' + d, shortName(m, r) + ' ' + (d > 0 ? '+' : '−') + n1(Math.abs(d)), (d > 0 ? '+' : '−') + n1(Math.abs(d)))).join('') +
      '</div></div>' + drive +
      `<div class="actions">${l.b ? btn('delete', 'Drop booking', ic('drop') + ' Drop', 'action secondary') : ''}</div>`;
  }

  function render() {
    V = store.view;
    if (!current()) ui.machine = null;
    const m = current();
    if (m && ui.machine !== m.id) { ui.machine = m.id; ui.day = null; }
    if (m && ui.day == null) ui.day = today(m);
    if (m && ui.day < today(m) - DAY) ui.day = today(m) - DAY;
    if (m && !(editing() ? editResources(m, editing()) : resOf(m)).includes(ui.resource)) ui.resource = 'cores';
    if (ui.edit && !editing()) { ui.edit = null; ui.creating = false; }
    const focused = document.activeElement, key = focused?.dataset?.a, typing = focused?.id === 'bookingName';
    const range = typing ? [focused.selectionStart, focused.selectionEnd] : null;
    document.body.classList.toggle('editing', !!editing());
    history.refreshIO();
    renderFleet(); renderDial(); renderLedger(); renderEditor();
    if (typing && $('#bookingName')) {
      $('#bookingName').focus({preventScroll: true}); $('#bookingName').setSelectionRange(...range);
    } else if (key && !focused.isConnected) {
      [...root.querySelectorAll('[data-a]')].find(el => el.dataset.a === key && el.getClientRects().length)?.focus({preventScroll: true});
    }
  }
  let noticeTimer = 0;
  function message(s, undo = true) {
    $('#notice').innerHTML = esc(s) + (undo ? btn('undo', 'Undo last change', 'Undo') : '') + btn('dismiss', 'Dismiss', '×', 'iconbtn');
    clearTimeout(noticeTimer); noticeTimer = setTimeout(() => $('#notice').replaceChildren(), 5500);
  }
  function closeEdit() {
    if (ui.edit) store.commit(ui.edit);
    Object.assign(ui, {edit: null, creating: false});
  }
  function startEdit(l, creating = false, focusName = false) {
    ui.edit = l.key; ui.creating = creating; ui.machine = l.machine;
    if (!lineAmt(l, ui.resource) && !creating) ui.resource = resOf(current()).find(r => lineAmt(l, r)) || 'cores';
    openDay(l); render();
    window.scrollTo(0, 0);
    if (focusName && $('#bookingName')) { $('#bookingName').focus({preventScroll: true}); $('#bookingName').select(); }
    else ($('#edit [data-a="move:15"]') || $('#edit [data-a="length:15"]'))?.focus({preventScroll: true});
  }
  async function add(focusName = false) {
    closeEdit();
    const m = current();
    if (!m) return;
    const start = ui.day === today(m) ? Math.ceil(V.now / Q) * Q : ui.day + 9 * H;
    let name = 'desk-time', index = 1;
    while (lines().some(l => l.machine === m.id && l.b && mine(l) && l.name === name)) name = 'desk-time-' + ++index;
    const body = {name, start: Math.max(start, V.now) / 1000, secs: 3600, cpu: 2, ram: 4};
    if (ui.resource === 'gpu' && m.gpu) body.gpu = 1;
    if (isDrive(ui.resource) && m.drives.hdd1) body.disk_target = ui.resource;
    const r = await store.create(m.id, body);
    if (!r || r.error) { if (r && r.error) message(r.error, false); return; }
    message('Booked ' + name);
    const l = lines().find(x => x.key === r.key);
    if (l) startEdit(l, true, focusName);
  }
  function adjust(action, d) {
    const l = editing();
    if (!l) return;
    const e = {};
    if (action === 'move') {
      if (l.job) return;
      const w = l.b.win;
      e[l.b.id] = w.daily ? {at: w.at + d * MIN} : {start: w.s + d * MIN, end: w.e + d * MIN};
      if (!w.daily) ui.day = current().clk.dayStart(Math.max(w.s + d * MIN, V.now));
    } else if (action === 'length') {
      if (l.job) {
        const ne = Math.max(V.now + Q, l.job.end + d * MIN), dd = ne - l.job.end;
        e[l.job.id] = {end: ne};
        if (l.b) e[l.b.id] = l.b.win.daily ? {len: clamp(l.b.win.len + dd, Q, DAY)} : {end: ne};
      } else {
        const w = l.b.win;
        e[l.b.id] = w.daily ? {len: clamp(w.len + d * MIN, Q, DAY)} : {end: Math.max(Math.max(w.s, V.now) + Q, w.e + d * MIN)};
      }
    } else {
      const r = ui.resource, v = Math.max(0, Math.round((lineAmt(l, r) + d) / RSTEP[r]) * RSTEP[r]);
      for (const c of [l.b, l.job]) {
        if (c && (!isDrive(r) || onDrive(c, r))) e[c.id] = {[isDrive(r) ? 'disk' : r]: v};
      }
    }
    store.change(l.machine, l.key, e);
    message('Changed ' + l.name);
  }
  function repeat() {
    const l = editing();
    if (!l || l.job) return;
    const clk = current().clk;
    let w = windowAt(l, ui.day);
    if (l.b.win.daily && w.e <= V.now) w = {s: w.s + DAY, e: w.e + DAY};
    store.change(l.machine, l.key, {[l.b.id]: l.b.win.daily ? {kind: 'booking', start: w.s, end: w.e}
      : {kind: 'daily', at: w.s - clk.dayStart(w.s), len: Math.min(w.e - w.s, DAY)}});
    message('Changed ' + l.name);
  }
  async function undo() {
    closeEdit();
    $('#notice').replaceChildren();
    const r = await store.undo();
    if (!r) return;
    message(r.error ? r.error : 'Change undone', false);
  }
  function modal(title, body) {
    $('#modalTitle').textContent = title; $('#modalBody').innerHTML = body;
    if (!$('#dialog').open) $('#dialog').showModal();
  }
  function results(q) {
    const found = lines().filter(l => [l.machine, l.name, l.owner, l.note].some(v => v.toLowerCase().includes(q.toLowerCase())));
    return found.map(l => btn('pick:' + l.key, 'Open ' + l.name, esc(l.name) + `<small>${esc(l.machine)} · ${esc(shortOwner(l.owner))}</small>`, 'findrow')).join('') || '<p>No bookings found</p>';
  }
  function showHelp() {
    modal('Controls', `<dl><dt>n / e</dt><dd>New / edit booking</dd><dt>h / l</dt><dd>Earlier / later by 15m</dd><dt>[ / ]</dt><dd>Shorter / longer by 15m</dd><dt>Shift</dt><dd>Use one-hour steps</dd><dt>− / +</dt><dd>Change selected amount</dd><dt>1–6</dt><dd>CPU, RAM, GPU, home drive, HDDs</dd><dt>d · y/n</dt><dd>Drop · confirm/cancel</dd><dt>u / /</dt><dd>Undo / find</dd><dt>Enter</dt><dd>Activate focused control</dd><dt>Esc</dt><dd>Back</dd></dl><p class="meta">Free numbers exclude bookings and reserve. An amber machine name means high I/O stalls. See History → Disk I/O for details. On the dial, the fine trace is measured use, layers are bookings and the dotted edge is the bookable ceiling. Yellow to orange marks reserve use. Red exceeds hardware. A yellow job reading exceeds its booking or marks high use.</p>`);
  }
  function pick(key, occurrence) {
    const l = lines().find(x => x.key === key);
    if (!l) return;
    if ($('#dialog').open) $('#dialog').close();
    if (l.key === ui.edit) return;
    closeEdit();
    ui.machine = l.machine;
    if (occurrence) ui.day = mach(l.machine).clk.dayStart(Number(occurrence));
    startEdit(l);
  }
  async function action(token) {
    if (document.activeElement?.id === 'destination') document.activeElement.blur();
    const [a, v, r] = token.split(':'), l = editing();
    if (V.refusal) store.clearRefusal();
    switch (a) {
      case 'pick': pick(v, r); return;
      case 'new': add(); return;
      case 'undo': undo(); return;
      case 'dismiss': $('#notice').replaceChildren(); return;
      case 'help': showHelp(); return;
      case 'details': {
        if (!l) return;
        const m = current(), w = windowAt(l, ui.day);
        modal(l.name, `<p class="meta">${esc(l.machine)} · ${esc(l.owner.replace(/^thread /, ''))}</p><p class="meta">${esc(l.note)}</p>${l.changed ? `<p class="meta">${esc(l.changed)}</p>` : ''}<dl>${l.b ? `<dt>Booking</dt><dd>${m.clk.span(w.s, w.e, V.now)}</dd>` : ''}${l.job ? `<dt>Running</dt><dd>${m.clk.span(l.job.started, l.job.end, V.now)}</dd>` : ''}${editResources(m, l).map(k => `<dt>${esc(shortName(m, k))}</dt><dd>${l.job ? n1(used(l.job, k)) + ' used / ' : ''}${n1(lineAmt(l, k))} ${unit(k)} booked</dd>`).join('')}</dl>`);
        return;
      }
      case 'issues': {
        const m = mach(v), rows = [];
        for (const k of resOf(m)) {
          let previous = '';
          for (const s of segs(m, lines(), k, V.now, V.now + DAY, V.now)) {
            const color = warn(s), signature = color + ':' + s.tot + ':' + s.items.map(x => x.l.key).join(',');
            if (!color || signature === previous || !s.items.length) { previous = signature; continue; }
            previous = signature;
            const above = s.tot > s.hard + hw.EPS, ln = s.items.at(-1).l;
            rows.push({time: s.a, html: btn('issue:' + ln.key + ':' + s.a + ':' + k, 'Inspect ' + ln.name,
              `<span class="inline">${ic('over', '', 'color:' + color)}${m.clk.when(s.a, V.now)} · ${esc(shortName(m, k))} +${n1(s.tot - (above ? s.hard : s.ceil))} ${unit(k)}</span><small>${esc(ln.name)} · ${above ? 'above hardware' : 'into reserve'}</small>`, 'findrow')});
          }
          for (const ln of lines().filter(x => x.machine === v && x.job && overAsk(k, used(x.job, k), lineAmt(x, k)))) {
            rows.push({time: V.now, html: btn('issue:' + ln.key + ':' + V.now + ':' + k, 'Inspect ' + ln.name,
              `<span class="inline">${ic('up', '', 'color:' + COL.y)}${m.clk.hm(V.now)} · ${esc(shortName(m, k))} ${n1(used(ln.job, k))}/${n1(lineAmt(ln, k))}</span><small>${esc(ln.name)} · above booking</small>`, 'findrow')});
          }
        }
        for (const ln of lines().filter(x => x.machine === v && x.job && x.job.overdue)) {
          rows.push({time: V.now, html: btn('issue:' + ln.key + ':' + V.now + ':' + ui.resource, 'Inspect ' + ln.name,
            `<span class="inline">${ic('late', '', 'color:' + COL.y)}${m.clk.hm(ln.job.end)} · ${dur(V.now - ln.job.end)}</span><small>${esc(ln.name)} · past its end</small>`, 'findrow')});
        }
        modal(m.id, rows.sort((a, b) => a.time - b.time).map(x => x.html).join('')); return;
      }
      case 'issue': {
        const ln = lines().find(x => x.key === v);
        if (ln) { ui.machine = ln.machine; ui.resource = token.split(':')[3]; ui.day = mach(ln.machine).clk.dayStart(Number(r)); }
        pick(v); return;
      }
      case 'history': history.open(current()?.id, null, 6 * H); return;
      case 'recent': history.open(); return;
      case 'find':
        modal('Find booking', '<input id="find" type="search" aria-label="Find by name, owner or machine" placeholder="Name, owner or machine"><div id="results">' + results('') + '</div>'); $('#find').focus(); return;
      case 'close': $('#dialog').close(); return;
      case 'delete':
        if (!l || !l.b) return;
        modal('Drop ' + l.name + '?', `<div class="actions">${btn('close', 'Keep booking', 'Keep booking')}${btn('confirm', 'Confirm drop', ic('drop') + ' Drop', 'action')}</div>`); return;
      case 'confirm': {
        if (!l || !l.b) return;
        $('#dialog').close();
        const key = l.key;
        closeEdit();
        const res = await store.drop(l.machine, l.b.id, key);
        if (res && !res.error) message('Dropped ' + l.name);
        else if (res) message(res.error, false);
        render(); return;
      }
      case 'machine': case 'resource':
        if (l && v === ui.machine) { if (r) ui.resource = r; break; }
        closeEdit(); ui.machine = v; ui.day = null;
        ui.resource = r || (resOf(mach(v)).includes(ui.resource) ? ui.resource : 'cores'); break;
      case 'day': ui.day += Number(v) * DAY; break;
      case 'cancel': { const key = ui.edit; closeEdit(); render(); focusRow(key); return; }
      case 'move': case 'amount': case 'length': adjust(a, Number(v)); return;
      case 'repeat': repeat(); return;
      case 'choose': ui.resource = v; break;
      default: return;
    }
    render();
  }
  function focusRow(key) {
    const target = [...$('#ledger').querySelectorAll('button')].find(el => el.dataset.a.split(':')[1] === key) || $('#ledger [data-a="new"]');
    target?.focus({preventScroll: true});
  }
  function commitName(input) {
    const l = editing();
    if (!l || !l.b) return;
    const name = input.value.trim();
    if (!NAME.test(name)) { store.discard(l.key); input.value = l.b.name; return; }
    store.commit(l.key);
  }

  on(root, 'click', e => {
    const t = e.target.closest('[data-a]');
    if (t && !t.disabled) action(t.dataset.a);
  });
  on(root, 'change', e => {
    const l = editing();
    if (e.target.id !== 'destination' || !l?.b || l.job) return;
    ui.resource = e.target.value;
    e.target.blur();
    store.change(l.machine, l.key, {[l.b.id]: {diskTarget: ui.resource}}, 0);
  });
  on(root, 'input', e => {
    if (e.target.id === 'find') $('#results').innerHTML = results(e.target.value);
    const l = editing();
    if (e.target.id === 'bookingName' && l && l.b) {
      const name = e.target.value.trim();
      if (NAME.test(name)) store.change(l.machine, l.key, {[l.b.id]: {name}}, null);
    }
  });
  on(root, 'focusout', e => { if (e.target.id === 'bookingName') commitName(e.target); });
  on(document, 'keydown', e => {
    if (e.defaultPrevented || e.altKey || e.metaKey || $('#hist').open || $('#hist').contains(e.target)) return;
    if ($('#dialog').open) {
      if ($('#dialog [data-a="confirm"]') && ['y', 'n'].includes(e.key)) { e.preventDefault(); action(e.key === 'y' ? 'confirm' : 'close'); }
      return;
    }
    if (e.ctrlKey) return;
    if (V.refusal && e.key.length === 1) store.clearRefusal();
    if (e.target.id === 'bookingName' && e.key === 'Enter') { e.preventDefault(); e.target.blur(); return; }
    if (e.key === 'Escape' && editing()) { e.preventDefault(); action('cancel'); return; }
    if (e.target.matches('input,textarea,select')) return;
    const key = e.key.toLowerCase(), l = editing();
    if (key === 'e') {
      e.preventDefault(); if (l) return;
      const focused = e.target.closest && e.target.closest('[data-a^="pick:"]');
      const line = focused || $('#ledger [data-a^="pick:"]'); if (line) action(line.dataset.a);
      return;
    }
    if (key === 'n') { e.preventDefault(); add(true); return; }
    const commands = {'?': 'help', '/': 'find', u: 'undo', d: 'delete'};
    if (commands[key]) { e.preventDefault(); action(commands[key]); return; }
    if (['1', '2', '3', '4', '5', '6'].includes(key)) {
      const r = RES[Number(key) - 1], m = current();
      if (m && (l ? editResources(m, l) : resOf(m)).includes(r)) { e.preventDefault(); ui.resource = r; render(); }
      return;
    }
    if (!l) return;
    const step = e.shiftKey ? 60 : 15;
    const edits = {h: ['move', -step], l: ['move', step], '[': ['length', -step], ']': ['length', step], '{': ['length', -60], '}': ['length', 60], '-': ['amount', -RSTEP[ui.resource]], '+': ['amount', RSTEP[ui.resource]], '=': ['amount', RSTEP[ui.resource]]};
    if (edits[key]) { e.preventDefault(); adjust(...edits[key]); }
  });

  let lastRef = null;
  const unsub = store.subscribe(() => {
    V = store.view;
    if (V.refusal && V.refusal !== lastRef && !(editing() && V.refusal.key === ui.edit)) message(V.refusal.text, false);
    lastRef = V.refusal;
    render();
  });
  render();
  return () => {
    history.destroy(); closeEdit(); ac.abort(); unsub(); clearTimeout(noticeTimer);
    if ($('#dialog') && $('#dialog').open) $('#dialog').close();
    document.body.classList.remove('editing');
    root.innerHTML = '';
  };
}
