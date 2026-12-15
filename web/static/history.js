import {H, DAY, MIN, esc, clamp, dur, n1, ic, shortOwner} from './hw.js';
import {RES, RI, isDrive, label, resources, driveIO, rate, busyPct, pressureMarkup} from './drives.js';

const spans = [6 * H, DAY, 7 * DAY];
const labels = {cores: 'CPU load', ram: 'RAM used', gpu: 'GPU memory', disk: 'Home disk free'};
const metric = (m, r) => {
  if (r === 'pressure') return 'I/O stalls · some';
  if (r.startsWith('busy-')) return label(m, r.slice(5)) + ' busy';
  return isDrive(r) && m.drives?.[r] ? label(m, r) + ' free' : labels[r];
};
const percent = r => r === 'pressure' || r.startsWith('busy-');
const historyResources = m => RES.filter(r => isDrive(r) ? m.drives[r] : r !== 'gpu' || m.gpu);
const fields = {cores: 'load', ram: 'ram_free', gpu: 'gpu_used', disk: 'disk_free'};
const gap = 16 * MIN;

export function reading(m, r, s) {
  if (percent(r)) {
    const value = r === 'pressure' ? s.io_pressure?.some : driveIO(m, r.slice(5), s)?.busy_pct;
    return Number.isFinite(value) ? value : null;
  }
  const v = fields[r] ? s[fields[r]] : s.drive_free?.[m.drives[r].mount];
  if (!Number.isFinite(v)) return null;
  return r === 'ram' ? Math.max(0, m.total.ram - v) : v;
}

export function series(m, r, samples) {
  const parts = [];
  let prev = -Infinity, sum = 0, count = 0, peak = 0, low = Infinity;
  for (const s of samples) {
    const v = reading(m, r, s);
    if (v == null) { prev = -Infinity; continue; }
    if (s.t - prev > gap) parts.push([]);
    parts.at(-1).push([s.t, v]);
    prev = s.t;
    sum += v;
    count++;
    peak = Math.max(v, peak);
    low = Math.min(v, low);
  }
  return {parts, avg: count ? sum / count : null, peak, low, max: percent(r) ? 100 : Math.max(peak, m.total[r] || 0, 1)};
}

export function trace(parts, x, y, floor) {
  return parts.map(points => {
    const xy = points.map(([t, v]) => [x(t).toFixed(2), y(v).toFixed(2)]);
    if (xy.length === 1) return `<circle cx="${xy[0][0]}" cy="${xy[0][1]}" r="1.6" fill="currentColor"/>`;
    const d = 'M' + xy.join('L');
    return `<path d="${d}V${floor}H${xy[0][0]}Z" fill="currentColor" opacity=".12"/><path d="${d}" fill="none" stroke="currentColor" stroke-width="1.25" vector-effect="non-scaling-stroke"/>`;
  }).join('');
}

export function sparklines(m) {
  const end = Math.ceil(m.now / MIN) * MIN, start = end - 6 * H;
  const samples = m.samples.filter(s => s.t >= start && s.t <= end);
  return resources(m).map(r => {
    const {parts, max, avg, peak, low} = series(m, r, samples);
    if (!parts.length) return '';
    const tip = `${metric(m, r)} · last 6h · avg ${n1(avg)} · ${isDrive(r) ? 'low ' + n1(low) : 'peak ' + n1(peak)}${r === 'cores' ? '' : ' GB'}`;
    return `<svg class="spark ${r}" viewBox="0 0 100 22" preserveAspectRatio="none" data-tip="${esc(tip)}">${trace(parts, t => (t - start) / (6 * H) * 100, v => 20 - v / max * 18, 21)}</svg>`;
  }).join('');
}

export function runWindow(run, now) {
  const len = run.end - run.start;
  const width = spans.find(w => w >= len * 1.1) || spans.at(-1);
  const end = Math.min(now, run.end + Math.max(0, (width - len) / 2));
  return {width, end};
}

export function closestSample(samples, t) {
  let best = null;
  for (const s of samples) {
    if (!best || Math.abs(s.t - t) < Math.abs(best.t - t)) best = s;
    if (s.t >= t) break;
  }
  return best && Math.abs(best.t - t) <= gap / 2 ? best : null;
}

const amount = v => v == null ? '–' : n1(v);
const stamp = (clk, t) => clk.date(t) + ' ' + clk.hm(t);
const duration = ms => ms < MIN ? Math.round(ms / 1000) + 's' : dur(ms);

function runRow(h, i, m) {
  const clk = m.clk;
  const drive = Object.values(m.drives).find(d => d.mount === h.disk_mount);
  const used = h.used || {}, asked = h.asked || {};
  const pair = (a, b, mount) => `<span>${a}<small> / ${b}</small>${mount ? `<small class="mount">${esc(mount)}</small>` : ''}</span>`;
  return `<button class="runline" data-index="${i}" title="Show this run on the charts">
    <span class="${h.exit ? 'bad' : 'dim'}">${ic(h.exit ? 'fail' : 'ok')}${h.exit ? ' ' + esc(h.exit) : ''}</span>
    <span title="${esc(h.name)} · ${esc(h.owner || '')}">${esc(h.name)}<small>${esc(shortOwner(h.owner))}</small></span>
    <span>${stamp(clk, h.start)}<small>${esc(h.machine)}</small></span>
    ${pair(duration(h.end - h.start), h.asked_secs == null ? '–' : duration(h.asked_secs * 1000))}
    ${['cpu', 'ram', 'gpu', 'disk'].map(k => pair(amount(used[k]), amount(asked[k]), k === 'disk' && (drive?.label || (h.disk_mount ? 'Other drive' : '')))).join('')}
  </button>`;
}

export function chartMetrics(m, io) {
  const resources = historyResources(m);
  return io ? [...resources.filter(isDrive).map(r => 'busy-' + r), 'pressure'] : resources;
}

function liveIO(m, stale) {
  if (!m || m.error) return '<p>Live I/O unavailable</p>';
  const rows = RES.filter(r => m.drives[r]).map(r => {
    const io = driveIO(m, r);
    return `<tr><th scope="row">${esc(label(m, r))}</th><td>${rate(io?.read_mib_s)}</td><td>${rate(io?.write_mib_s)}</td><td>${m.drives[r].offline ? 'Offline' : busyPct(io?.busy_pct)}</td></tr>`;
  }).join('');
  return `<table><thead><tr><th>${stale ? 'Last reading' : 'Live'} · MiB/s</th><th>Read</th><th>Write</th><th>Busy</th></tr></thead><tbody>${rows}</tbody></table>
    <div class="stalls${m.live.io_pressure?.high ? ' high' : ''}">${pressureMarkup(m.live.io_pressure)}</div>`;
}

function charts(m, samples, start, end, io) {
  if (!samples.length) return '<p class="dim">No samples recorded in this window.</p>';
  const width = end - start, x = t => 1000 * (t - start) / width;
  const step = width === DAY ? 4 * H : width === 6 * H ? H : DAY;
  let axis = '', grid = '';
  for (let t = m.clk.dayStart(start); t < end; t += step) {
    const p = x(t) / 10;
    if (p < 4 || p > 96) continue;
    const text = step === DAY ? m.clk.date(t).slice(0, 6) : m.clk.hm(t);
    axis += `<span style="left:${p}%">${text}</span>`;
    grid += `<i style="left:${p}%"></i>`;
  }
  const rows = chartMetrics(m, io).map(r => {
    const key = r === 'pressure' ? 'disk' : r.replace(/^busy-/, '');
    const {parts, avg, peak, low, max} = series(m, r, samples);
    const stat = isDrive(r) ? 'low' : 'peak', value = isDrive(r) ? low : peak;
    const index = samples.findIndex(s => reading(m, r, s) === value);
    const detail = r.startsWith('busy-') ? '<small class="rates">R <b></b> MiB/s<br>W <b></b> MiB/s</small>'
      : r === 'gpu' || r === 'pressure' ? '<small></small>' : '';
    return `<div class="measure ${key}" data-metric="${r}">
      <div>${ic(RI[key])} ${esc(metric(m, r))}<strong></strong>${detail}</div>
      <div class="plot">${parts.length ? '' : '<span class="missing">No readings in this window</span>'}<svg viewBox="0 0 1000 66" preserveAspectRatio="none">${trace(parts, x, v => 63 - v / max * 60, 64)}</svg>
      <i class="point" data-max="${max}" hidden></i></div>
      <div class="stats">${avg == null ? '–' : `avg <b>${n1(avg)}</b><br><button data-point="${index}" title="Jump to ${esc(metric(m, r))} ${stat} · ${stamp(m.clk, samples[index].t)}">${stat} <b>${n1(value)}</b></button>`}</div>
    </div>`;
  }).join('');
  return `<div class="graphs">${rows}<div class="track" role="slider" tabindex="0" aria-label="Sample time" aria-valuemin="0" aria-valuemax="${samples.length - 1}">
    ${grid}<div class="band" hidden></div><div class="cursor"></div><div class="times">${axis}</div></div></div>`;
}

export function historyDialog(el, view) {
  const $ = s => el.querySelector(s);
  el.innerHTML = `<div class="htop">
    <button id="usage">Usage</button><button id="recent">Recent runs</button><button id="diskio">Disk I/O</button>
    <select id="host" aria-label="Machine"></select>
    <button id="closehist" aria-label="Close history">${ic('fail')}</button></div>
    <section id="usageview">
      <div id="liveio" hidden></div>
      <div class="tools">
        <button id="earlier" aria-label="Earlier window">${ic('prev')}</button>
        <span id="window"></span>
        <button id="later" aria-label="Later window">${ic('next')}</button>
        <input id="historyDay" type="date" aria-label="Jump to day">
        <div class="periods"><button data-hours="6">6h</button><button data-hours="24">24h</button><button data-hours="168">7d</button></div>
        <button id="latest">Latest</button>
      </div>
      <div id="historyNotice" role="status"></div>
      <div id="readout"><span id="at"></span><span id="hint"></span><span id="count"></span></div>
      <div id="charts"></div>
      <div id="runspan"></div>
    </section>
    <div class="runtools"><span id="runlabel"></span><input type="search" id="runfind" aria-label="Filter runs" placeholder="Find run or owner">
      <button id="failed" aria-pressed="false">Failed only</button></div>
    <div id="runlist"></div>`;
  let machines, m, width, end, start, samples, runs, filtered, selected, pinned, request;
  const now = () => Math.ceil(view().now / 1000) * 1000;
  let mode = 'usage';
  const recent = () => mode === 'recent';
  function refreshIO() {
    if (mode !== 'diskio' || !el.open) return;
    const state = view();
    $('#liveio').innerHTML = liveIO(state.machines.find(x => x.id === m.id), state.stale);
  }
  const search = $('#runfind'), failed = $('#failed');
  function renderRuns() {
    const q = search.value.trim().toLowerCase();
    filtered = runs.filter(h => (failed.ariaPressed !== 'true' || h.exit) && [h.name, h.owner, h.machine].join(' ').toLowerCase().includes(q));
    if (!filtered.includes(selected)) selected = null;
    $('#runlabel').textContent = `${filtered.length} finished ${filtered.length === 1 ? 'run' : 'runs'}${recent() ? ' · last 50 per machine' : ' in window'}`;
    const list = $('#runlist');
    if (!filtered.length) {
      list.innerHTML = `<p class="dim">${runs.length ? 'No matching runs.' : 'No finished runs recorded.'}</p>`;
    } else {
      list.innerHTML = `<div class="runline headings"><span>Exit</span><span>Run · owner</span><span>Start · machine</span><span>Time</span><span>Avg cores</span><span>RAM peak</span><span>GPU peak</span><span>Written</span></div>` +
        filtered.map((h, i) => runRow(h, i, machines.find(x => x.id === h.machine))).join('') +
        '<p class="dim">Used / requested · memory and writes in GB · select a run to see when it ran</p>';
    }
    highlight();
  }

  function highlight() {
    for (const b of el.querySelectorAll('[data-index]')) b.ariaPressed = String(filtered[b.dataset.index] === selected);
    $('#runspan').textContent = selected ? selected.name + ' · ' + stamp(m.clk, selected.start) + ' – ' + stamp(m.clk, selected.end) : '';
    const band = $('.band');
    if (!band) return;
    band.hidden = !selected;
    if (!selected) return;
    const a = Math.max(start, selected.start), b = Math.min(end, selected.end);
    band.style.left = (a - start) / width * 100 + '%';
    band.style.width = (b - a) / width * 100 + '%';
  }

  function inspect(s, t) {
    const track = $('.track');
    if (!track) return;
    const agents = $('.measure.gpu small');
    if (agents) agents.textContent = Number.isFinite(s?.gpu_agents) ? n1(s.gpu_agents) + ' GB agents' : '';
    const time = s ? s.t : t, pos = (time - start) / width * 100 + '%';
    const text = stamp(m.clk, time);
    $('#at').textContent = text;
    $('#hint').textContent = !s ? 'No sample here' : el.clientWidth < 700 ? 'Tap a chart to inspect' : pinned ? 'Pinned · click to release · ← → step' : 'Hover to inspect · click to pin · ← → step';
    $('.cursor').style.left = pos;
    const i = s ? samples.indexOf(s) : samples.findLastIndex(p => p.t <= time);
    track.setAttribute('aria-valuenow', Math.max(0, i));
    const values = [];
    for (const row of el.querySelectorAll('[data-metric]')) {
      const r = row.dataset.metric, v = s && reading(m, r, s);
      const point = row.querySelector('.point');
      const label = v == null ? '–' : r.startsWith('busy-') ? busyPct(v) : r === 'pressure' ? rate(v) + '%' : amount(v) + (r === 'cores' ? '' : ' GB');
      row.querySelector('strong').textContent = label;
      if (r.startsWith('busy-')) {
        const io = s && driveIO(m, r.slice(5), s);
        const [read, write] = row.querySelectorAll('.rates b');
        read.textContent = rate(io?.read_mib_s);
        write.textContent = rate(io?.write_mib_s);
      } else if (r === 'pressure') {
        row.querySelector('small').textContent = v == null ? '' : 'All ' + rate(s.io_pressure.full) + '%';
      }
      values.push(metric(m, r) + ' ' + label);
      point.hidden = v == null;
      if (v != null) {
        point.style.left = pos;
        point.style.top = (63 - v / point.dataset.max * 60) / 66 * 100 + '%';
      }
    }
    track.setAttribute('aria-valuetext', [text, ...values].join(', '));
  }

  function draw(anchor) {
    $('#count').textContent = samples.length + (samples.length === 1 ? ' sample' : ' samples');
    if (mode === 'diskio') $('#count').append(' · 250 ms per drive every 10 min');
    $('#readout').hidden = !samples.length;
    $('#charts').innerHTML = charts(m, samples, start, end, mode === 'diskio');
    const focus = anchor && closestSample(samples, anchor.t);
    pinned = !!focus;
    inspect(focus || samples.at(-1));
    runs.sort((a, b) => b.end - a.end);
    renderRuns();
  }

  function tab(id) {
    request?.abort();
    mode = id;
    $('#usageview').hidden = $('#host').hidden = recent();
    $('#liveio').hidden = mode !== 'diskio';
    for (const button of el.querySelectorAll('.htop button:not(#closehist)')) button.ariaPressed = String(button.id === id);
    search.value = '';
    failed.ariaPressed = 'false';
    selected = null;
    el.scrollTop = 0;
  }

  function showRecent() {
    tab('recent');
    runs = machines.flatMap(x => x.runs).sort((a, b) => b.end - a.end);
    renderRuns();
  }

  function dashboardData() {
    samples = m.samples.filter(s => s.t >= start && s.t < end);
    runs = m.runs.filter(r => r.start < end && (r.start >= start || r.end > start));
  }

  async function load(to, run = null, anchor = null) {
    request?.abort();
    const ctrl = request = new AbortController();
    selected = null;
    pinned = false;
    const current = view().machines.find(x => x.id === m.id && !x.error);
    if (current) m = current;
    refreshIO();
    end = Math.min(now(), Math.ceil(to / 1000) * 1000);
    start = end - width;
    const {clk} = m;
    $('#host').value = m.id;
    $('#window').textContent = stamp(clk, start) + ' – ' + (clk.iso(start) === clk.iso(end) ? clk.hm(end) : stamp(clk, end));
    $('#historyDay').max = clk.iso(now());
    $('#historyDay').value = clk.iso(end - 1);
    $('#historyDay').removeAttribute('min');
    $('#earlier').disabled = false;
    $('#later').disabled = end >= now();
    for (const b of el.querySelectorAll('[data-hours]')) b.ariaPressed = String(+b.dataset.hours * H === width);
    $('#historyNotice').textContent = 'Loading history…';
    $('#readout').hidden = true;
    $('#runspan').textContent = $('#runlabel').textContent = '';
    $('#runlist').replaceChildren();
    $('#charts').replaceChildren();
    samples = runs = [];
    if (current && !view().stale && start >= m.now - 32 * H && m.samples.length < 400 && m.runs.length < 50) {
      dashboardData();
      $('#historyNotice').textContent = '';
    } else {
      const q = new URLSearchParams({machine: m.id, start: start / 1000, end: end / 1000});
      try {
        const res = await fetch('/api/history?' + q, {signal: AbortSignal.any([ctrl.signal, AbortSignal.timeout(8000)])});
        if (!res.ok) throw Error();
        const data = await res.json();
        if (ctrl.signal.aborted) return;
        samples = data.samples.map(s => ({...s, t: s.t * 1000})).sort((a, b) => a.t - b.t);
        runs = data.runs.map(r => ({...r, start: r.start * 1000, end: r.end * 1000, machine: m.id}));
        $('#historyNotice').textContent = '';
        $('#earlier').disabled = data.oldest == null || start <= data.oldest * 1000;
        if (data.oldest != null) $('#historyDay').min = clk.iso(data.oldest * 1000);
      } catch {
        if (ctrl.signal.aborted) return;
        dashboardData();
        $('#historyNotice').innerHTML = 'History unavailable. Showing up to 32h of samples and 50 recent runs. <button id="retry">Retry</button>';
        $('#earlier').disabled = start <= m.now - 32 * H;
        $('#historyDay').min = clk.iso(m.now - 32 * H);
      }
    }
    if (run) selected = runs.find(h => h.name === run.name && h.start === run.start && h.owner === run.owner);
    draw(anchor);
  }

  function showRun(h) {
    tab('usage');
    m = machines.find(x => x.id === h.machine);
    const range = runWindow(h, now());
    width = range.width;
    load(range.end, h);
  }

  function open(id, run, period = DAY) {
    machines = view().machines.filter(x => !x.error);
    if (!machines.length) return;
    m = machines.find(x => x.id === id) || machines[0];
    $('#host').innerHTML = machines.map(x => `<option>${esc(x.id)}</option>`).join('');
    width = period;
    end = now();
    if (run) showRun(run);
    else if (!id) showRecent();
    else { tab('usage'); load(now()); }
    el.showModal();
  }

  $('#host').onchange = e => { m = machines.find(x => x.id === e.target.value); load(end); };
  $('#historyDay').onchange = e => {
    if (!e.target.value || !e.target.validity.valid) return;
    width = DAY;
    load(e.target.valueAsNumber - m.clk.off + DAY);
  };
  search.oninput = renderRuns;
  el.onclose = () => { if (!el.open) request?.abort(); };
  el.onclick = e => {
    if (e.target === el) {
      const r = el.getBoundingClientRect();
      if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) el.close();
      return;
    }
    const b = e.target.closest('button');
    if (!b) return;
    if (b.id === 'closehist') el.close();
    if (b.id === 'recent') showRecent();
    if ((b.id === 'usage' || b.id === 'diskio') && mode !== b.id) {
      const anchor = !recent() && pinned && samples[+$('.track').getAttribute('aria-valuenow')];
      const run = selected;
      tab(b.id);
      load(end, run, anchor);
    }
    if (b.id === 'earlier') load(start);
    if (b.id === 'later') load(end + width);
    if (b.id === 'latest') load(now());
    if (b.id === 'retry') load(end, selected);
    if (b.dataset.hours) {
      const anchor = pinned && samples[+$('.track').getAttribute('aria-valuenow')];
      width = +b.dataset.hours * H;
      load(anchor ? anchor.t + width / 2 : end, null, anchor);
    }
    if (b.dataset.point != null) {
      pinned = true;
      inspect(samples[b.dataset.point]);
    }
    if (b.id === 'failed') { b.ariaPressed = String(b.ariaPressed !== 'true'); renderRuns(); }
    if (b.dataset.index != null) {
      const h = filtered[b.dataset.index];
      if (recent()) return showRun(h);
      selected = h === selected ? null : h;
      highlight();
      if (selected) $('#charts').scrollIntoView({block: 'nearest'});
    }
  };

  function scrub(e) {
    const track = e.target.closest('.track');
    if (!track) return;
    const box = track.getBoundingClientRect();
    const t = start + clamp((e.clientX - box.left) / box.width, 0, 1) * width;
    const s = closestSample(samples, t);
    if (!s) pinned = false;
    inspect(s, t);
  }
  const graph = $('#charts');
  graph.onpointermove = e => { if (!pinned) scrub(e); };
  graph.onpointerleave = () => { if (!pinned) inspect(samples.at(-1)); };
  graph.onclick = e => {
    if (!e.target.closest('.track')) return;
    pinned = e.pointerType === 'touch' || !pinned;
    scrub(e);
  };
  el.onkeydown = e => {
    if (e.target.matches('input,select') || e.altKey || e.metaKey || e.ctrlKey) return;
    if (e.key === 'f') return el.close();
    if (!samples?.length || recent()) return;
    const i = +$('.track').getAttribute('aria-valuenow');
    const next = {ArrowLeft: i - 1, ArrowRight: i + 1, Home: 0, End: samples.length - 1}[e.key];
    if (next == null) return;
    e.preventDefault();
    pinned = true;
    inspect(samples[clamp(next, 0, samples.length - 1)]);
  };
  return {open, refreshIO, destroy: () => request?.abort()};
}
