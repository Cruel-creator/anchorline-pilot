// Paper-only assertion (FND-05). Messages name the rule and the variable, never
// the value supplied (D-07). The PK prefix is a fail-closed hint; the structural
// authority is the hard-coded paper flag and the host allow-list in client.ts.

export const PAPER_HOST = "paper-api.alpaca.markets";
export const ALLOWED_HOSTS: ReadonlySet<string> = new Set([PAPER_HOST, "data.alpaca.markets"]);

export class PaperGuardError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PaperGuardError";
  }
}

const BAD_URL = "PAPER_GUARD: ALPACA_BASE_URL must be https://paper-api.alpaca.markets";
const BAD_KEY = "PAPER_GUARD: ALPACA_KEY_ID is not a paper key";

export function assertPaperOnly(env: Readonly<Record<string, string | undefined>>): void {
  let u: URL;
  try {
    u = new URL(env.ALPACA_BASE_URL ?? "");
  } catch {
    throw new PaperGuardError(BAD_URL);
  }
  const okPath = u.pathname === "/" || u.pathname === "/v2" || u.pathname === "/v2/";
  if (
    u.protocol !== "https:" ||
    u.hostname !== PAPER_HOST ||
    u.port !== "" ||
    u.username !== "" ||
    u.password !== "" ||
    u.search !== "" ||
    u.hash !== "" ||
    !okPath
  ) {
    throw new PaperGuardError(BAD_URL);
  }
  if (!/^PK/.test(env.ALPACA_KEY_ID ?? "")) {
    throw new PaperGuardError(BAD_KEY);
  }
}
