/**
 * Developer API plans and quotas.
 *
 * The ETB prices are placeholders pending sign-off from the business side —
 * treat them as configuration, not as a published price list.
 */

export const PLAN_IDS = ["free_beta", "builder_etb", "campus_etb"] as const;
export type PlanId = (typeof PLAN_IDS)[number];

export interface Plan {
  id: PlanId;
  name: string;
  priceEtb: number | null;
  period: "month" | null;
  dailyRequests: number;
  rpmLimit: number;
  maxTokensPerRequest: number;
  features: string[];
}

export const PLANS: Record<PlanId, Plan> = {
  free_beta: {
    id: "free_beta",
    name: "Free Beta",
    priceEtb: null,
    period: null,
    dailyRequests: 200,
    rpmLimit: 10,
    maxTokensPerRequest: 1024,
    features: [
      "minch-1.0-flash",
      "All four languages",
      "Local knowledge grounding",
      "Community support",
    ],
  },
  builder_etb: {
    id: "builder_etb",
    name: "Builder",
    priceEtb: 499,
    period: "month",
    dailyRequests: 5000,
    rpmLimit: 60,
    maxTokensPerRequest: 2048,
    features: [
      "minch-1.0-pro",
      "Priority routing across nodes",
      "Higher rate limits",
      "Email support",
    ],
  },
  campus_etb: {
    id: "campus_etb",
    name: "Campus",
    priceEtb: 1999,
    period: "month",
    dailyRequests: 20_000,
    rpmLimit: 240,
    maxTokensPerRequest: 4096,
    features: [
      "Everything in Builder",
      "Department-level keys",
      "Usage dashboards",
      "Onboarding support",
    ],
  },
};

export function isPlanId(value: unknown): value is PlanId {
  return typeof value === "string" && (PLAN_IDS as readonly string[]).includes(value);
}

export function getPlan(value: unknown): Plan {
  return isPlanId(value) ? PLANS[value] : PLANS.free_beta;
}

export function planList(): Plan[] {
  return PLAN_IDS.map((id) => PLANS[id]);
}
