// Grabadora timeline, shared by the iPad page and the server.
// A recording is a list of takes. A take is appended at the end, or (like "Reemplazar" in Apple's Voice Memos)
// recorded over the timeline starting at a point that is named by its SOURCE position: "take k, offsetMs o".
// Naming the point by source position keeps the iPad (wall-clock durations) and the server (exact decoded
// durations) in agreement on where the new take goes.
export type TakeRef = { take: number; offsetMs: number };
export type TLTake = { n: number; durMs: number; ref?: TakeRef | null };
/** Take <take> plays from src0 to src1 (ms inside that take) at timeline position t0. */
export type Piece = { take: number; src0: number; src1: number; t0: number };

const end = (p: Piece) => p.t0 + (p.src1 - p.src0);

export function positionOf(pieces: Piece[], ref: TakeRef): number | null {
  for (const p of pieces) if (p.take === ref.take && ref.offsetMs >= p.src0 && ref.offsetMs < p.src1) return p.t0 + (ref.offsetMs - p.src0);
  return null;
}

export function locate(pieces: Piece[], t: number): TakeRef | null {
  for (const p of pieces) if (t >= p.t0 && t < end(p)) return { take: p.take, offsetMs: p.src0 + (t - p.t0) };
  return null;
}

export function pieceAt(pieces: Piece[], t: number): Piece | null {
  for (const p of pieces) if (t >= p.t0 && t < end(p)) return p;
  return null;
}

function overwrite(pieces: Piece[], at: number, take: number, dur: number): Piece[] {
  const out: Piece[] = [];
  const stop = at + dur;
  for (const p of pieces) {
    const pe = end(p);
    if (pe <= at || p.t0 >= stop) { out.push(p); continue; }
    if (p.t0 < at) out.push({ ...p, src1: p.src0 + (at - p.t0) });
    if (pe > stop) out.push({ take: p.take, src0: p.src0 + (stop - p.t0), src1: p.src1, t0: stop });
  }
  out.push({ take, src0: 0, src1: dur, t0: at });
  return out.filter((p) => p.src1 - p.src0 > 0).sort((a, b) => a.t0 - b.t0);
}

export function compose(takes: TLTake[]): { pieces: Piece[]; length: number } {
  let pieces: Piece[] = [];
  let length = 0;
  for (const t of [...takes].sort((a, b) => a.n - b.n)) {
    if (!(t.durMs > 0)) continue;
    const at = (t.ref ? positionOf(pieces, t.ref) : null) ?? length;
    pieces = overwrite(pieces, at, t.n, t.durMs);
    length = Math.max(length, at + t.durMs);
  }
  return { pieces, length };
}
