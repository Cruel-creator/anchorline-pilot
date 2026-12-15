// Injectable time source (FND-06): every time-dependent function takes a Clock so tests and
// Phase 5 replay never depend on the wall clock.
export interface Clock {
  now(): Date;
}

export const systemClock: Clock = { now: () => new Date() };

/** Always returns a new Date of the same instant. Throws on an invalid ISO string. */
export function fixedClock(iso: string): Clock {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) throw new Error("fixedClock: invalid ISO date");
  return { now: () => new Date(ms) };
}
