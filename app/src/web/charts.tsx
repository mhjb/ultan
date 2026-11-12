/** Server-rendered SVG bar charts for staff analytics (REP-7). */

export type ChartBar = { label: string; value: number };

export function BarChart(props: {
  title: string;
  bars: ChartBar[];
  unit?: string;
}) {
  const width = 560;
  const height = 160;
  const pad = { top: 12, right: 12, bottom: 36, left: 36 };
  const innerW = width - pad.left - pad.right;
  const innerH = height - pad.top - pad.bottom;
  const max = Math.max(1, ...props.bars.map((bar) => bar.value));
  const gap = 6;
  const barW = props.bars.length === 0 ? 0 : (innerW - gap * (props.bars.length - 1)) / props.bars.length;
  const total = props.bars.reduce((sum, bar) => sum + bar.value, 0);
  return (
    <figure class="chart">
      <figcaption>
        {props.title}
        {props.bars.length > 0 ? (
          <span class="muted">
            {" "}
            · {total}
            {props.unit ? ` ${props.unit}` : ""}
          </span>
        ) : null}
      </figcaption>
      {props.bars.length === 0 ? (
        <p class="empty">No data yet.</p>
      ) : (
        <>
          <svg class="chart-svg" viewBox={`0 0 ${width} ${height}`} role="img" aria-label={props.title}>
            {props.bars.map((bar, index) => {
              const h = (bar.value / max) * innerH;
              const x = pad.left + index * (barW + gap);
              const y = pad.top + innerH - h;
              return (
                <g>
                  <rect x={x} y={y} width={Math.max(barW, 1)} height={Math.max(h, 0)} fill="var(--ink)" />
                  <text
                    x={x + barW / 2}
                    y={height - 10}
                    text-anchor="middle"
                    font-size="11"
                    fill="var(--muted)"
                  >
                    {bar.label}
                  </text>
                </g>
              );
            })}
          </svg>
          <table class="chart-table">
            <caption class="visually-hidden">{props.title}</caption>
            <thead>
              <tr>
                <th scope="col">Week</th>
                <th scope="col">Count</th>
              </tr>
            </thead>
            <tbody>
              {props.bars.map((bar) => (
                <tr>
                  <td>{bar.label}</td>
                  <td class="call">{bar.value}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </figure>
  );
}

/** Last N ISO weeks as YYYY-Www labels with zero-filled counts. */
export function weekSeries(
  rows: { week: string; n: number }[],
  weeks = 12,
  now = new Date(),
): ChartBar[] {
  const map = new Map(rows.map((row) => [row.week, row.n]));
  const out: ChartBar[] = [];
  for (let i = weeks - 1; i >= 0; i -= 1) {
    const d = new Date(now.getTime());
    d.setUTCDate(d.getUTCDate() - i * 7);
    const key = isoWeekKey(d);
    const short = key.slice(2); // drop century for labels: 26-W12 style from 2026-W12
    out.push({ label: short.replace("-W", " W"), value: map.get(key) ?? 0 });
  }
  return out;
}

export function isoWeekKey(date: Date): string {
  const d = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const day = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - day);
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  const week = Math.ceil((((d.getTime() - yearStart.getTime()) / 86400000) + 1) / 7);
  return `${d.getUTCFullYear()}-W${String(week).padStart(2, "0")}`;
}
