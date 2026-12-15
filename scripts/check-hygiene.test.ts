import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";

// FND-01 inside the unit suite: `npm run test` fails if the hygiene gate regresses.
function runHygiene(args: string[]) {
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (k.startsWith("GIT_")) delete env[k];
  return spawnSync(process.execPath, ["scripts/check-hygiene.mjs", ...args], {
    encoding: "utf8",
    env,
  });
}

describe("check-hygiene.mjs", () => {
  it("self-test passes (forced adds of prompt, env and secret files are blocked)", () => {
    const res = runHygiene(["--self-test"]);
    expect(res.stdout).not.toMatch(/SELFTEST FAIL/);
    expect(res.status).toBe(0);
  }, 60000);

  it("default scan of the tracked tree passes", () => {
    const res = runHygiene([]);
    expect(res.stdout).not.toMatch(/^FAIL /m);
    expect(res.status).toBe(0);
  }, 60000);
});
