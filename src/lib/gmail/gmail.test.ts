import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { upsertEnvLine } from "./envFile";
import { GMAIL_SCOPES } from "./client";
import { assertPhase1Recipients, buildRawMessage } from "./mime";
import { isFromPilotSender, parseAddress, pilotQuery } from "./sender";

const PILOT = "squad_1@pg27.mesaschool.co";
const GOOD_AUTH =
  "mx.google.com; dkim=pass header.i=@pg27.mesaschool.co header.s=google header.b=abc123; spf=pass (google.com: domain of squad_1@pg27.mesaschool.co designates 1.2.3.4 as permitted sender) smtp.mailfrom=squad_1@pg27.mesaschool.co; dmarc=pass (p=NONE sp=NONE dis=NONE) header.from=pg27.mesaschool.co";

describe("parseAddress", () => {
  it("returns the lower-cased single address from plain, named and quoted forms", () => {
    expect(parseAddress("Squad_1@PG27.mesaschool.co")).toBe(PILOT);
    expect(parseAddress("Squad One <squad_1@pg27.mesaschool.co>")).toBe(PILOT);
    expect(parseAddress('"Last, First" <squad_1@pg27.mesaschool.co>')).toBe(PILOT);
  });

  it("returns null for zero or several addresses", () => {
    expect(parseAddress("")).toBeNull();
    expect(parseAddress("no address here")).toBeNull();
    expect(parseAddress("a@x.com, b@y.com")).toBeNull();
    expect(parseAddress("A <a@x.com>, B <b@y.com>")).toBeNull();
  });
});

describe("pilotQuery", () => {
  it("is the label plus the exact sender", () => {
    expect(pilotQuery(PILOT)).toBe(`label:anchorline from:${PILOT}`);
    expect(pilotQuery(" Squad_1@PG27.mesaschool.co ")).toBe(`label:anchorline from:${PILOT}`);
  });
});

describe("isFromPilotSender", () => {
  const ok = (from: string, auth: string | string[] | undefined = GOOD_AUTH) =>
    isFromPilotSender({ from, authenticationResults: auth }, PILOT);

  it("accepts an exact From with dmarc=pass and an aligned dkim=pass", () => {
    expect(ok(`Squad One <${PILOT}>`)).toEqual({ ok: true, reasons: [] });
    expect(ok(PILOT.toUpperCase()).ok).toBe(true);
  });

  it("accepts an aligned dkim given as header.d", () => {
    const auth = "mx.google.com; dkim=pass header.d=pg27.mesaschool.co header.s=sel; dmarc=pass header.from=pg27.mesaschool.co";
    expect(ok(PILOT, auth).ok).toBe(true);
  });

  it("rejects a spoofed display name that shows the pilot address but sends from another", () => {
    const r = ok(`"${PILOT}" <attacker@evil.example>`);
    expect(r.ok).toBe(false);
    expect(r.reasons).toContain("from-mismatch");
  });

  it("rejects a lookalike domain", () => {
    const r = ok("squad_1@pg27.mesaschool.co.evil.example");
    expect(r.reasons).toContain("from-mismatch");
    expect(ok("squad_1@pg27-mesaschool.co").reasons).toContain("from-mismatch");
  });

  it("rejects dmarc=fail", () => {
    const auth = GOOD_AUTH.replace("dmarc=pass", "dmarc=fail");
    expect(ok(PILOT, auth).reasons).toEqual(["dmarc-not-pass"]);
  });

  it("rejects a dkim pass for another domain", () => {
    const auth = "mx.google.com; dkim=pass header.d=evil.example header.s=s; dmarc=pass header.from=pg27.mesaschool.co";
    expect(ok(PILOT, auth).reasons).toEqual(["dkim-not-aligned"]);
  });

  it("rejects a dkim that did not pass even when the domain matches", () => {
    const auth = "mx.google.com; dkim=fail header.d=pg27.mesaschool.co; dmarc=pass header.from=pg27.mesaschool.co";
    expect(ok(PILOT, auth).reasons).toEqual(["dkim-not-aligned"]);
  });

  it("rejects two From addresses", () => {
    const r = ok(`${PILOT}, attacker@evil.example`);
    expect(r.reasons).toContain("multiple-from");
  });

  it("rejects a missing Authentication-Results header and uses only the first of several", () => {
    expect(isFromPilotSender({ from: PILOT, authenticationResults: undefined }, PILOT).reasons).toEqual(["dmarc-not-pass", "dkim-not-aligned"]);
    const forged = [GOOD_AUTH.replace("dmarc=pass", "dmarc=fail"), GOOD_AUTH];
    expect(ok(PILOT, forged).reasons).toEqual(["dmarc-not-pass"]);
  });
});

describe("assertPhase1Recipients", () => {
  const opts = { ownerCc: "Owner@Example.com", pilotSender: PILOT };

  it("allows only the owner address, case-insensitively", () => {
    expect(() => assertPhase1Recipients(["owner@example.com"], opts)).not.toThrow();
    expect(() => assertPhase1Recipients(["OWNER@EXAMPLE.COM", "owner@example.com"], opts)).not.toThrow();
  });

  it("blocks the pilot sender, any third address, a mix and an empty list", () => {
    for (const bad of [[PILOT], [PILOT.toUpperCase()], ["other@example.com"], ["owner@example.com", PILOT], []]) {
      expect(() => assertPhase1Recipients(bad, opts)).toThrow("PHASE1_RECIPIENT_BLOCKED");
    }
  });
});

/** Unfolds the Subject header and decodes its RFC 2047 encoded words (Q or B). */
function decodeSubject(message: string): string {
  const unfolded = message.replace(/\r?\n[ \t]+/g, " ");
  const line = /^Subject: (.*)$/m.exec(unfolded)![1];
  const words = [...line.matchAll(/=\?UTF-8\?([BQ])\?([^?]*)\?=/g)];
  return words
    .map(([, enc, body]) => {
      if (enc === "B") return Buffer.from(body, "base64").toString("utf8");
      const bytes = Buffer.from(body.replace(/_/g, " ").replace(/=([0-9A-F]{2})/g, (_m, h: string) => String.fromCharCode(parseInt(h, 16))), "latin1");
      return bytes.toString("utf8");
    })
    .join("");
}

describe("buildRawMessage", () => {
  it("builds an RFC 822 message with the right To and a UTF-8 subject", async () => {
    const raw = await buildRawMessage({
      from: "bot@example.com",
      to: "owner@example.com",
      subject: "Anchorline pilot: Gmail access check – ₹",
      text: "hello\nworld",
    });
    expect(raw).toMatch(/^[A-Za-z0-9_-]+$/); // base64url, no padding or plus/slash
    const message = Buffer.from(raw, "base64url").toString("utf8");
    expect(message).toMatch(/^From: .*bot@example\.com/m);
    expect(message).toMatch(/^To: .*owner@example\.com/m);
    expect(decodeSubject(message)).toBe("Anchorline pilot: Gmail access check – ₹");
    expect(message).toContain("Content-Type: text/plain");
  });
});

describe("upsertEnvLine", () => {
  it("replaces an existing line and keeps every other line and the final newline", () => {
    const before = "A=1\nGMAIL_REFRESH_TOKEN=old\nB=2\n";
    expect(upsertEnvLine(before, "GMAIL_REFRESH_TOKEN", "new")).toBe("A=1\nGMAIL_REFRESH_TOKEN=new\nB=2\n");
  });

  it("appends when absent, handling a missing final newline, an empty file and CRLF", () => {
    expect(upsertEnvLine("A=1\n", "X", "y")).toBe("A=1\nX=y\n");
    expect(upsertEnvLine("A=1", "X", "y")).toBe("A=1\nX=y");
    expect(upsertEnvLine("", "X", "y")).toBe("X=y\n");
    expect(upsertEnvLine("A=1\r\nB=2\r\n", "B", "3")).toBe("A=1\r\nB=3\r\n");
  });

  it("does not match a longer name with the same prefix and rejects line injection", () => {
    expect(upsertEnvLine("GMAIL_REFRESH_TOKEN_OLD=1\n", "GMAIL_REFRESH_TOKEN", "v")).toBe("GMAIL_REFRESH_TOKEN_OLD=1\nGMAIL_REFRESH_TOKEN=v\n");
    expect(() => upsertEnvLine("", "X", "a\nB=2")).toThrow();
    expect(() => upsertEnvLine("", "bad name", "v")).toThrow();
  });
});

describe("scopes and import hygiene", () => {
  it("requests exactly gmail.send and gmail.readonly", () => {
    expect([...GMAIL_SCOPES]).toEqual([
      "https://www.googleapis.com/auth/gmail.send",
      "https://www.googleapis.com/auth/gmail.readonly",
    ]);
  });

  it("only src/lib/gmail/client.ts imports the Google API packages", () => {
    const hits: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const p = join(dir, name);
        if (statSync(p).isDirectory()) walk(p);
        else if (
          /\.(ts|tsx)$/.test(name) &&
          !name.endsWith(".test.ts") &&
          /from ["'](@googleapis\/gmail|google-auth-library|googleapis)["']/.test(readFileSync(p, "utf8"))
        ) {
          hits.push(p.replace(/\\/g, "/"));
        }
      }
    };
    walk("src");
    expect(hits).toEqual(["src/lib/gmail/client.ts"]);
  });
});
