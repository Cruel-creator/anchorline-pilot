import { dec } from "./num";

export const PILOT_START = "2026-12-14";
export const PILOT_END = "2026-12-18";

export function inPilot(entry: string | null, exit: string | null) {
  return !!entry && !!exit && entry >= PILOT_START && entry <= exit && exit <= PILOT_END;
}

// Use the exact exchange session. An older snapshot would silently span multiple days.
export function periodChange(
  history: readonly { date: string; equity: string }[],
  sessions: readonly { date: string }[] | null,
  equity: string | null,
  from: string,
  startingNav: string | number,
) {
  const live = dec(equity);
  if (!live) return null;
  if (from === PILOT_START) return live.minus(startingNav).toFixed(2);
  const previous = sessions?.map(s => s.date).filter(date => date < from).sort().pop();
  const base = previous && dec(history.find(h => h.date === previous)?.equity);
  return base ? live.minus(base).toFixed(2) : null;
}
