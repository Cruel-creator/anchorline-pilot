import { randomUUID } from "node:crypto";
import { like } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { closeDb, createScriptDb } from "@/db/client";
import { jobRuns } from "@/db/tables";
import { GET } from "@/app/api/jobs/heartbeat/route";

// Real Neon through .env.local. Every execution id starts with "test:" and is cleaned up.
const script = createScriptDb();
const ids: string[] = [];

function req(headers: Record<string, string>) {
  return new Request("http://localhost/api/jobs/heartbeat", { method: "GET", headers });
}
const bearer = () => ({ authorization: `Bearer ${process.env.CRON_SECRET}` });

async function rowsFor(executionId: string) {
  const all = await script.db.select().from(jobRuns);
  return all.filter((r) => r.job === "heartbeat" && r.executionId === executionId);
}

afterAll(async () => {
  await script.db.delete(jobRuns).where(like(jobRuns.executionId, "test:%"));
  await script.close();
  await closeDb();
});

describe("heartbeat route against the real database", () => {
  it("writes one ok row for an authorised delivery, and de-dupes a repeat ce-id", async () => {
    const ceId = `test:${randomUUID()}`;
    ids.push(ceId);

    const first = await GET(req({ ...bearer(), "ce-id": ceId }));
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual({ status: "ok", job: "heartbeat" });

    let rows = await rowsFor(ceId);
    expect(rows).toHaveLength(1);
    expect(rows[0].status).toBe("ok");
    expect(rows[0].source).toBe("schedule");
    expect(rows[0].finishedAt).not.toBeNull();
    expect(rows[0].scheduledAt).toBeNull();
    expect(rows[0].duplicateCount).toBe(0);

    const second = await GET(req({ ...bearer(), "ce-id": ceId }));
    expect(second.status).toBe(200);
    expect(await second.json()).toEqual({ status: "duplicate", job: "heartbeat" });

    rows = await rowsFor(ceId);
    expect(rows).toHaveLength(1);
    expect(rows[0].duplicateCount).toBe(1);
  });

  it("answers 401 with no new row when Authorization is missing", async () => {
    const ceId = `test:${randomUUID()}`;
    const res = await GET(req({ "ce-id": ceId }));
    expect(res.status).toBe(401);
    expect(await rowsFor(ceId)).toHaveLength(0);
  });

  it("answers 401 with no new row for a wrong bearer", async () => {
    const ceId = `test:${randomUUID()}`;
    const res = await GET(req({ authorization: "Bearer wrong", "ce-id": ceId }));
    expect(res.status).toBe(401);
    expect(await rowsFor(ceId)).toHaveLength(0);
  });
});
