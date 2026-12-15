import { nextSessionOnOrAfter, type Session } from "./sessions";

// Exit-by rule: the entry session is day 1, the position must be closed by the close of session
// MAX_HOLD_SESSIONS. An entry on a non-session date starts from the next session.
export const MAX_HOLD_SESSIONS = 3;

export function exitBySession(sessions: readonly Session[], entryDate: string, maxHold: number = MAX_HOLD_SESSIONS): Session {
  const i = nextSessionOnOrAfter(sessions, entryDate);
  // Fail closed rather than guess when the cached window does not reach day 3.
  if (i < 0 || i + maxHold - 1 >= sessions.length) throw new Error("CALENDAR_WINDOW_TOO_SHORT");
  return sessions[i + maxHold - 1];
}
