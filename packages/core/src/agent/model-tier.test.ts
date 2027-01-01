import { describe, expect, it } from "vitest";
import { modelCatalogSchema, resolveModelTier } from "./model-tier.js";

const updatedAt = "2026-10-01T00:00:00.000Z";
const catalog = modelCatalogSchema.parse({
  version: 1,
  pro: { updatedAt, scores: { alpha: 50, beta: 29, mixed: 70 } },
  multilingual: { updatedAt, scores: { mixed: 54 } },
  verified: { updatedAt, scores: { gamma: 55 } },
  terminal: { updatedAt, scores: { delta: 0 } }
});

describe("automatic model tiers", () => {
  it("uses exact model IDs and combines benchmark-specific thresholds", () => {
    const resolve = (defaultModel?: string) => resolveModelTier(catalog, { defaultModel });
    expect(resolve(" OpenAI/ALPHA ").tier).toBe("powerful");
    expect(resolve("beta").tier).toBe("fast");
    expect(resolve("delta").tier).toBe("fast");
    expect(resolve("mixed").tier).toBe("standard");
    expect(resolve("mixed").evidence).toHaveLength(2);
    expect(resolve("gamma").tier).toBe("standard");
    for (const model of [undefined, "", "custom/alpha", "alpha-latest", "constructor"]) {
      expect(resolve(model)).toMatchObject({ tier: "standard", evidence: [] });
    }
  });

  it("retains explicit defaults only for the configured model", () => {
    const config = { defaultModel: "alpha", defaultTier: "standard" as const };
    expect(resolveModelTier(catalog, config, "openai/alpha").tier).toBe("standard");
    expect(resolveModelTier(catalog, config, "beta").tier).toBe("fast");
    expect(resolveModelTier(undefined, { defaultTier: "powerful" }).tier).toBe("powerful");
    expect(resolveModelTier(undefined, {}).tier).toBe("standard");
  });
});
