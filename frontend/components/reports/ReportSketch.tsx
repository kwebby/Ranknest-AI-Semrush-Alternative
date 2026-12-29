/**
 * A small picture of what each report's chart looks like, for the cards and the gallery on All Reports.
 *
 * These show the kind of chart, never the user's numbers, so they're always hidden from screen
 * readers. Loading a report is recorded in the property's Brain as the user opening it
 * (app/api/gsc/reports, app/api/gsc/indexation), so All Reports doesn't load nine just to draw them.
 */

export type SketchKind = "ladder" | "gaps" | "slopes" | "links" | "scatter" | "tiles" | "grid" | "bubbles" | "flow" | "engines";

const A = "var(--s1)", B = "var(--s2)", QUIET = "var(--line2)", REF = "var(--ref)", ACC = "var(--acc)";

const SKETCHES: Record<SketchKind, React.ReactNode> = {
  ladder: (
    <>
      <path d="M8 64H232M8 84H232M8 104H232" stroke={QUIET} strokeWidth={2} />
      {[28, 68, 108, 148, 188].map((x, i) => (
        <g key={x}>
          <rect x={x} y={44 - 32 + i * 6} width={20} height={32 - i * 6} rx={2} fill={A} />
          <path d={`M${x + 10} 44V${70 + ((i * 17) % 44)}`} stroke={ACC} strokeWidth={2} />
          <circle cx={x + 10} cy={70 + ((i * 17) % 44)} r={5} fill={ACC} />
        </g>
      ))}
      <path d="M8 44H232" stroke={ACC} strokeWidth={3} />
    </>
  ),
  gaps: (
    <>
      <path d="M20 8V124M90 8V124M160 8V124M230 8V124" stroke={QUIET} strokeWidth={1} />
      {[[40, 190], [70, 210], [36, 130], [58, 144], [30, 108]].map(([a, b], i) => (
        <g key={i}>
          <path d={`M${a} ${20 + i * 23}H${b}`} stroke={A} strokeWidth={3} />
          <circle cx={b} cy={20 + i * 23} r={5} fill={A} />
          <circle cx={a} cy={20 + i * 23} r={4.5} fill="var(--panel)" stroke={REF} strokeWidth={2.5} />
        </g>
      ))}
    </>
  ),
  slopes: (
    <>
      <path d="M40 8V124M200 8V124" stroke={QUIET} strokeWidth={2} />
      {[[92, 24, A], [70, 46, A], [110, 78, A], [34, 60, B], [58, 106, B]].map(([a, b, color], i) => (
        <g key={i} stroke={String(color)} fill={String(color)}>
          <path d={`M40 ${a}L200 ${b}`} strokeWidth={2.5} />
          <circle cx={40} cy={Number(a)} r={3.5} />
          <circle cx={200} cy={Number(b)} r={3.5} />
        </g>
      ))}
    </>
  ),
  links: (
    <>
      <path d="M80 34C130 34 120 24 166 24" stroke={A} strokeWidth={9} fill="none" />
      <path d="M80 42C130 42 120 64 166 64" stroke={B} strokeWidth={4} fill="none" />
      <path d="M80 96C130 96 120 104 166 104" stroke={A} strokeWidth={7} fill="none" />
      <path d="M80 88C130 88 120 70 166 70" stroke={B} strokeWidth={4} fill="none" />
      {[[10, 24, 70], [10, 78, 70], [166, 14, 64], [166, 56, 64], [166, 94, 64]].map(([x, y, w]) => (
        <rect key={`${x} ${y}`} x={x} y={y} width={w} height={x === 10 ? 28 : 20} rx={4} fill="var(--raise)" stroke={QUIET} />
      ))}
    </>
  ),
  scatter: (
    <>
      <rect x={10} y={8} width={84} height={112} fill="var(--tint)" />
      <path d="M94 8V120M152 8V120" stroke={QUIET} strokeDasharray="4 4" />
      <path d="M10 8V120H232" stroke={QUIET} strokeWidth={2} fill="none" />
      {[[34, 40, 8], [62, 28, 9], [80, 56, 6], [116, 34, 6], [134, 70, 4], [170, 60, 4], [204, 84, 3]].map(([x, y, r]) => (
        <circle key={`${x} ${y}`} cx={x} cy={y} r={r} fill={A} />
      ))}
      {Array.from({ length: 26 }, (_, i) => (
        <circle key={i} cx={18 + ((i * 47) % 208)} cy={94 + ((i * 13) % 22)} r={1.6} fill={A} opacity={0.5} />
      ))}
    </>
  ),
  tiles: (
    <>
      <path d="M12 14H176" stroke="var(--ok)" strokeWidth={12} />
      <path d="M179 14H210" stroke="var(--bad)" strokeWidth={12} />
      <path d="M213 14H228" stroke={REF} strokeWidth={12} opacity={0.4} />
      {[
        [12, 34, 84, 90, "var(--raise)"], [98, 34, 70, 42, "var(--mid)"], [98, 78, 40, 46, "var(--mid)"],
        [140, 78, 28, 46, "var(--bad)"], [170, 34, 58, 56, "var(--bad)"], [170, 92, 58, 32, "var(--bad)"],
      ].map(([x, y, w, h, fill]) => (
        <rect key={`${x} ${y}`} x={x} y={y} width={w} height={h} rx={3} fill={String(fill)} opacity={fill === "var(--raise)" ? 1 : 0.4} stroke={QUIET} />
      ))}
    </>
  ),
  grid: (
    <>
      {[0, 1, 2, 3, 4].map((c) => (
        <path key={c} d={`M${14 + c * 45} 10V122`} stroke={QUIET} strokeWidth={1.5} />
      ))}
      {[0, 1, 2, 3, 4].flatMap((r) =>
        [38, 22, 14, 9, 5].map((w, c) => <rect key={`${r} ${c}`} x={14 + c * 45} y={14 + r * 22} width={Math.max(3, w - r * 2 * (c ? 1 : 3))} height={13} rx={2} fill={A} />),
      )}
    </>
  ),
  bubbles: (
    <>
      {[[74, 66, 46], [152, 50, 32], [196, 92, 22], [140, 106, 18], [206, 34, 13], [22, 22, 11]].map(([x, y, r]) => (
        <circle key={`${x} ${y}`} cx={x} cy={y} r={r} fill={A} opacity={0.75} stroke="var(--panel)" strokeWidth={2} />
      ))}
    </>
  ),
  engines: (
    <>
      <path d="M8 120H232" stroke={QUIET} strokeWidth={2} />
      {[[60, 150], [96, 132], [40, 190], [120, 160], [70, 104]].map(([a, b], i) => (
        <g key={i}>
          <path d={`M${a} ${18 + i * 22}H${b}`} stroke={QUIET} strokeWidth={3} />
          <circle cx={a} cy={18 + i * 22} r={6} fill={A} />
          <circle cx={b} cy={18 + i * 22} r={6} fill={B} />
        </g>
      ))}
    </>
  ),
  flow: (
    <>
      {[[22, 26, 10], [30, 72, 5], [58, 32, 7], [64, 106, 4], [92, 78, 8], [112, 110, 5]].map(([a, b, w]) => (
        <path key={`${a} ${b}`} d={`M40 ${a}C120 ${a} 120 ${b} 200 ${b}`} stroke={A} strokeWidth={w} fill="none" opacity={0.45} />
      ))}
      {[[12, 12, 34], [12, 52, 22], [12, 82, 22], [12, 108, 14]].map(([x, y, h]) => (
        <rect key={y} x={x} y={y} width={28} height={h} rx={3} fill={REF} />
      ))}
      {[[200, 14, 30], [200, 62, 26], [200, 100, 18]].map(([x, y, h]) => (
        <rect key={y} x={x} y={y} width={28} height={h} rx={3} fill={REF} />
      ))}
    </>
  ),
};

export function ReportSketch({ kind, className = "" }: { kind: SketchKind; className?: string }) {
  return (
    <svg aria-hidden viewBox="0 0 240 132" className={className}>
      {SKETCHES[kind]}
    </svg>
  );
}
