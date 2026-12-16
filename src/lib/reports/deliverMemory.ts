import { AMBIGUOUS_PREFIX, MAX_SEND_ATTEMPTS, type DeliveryRow, type DeliveryStore } from "./deliver";

// In-memory DeliveryStore with the same compare-and-set rules as the Postgres one. Used by unit tests only:
// every method body is synchronous, so interleaving across awaits behaves like row-level atomic updates.

export interface MemoryStore extends DeliveryStore {
  rows: DeliveryRow[];
  bodies: Map<string, { subject: string; text: string; html: string }>;
  messageIds: Map<string, string | null>;
  seed(row: Partial<DeliveryRow> & { reportDate: string; kind: string }): DeliveryRow;
}

export function createMemoryStore(): MemoryStore {
  const rows: DeliveryRow[] = [];
  const bodies: MemoryStore["bodies"] = new Map();
  const messageIds: MemoryStore["messageIds"] = new Map();
  const find = (id: string) => rows.find((r) => r.id === id);
  return {
    rows,
    bodies,
    messageIds,
    seed(p) {
      const row: DeliveryRow = {
        id: `row-${rows.length + 1}`,
        status: "ready",
        sendAttempts: 0,
        lastError: null,
        updatedAt: new Date("2026-11-03T13:29:00Z"),
        factPack: {},
        ...p,
      };
      rows.push(row);
      return row;
    },
    async load(reportDate, kind) {
      const r = rows.find((x) => x.reportDate === reportDate && x.kind === kind);
      return r ? { ...r } : null;
    },
    async claim(row, allowAmbiguous, now) {
      const r = find(row.id);
      if (!r) return false;
      const failedOk = r.status === "failed" && (allowAmbiguous || !(r.lastError ?? "").startsWith(AMBIGUOUS_PREFIX));
      if (!(r.status === "ready" || r.status === "skipped_unconfigured" || failedOk)) return false;
      if (r.sendAttempts >= MAX_SEND_ATTEMPTS) return false;
      r.status = "sending";
      r.sendAttempts += 1;
      r.updatedAt = now;
      return true;
    },
    async markSent(id, messageId, now) {
      const r = find(id);
      if (!r || r.status !== "sending") return false;
      Object.assign(r, { status: "sent", lastError: null, updatedAt: now });
      messageIds.set(id, messageId);
      return true;
    },
    async markFailed(id, error, now) {
      const r = find(id);
      if (!r || r.status !== "sending") return false;
      Object.assign(r, { status: "failed", lastError: error, updatedAt: now });
      return true;
    },
    async markUnconfigured(id, reason, now) {
      const r = find(id);
      if (!r || !(r.status === "ready" || r.status === "skipped_unconfigured")) return false;
      Object.assign(r, { status: "skipped_unconfigured", lastError: `unconfigured: ${reason}`, updatedAt: now });
      return true;
    },
    async markStuck(row, now) {
      const r = find(row.id);
      if (!r || r.status !== "sending" || r.updatedAt.getTime() !== row.updatedAt.getTime()) return false;
      Object.assign(r, { status: "failed", lastError: `${AMBIGUOUS_PREFIX} stuck in sending`, updatedAt: now });
      return true;
    },
    async saveBody(id, email) {
      bodies.set(id, email);
    },
  };
}
