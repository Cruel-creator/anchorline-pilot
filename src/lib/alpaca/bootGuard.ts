// Node-only boot enforcement used by src/instrumentation.ts (FND-05).
import { PaperGuardError, assertPaperOnly } from "./guard";

export function enforcePaperOnlyOrExit(env: Readonly<Record<string, string | undefined>>): void {
  try {
    assertPaperOnly(env);
  } catch (err) {
    if (err instanceof PaperGuardError) {
      console.error("PAPER_GUARD: refusing to start", err.message);
      process.exit(1);
    }
    throw err;
  }
}
