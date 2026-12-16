import type { getDb } from "@/db/client";
import type { Clock } from "@/lib/clock";
import { getSecEnv } from "@/lib/env";
import { defaultAssessPort, type AssessPort } from "@/lib/research/newsAssess";
import type { EarningsSource } from "@/lib/research/earnings";
import { createEarningsSource } from "@/lib/research/finnhubEarnings";
import { buildRiskProfile } from "@/lib/research/profile";
import { createSecPort, type SecPort } from "@/lib/research/secPort";
import type { BrokerPort } from "./broker";
import type { RiskDeps } from "./entries";

// Production wiring of the company check. Every dependency degrades on its own: no SEC_CONTACT_EMAIL means no SEC
// data, no Gemini key means only stored news assessments are used. Neither blocks an entry by being missing.

type Db = Pick<ReturnType<typeof getDb>, "select" | "insert">;

export function defaultSecEmail(): string | undefined {
  try {
    return getSecEnv().SEC_CONTACT_EMAIL;
  } catch {
    return undefined;
  }
}

export function createRiskDeps(args: {
  db: Db;
  broker: Pick<BrokerPort, "getDailyBars">;
  clock: Clock;
  sec?: SecPort;
  assess?: AssessPort | null;
  earnings?: EarningsSource;
  negativeIds?: boolean;
  fetch?: typeof fetch;
}): RiskDeps {
  const sec = args.sec ?? createSecPort({ db: args.db, email: defaultSecEmail(), now: () => args.clock.now(), ...(args.fetch ? { fetch: args.fetch } : {}) });
  const earnings = args.earnings ?? createEarningsSource(args.fetch ? { fetch: args.fetch } : {});
  const assess = args.assess === undefined ? defaultAssessPort() : args.assess;
  return {
    buildProfile: (a) =>
      buildRiskProfile({ db: args.db, broker: args.broker, sec, assess, earnings, now: args.clock.now(), ...(args.negativeIds ? { negativeIds: true } : {}) }, a),
  };
}
