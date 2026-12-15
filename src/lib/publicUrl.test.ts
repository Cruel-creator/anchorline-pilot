import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { EnvError } from "./env";
import { publicUrl } from "./publicUrl";

const BASE = "https://anchorline-pilot-nu.vercel.app";

describe("publicUrl", () => {
  it.each([
    ["https://x.example", "a/b"],
    ["https://x.example/", "a/b"],
    ["https://x.example", "/a/b"],
    ["https://x.example/", "/a/b"],
  ])("joins base %s and path %s with exactly one slash", (base, path) => {
    expect(publicUrl(path, { PUBLIC_BASE_URL: base })).toBe("https://x.example/a/b");
  });

  it("returns the base plus a slash for an empty path and for the default", () => {
    expect(publicUrl("", { PUBLIC_BASE_URL: BASE })).toBe(`${BASE}/`);
    expect(publicUrl(undefined, { PUBLIC_BASE_URL: BASE })).toBe(`${BASE}/`);
    expect(publicUrl("/", { PUBLIC_BASE_URL: `${BASE}/` })).toBe(`${BASE}/`);
  });

  it("throws EnvError when PUBLIC_BASE_URL is missing", () => {
    expect(() => publicUrl("/x", {})).toThrow(EnvError);
  });
});

describe("repo scan", () => {
  // The regex is assembled from pieces so this file cannot match itself.
  const forbidden = new RegExp(["\\bVERCEL_", "(?:URL|BRANCH_URL|PROJECT_PRODUCTION_URL)\\b"].join(""));

  function walk(dir: string, out: string[] = []): string[] {
    for (const name of readdirSync(dir)) {
      const full = join(dir, name);
      if (statSync(full).isDirectory()) walk(full, out);
      else if (/\.tsx?$/.test(name)) out.push(full);
    }
    return out;
  }

  it("no file under src/ references a Vercel deployment URL variable", () => {
    const self = resolve(__filename);
    const offenders = walk(resolve(__dirname, "..")).filter(
      (f) => resolve(f) !== self && forbidden.test(readFileSync(f, "utf8")),
    );
    expect(offenders).toEqual([]);
  });

  it("the scan regex still catches the variable family and allows the commit sha", () => {
    expect(forbidden.test("process.env." + "VERCEL_" + "URL")).toBe(true);
    expect(forbidden.test("VERCEL_" + "BRANCH_URL")).toBe(true);
    expect(forbidden.test("VERCEL_" + "PROJECT_PRODUCTION_URL")).toBe(true);
    expect(forbidden.test("VERCEL_GIT_COMMIT_SHA")).toBe(false);
  });
});
