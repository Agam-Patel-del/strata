// @ts-check

/**
 * Time axes shared by the charts: ticks on a continuous time scale (the Life
 * chart) and labels for a row of monthly columns (the overview's activity).
 */

const DAY = 86_400;
export const MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

/**
 * Axis ticks between t0 and t1 (unix seconds, UTC): years for spans of three
 * years or more, quarters down to nine months, months below. At most
 * `maxTicks` labels; a tick whose label repeats the unit above is marked
 * `major` (a new year).
 * @param {number} t0
 * @param {number} t1
 * @param {number} [maxTicks]
 * @returns {Array<{ t: number, label: string, major: boolean }>}
 */
export function timeTicks(t0, t1, maxTicks = 8) {
  if (!(t1 > t0)) return [];
  const span = t1 - t0;
  const unitMonths = span >= 3 * 365 * DAY ? 12 : span >= 270 * DAY ? 3 : 1;
  const start = new Date(t0 * 1000);
  let y = start.getUTCFullYear();
  let m = start.getUTCMonth();
  // First boundary at or after t0 that falls on the unit.
  m = Math.ceil(m / unitMonths) * unitMonths;
  /** @type {Array<{ t: number, label: string, major: boolean }>} */
  const all = [];
  for (let guard = 0; guard < 2000; guard += 1) {
    y += Math.floor(m / 12);
    m %= 12;
    const t = Date.UTC(y, m, 1) / 1000;
    if (t > t1) break;
    if (t >= t0) {
      const major = m === 0;
      all.push({
        t,
        label: unitMonths === 12 || major ? String(y) : MONTHS[m],
        major,
      });
    }
    m += unitMonths;
  }
  if (all.length <= maxTicks) return all;
  const stride = Math.ceil(all.length / maxTicks);
  // Keep the boundaries on a regular stride, preferring years.
  const offset = all.findIndex((tick) => tick.major);
  const base = offset >= 0 ? offset % stride : 0;
  return all.filter((_, i) => (i - base) % stride === 0);
}

/**
 * Labels under a row of consecutive monthly columns (`YYYY-MM`, oldest first),
 * at most about `maxLabels` of them. Up to 18 months, every month is named and
 * each year is marked where it starts. Up to three years, quarters. Beyond
 * that, years only, thinned to a regular stride. The first column always
 * names its year, unless the next year's label is too close.
 * @param {ReadonlyArray<string>} months
 * @param {number} [maxLabels]
 * @returns {Array<{ month: string|null, year: string|null }>}
 */
export function monthAxis(months, maxLabels = 14) {
  const n = months.length;
  const parsed = months.map((ym) => {
    const [y, m] = ym.split("-");
    return { y, m: Number(m) - 1 };
  });
  if (n <= 18) {
    return parsed.map(({ y, m }, i) => ({
      month: MONTHS[m] ?? null,
      year: i === 0 || m === 0 ? y : null,
    }));
  }
  /** @type {Array<{ month: string|null, year: string|null }>} */
  const out = parsed.map(() => ({ month: null, year: null }));
  if (n <= 36) {
    const quarters = parsed
      .map((p, i) => ({ ...p, i }))
      .filter((p) => p.m % 3 === 0);
    const stride = Math.max(1, Math.ceil(quarters.length / maxLabels));
    quarters.forEach((p, k) => {
      if (k % stride !== 0) return;
      out[p.i] = {
        month: p.m === 0 ? null : MONTHS[p.m],
        year: p.m === 0 ? p.y : null,
      };
    });
  } else {
    const januaries = parsed
      .map((p, i) => ({ ...p, i }))
      .filter((p) => p.m === 0);
    const stride = Math.max(1, Math.ceil(januaries.length / maxLabels));
    januaries.forEach((p, k) => {
      if (k % stride === 0) out[p.i] = { month: null, year: p.y };
    });
  }
  // Anchor the start, unless a label already sits within a few columns.
  const room = Math.max(4, Math.round(n / maxLabels / 2));
  const firstLabel = out.findIndex((l) => l.month || l.year);
  if (firstLabel !== 0 && (firstLabel < 0 || firstLabel >= room)) {
    out[0] = { month: MONTHS[parsed[0].m] ?? null, year: parsed[0].y };
  }
  return out;
}
