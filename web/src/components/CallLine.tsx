/**
 * The product's one picture: a phone call drawn as a line. The practice scammer is a jagged rust line, the coach a calm green
 * wave, and the mark between them is the moment the call changed hands. Every state of a call (and of a family's sign-up) has
 * its own drawing, so the state reads before the words do. The words always say it too: the drawing is aria-hidden.
 *
 * Strokes are drawn in a stretched SVG with non-scaling strokes; the round marks sit in an HTML layer so they stay round.
 */

export type LineState =
  | "hero" // the home page: scammer, the change of hands, coach
  | "passed" // said no: a short act, a firm bar, then the coach
  | "caught" // went along: a longer act, the coach stepped in
  | "stopped" // stop phrase or distress: the act ends early, a short gentle coach, then the call ends
  | "inconclusive" // ended before anything was decided
  | "unknown" // we could not confirm the call was answered
  | "waiting" // waiting for the parent's yes
  | "ready" // said yes: a calm line, a call will come
  | "ended" // said no, unreachable or stopped: the line ends
  | "calling" // the judge's phone is ringing
  | "in_call"; // the act is on

type Seg = { kind: "scam" | "coach" | "flat" | "dotted" | "muted"; from: number; to: number };
type Mark = { at: number; kind: "reveal" | "no" | "stop" | "end" | "ring" | "live" | "next" };

const W = 400;
const MID = 28;

const SHAPES: Record<LineState, { segs: Seg[]; marks: Mark[] }> = {
  hero: { segs: [{ kind: "scam", from: 0, to: 52 }, { kind: "coach", from: 52, to: 100 }], marks: [{ at: 52, kind: "reveal" }] },
  passed: { segs: [{ kind: "scam", from: 0, to: 40 }, { kind: "coach", from: 40, to: 100 }], marks: [{ at: 40, kind: "no" }] },
  caught: { segs: [{ kind: "scam", from: 0, to: 64 }, { kind: "coach", from: 64, to: 100 }], marks: [{ at: 64, kind: "reveal" }] },
  stopped: { segs: [{ kind: "scam", from: 0, to: 34 }, { kind: "coach", from: 34, to: 66 }], marks: [{ at: 34, kind: "stop" }, { at: 66, kind: "end" }] },
  inconclusive: { segs: [{ kind: "scam", from: 0, to: 24 }, { kind: "muted", from: 24, to: 100 }], marks: [] },
  unknown: { segs: [{ kind: "muted", from: 0, to: 100 }], marks: [] },
  waiting: { segs: [{ kind: "dotted", from: 0, to: 100 }], marks: [{ at: 0, kind: "ring" }] },
  ready: { segs: [{ kind: "flat", from: 0, to: 100 }], marks: [{ at: 100, kind: "next" }] },
  ended: { segs: [{ kind: "muted", from: 0, to: 70 }], marks: [{ at: 70, kind: "end" }] },
  calling: { segs: [{ kind: "dotted", from: 0, to: 100 }], marks: [{ at: 0, kind: "ring" }] },
  in_call: { segs: [{ kind: "scam", from: 0, to: 100 }], marks: [{ at: 100, kind: "live" }] },
};

/** A fixed, hand-tuned jag pattern: a pressured voice, not noise. */
const JAG = [0, -13, 8, -5, 15, -10, 4, -14, 9, -3, 12, -9, 6, -15, 10, -6, 13, -11, 3, -8];

function jagged(x0: number, x1: number): string {
  const step = 9;
  const pts: string[] = [`M${x0.toFixed(1)} ${MID}`];
  let i = 1;
  for (let x = x0 + step; x < x1; x += step, i++) pts.push(`L${x.toFixed(1)} ${MID + (JAG[i % JAG.length] as number)}`);
  pts.push(`L${x1.toFixed(1)} ${MID}`);
  return pts.join(" ");
}

function wave(x0: number, x1: number, amp = 7): string {
  const half = 20;
  let d = `M${x0.toFixed(1)} ${MID}`;
  let up = true;
  for (let x = x0; x < x1 - 0.5; x += half, up = !up) {
    const end = Math.min(x + half, x1);
    const len = end - x;
    const y = up ? MID - amp : MID + amp;
    d += ` C${(x + len * 0.36).toFixed(1)} ${y} ${(x + len * 0.64).toFixed(1)} ${y} ${end.toFixed(1)} ${MID}`;
  }
  return d;
}

const flat = (x0: number, x1: number) => `M${x0.toFixed(1)} ${MID} L${x1.toFixed(1)} ${MID}`;

function pathFor(s: Seg): string {
  const x0 = (s.from / 100) * W;
  const x1 = (s.to / 100) * W;
  if (s.kind === "scam") return jagged(x0, x1);
  if (s.kind === "coach") return wave(x0, x1);
  return flat(x0, x1);
}

/**
 * `silent`: the parent never heard the coach (the report's parentNeedsTelling), so no coach wave is drawn: the line ends at the
 * moment the act ended.
 */
export function CallLine({ state, size = "md", className, silent = false }: { state: LineState; size?: "sm" | "md" | "lg"; className?: string; silent?: boolean }) {
  const full = SHAPES[state];
  const shape = silent
    ? { segs: full.segs.filter((s) => s.kind !== "coach"), marks: full.marks.filter((m) => m.kind !== "end") }
    : full;
  return (
    <div className={`callline callline--${size} callline--${state}${silent ? " callline--silent" : ""}${className ? ` ${className}` : ""}`} aria-hidden="true">
      <svg viewBox={`0 0 ${W} 56`} preserveAspectRatio="none" focusable="false">
        {shape.segs.map((s, i) => (
          <path key={i} d={pathFor(s)} className={`callline__seg callline__seg--${s.kind}`} vectorEffect="non-scaling-stroke" />
        ))}
      </svg>
      {shape.marks.map((m, i) => (
        <span key={i} className={`callline__mark callline__mark--${m.kind}`} style={{ left: `calc(8px + (100% - 16px) * ${m.at / 100})` }} />
      ))}
    </div>
  );
}
