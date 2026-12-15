// Boot-time paper guard (FND-05). Next calls register() once per server instance
// before it serves requests. A throw alone would not stop serving, so a failed
// assertion exits the process (in bootGuard.ts): a misconfigured deployment
// refuses to serve. The node-only part is imported lazily so the Edge bundle of
// this file never sees process.exit.
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME === "nodejs" && process.env.NEXT_PHASE !== "phase-production-build") {
    const { enforcePaperOnlyOrExit } = await import("./lib/alpaca/bootGuard");
    enforcePaperOnlyOrExit(process.env);
  }
}
