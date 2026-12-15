import * as hw from './hw.js';

export const RES = [...hw.RES, 'hdd1', 'hdd2'];
export const RI = {...hw.RI, hdd1: 'disk', hdd2: 'disk'};
export const RSTEP = {...hw.RSTEP, hdd1: 1, hdd2: 1};
export const isDrive = r => RI[r] === 'disk';
export const resources = m => RES.filter(r => isDrive(r) ? m.drives[r] && !m.drives[r].offline : r !== 'gpu' || m.gpu);
export const label = (m, r) => m.drives[r]?.label || hw.RN[r] || 'Disk';
export const hardOf = (m, r) => isDrive(r) ? m.drives[r].free : hw.hardOf(m, r);
export const onDrive = (c, r) => c && c.diskTarget === r;

export function driveLine(l, r) {
  if (!isDrive(r)) return l;
  return {...l, b: onDrive(l.b, r) ? l.b : null, job: onDrive(l.job, r) ? l.job : null};
}

export function lineAmt(l, r) {
  return hw.lineAmt(driveLine(l, r), isDrive(r) ? 'disk' : r);
}

export function used(job, r) {
  return isDrive(r) ? (onDrive(job, r) ? job.written : 0) : job.use[r] || 0;
}

export function segments(m, lines, r, a, b, now, exAll = false) {
  if (!isDrive(r)) return hw.segs(m, lines, r, a, b, now, exAll);
  const tl = {disk: m.driveTimelines[r]};
  const projected = lines.map(l => {
    const row = driveLine(l, r), j = row.job;
    if (j?.written) row.job = {...j, disk: Math.max(0, j.disk - j.written), written: 0};
    return row;
  });
  return hw.segs({...m, tl}, projected, 'disk', a, b, now);
}

export const driveIO = (m, r, sample = m.live) => sample?.drive_io?.[m.drives[r].mount];
export const rate = v => Number.isFinite(v) ? v.toFixed(v >= 10000 ? 1 : 2) : '–';
export const busyPct = v => Number.isFinite(v) ? v.toFixed(1) + '%' : '–';
export function pressureMarkup(p) {
  const pct = v => Number.isFinite(v) ? rate(v) + '%' : '–';
  return `<span>I/O stalls · 10s</span><span>Some <b>${pct(p?.some)}</b></span><span>All <b>${pct(p?.full)}</b></span>`;
}
