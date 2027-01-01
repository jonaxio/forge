import { z } from "zod";

export const modelTiers = ["fast", "standard", "powerful"] as const;
export type ModelTier = typeof modelTiers[number];

// Resolution rates are only comparable within the same benchmark and version.
export const benchmarks = {
  pro: { label: "SWE-Bench Pro", standard: 30, powerful: 50 },
  multilingual: { label: "SWE-bench Multilingual", standard: 55, powerful: 70 },
  verified: { label: "SWE-bench Verified", standard: 55, powerful: 73 },
  terminal: { label: "Terminal-Bench 4.1", standard: 25, powerful: 55 }
} as const;

export type Benchmark = keyof typeof benchmarks;
const board = z.object({
  updatedAt: z.iso.datetime(),
  scores: z.record(z.string().regex(/^[a-z0-9][a-z0-9._-]{0,127}$/), z.number().min(0).max(100))
    .refine(scores => Object.keys(scores).length > 0 && Object.keys(scores).length <= 2000)
});
export const modelCatalogSchema = z.object({
  version: z.literal(1),
  pro: board,
  multilingual: board,
  verified: board,
  terminal: board
});
export type ModelCatalog = z.infer<typeof modelCatalogSchema>;

function modelId(model?: string) {
  return model?.trim().toLowerCase().replace(/^(openai|anthropic|google|deepseek|moonshotai|qwen|z-ai)\//, "") ?? "";
}

export function resolveModelTier(
  catalog: ModelCatalog | undefined,
  config: { defaultModel?: string; defaultTier?: ModelTier },
  override?: string
) {
  const model = modelId(override) || modelId(config.defaultModel);
  const configured = model === modelId(config.defaultModel) ? config.defaultTier : undefined;
  const evidence = (Object.keys(benchmarks) as Benchmark[]).flatMap(key => {
    const data = catalog?.[key];
    const score = data?.scores[model];
    if (!data || typeof score !== "number") return [];
    const { label, standard, powerful } = benchmarks[key];
    return [{ label, score, updatedAt: data.updatedAt, vote: score >= powerful ? 1 : score < standard ? -1 : 0 }];
  });
  const votes = evidence.reduce((sum, item) => sum + item.vote, 0);
  const tier: ModelTier = configured ?? (votes > 0 ? "powerful" : votes < 0 ? "fast" : "standard");
  return { tier, configured, evidence };
}
