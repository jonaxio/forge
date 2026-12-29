import { exitEvaluationResultSchema, verifyCommandResultSchema } from "@forge/core";
import type { NodeRun } from "@forge/sdk";
import { z } from "zod";

const record = z.object({
  attempt: z.number().int().positive(),
  checkedAt: z.string(),
  criteria: z.array(z.string()).default([]),
  outputs: z.array(z.union([z.object({ artifact: z.string() }), z.object({ ref: z.string() })])).default([]),
  verifyCommands: z.array(verifyCommandResultSchema),
  evaluation: exitEvaluationResultSchema.nullable(),
  requiresHumanReview: z.boolean().optional(),
  outputVersion: z.string().optional(),
  browser: z.boolean().optional()
});

export function nodeEvidence(node: NodeRun) {
  if (!node.verificationOutput) return;
  try {
    const result = record.parse(JSON.parse(node.verificationOutput));
    if (result.attempt === node.attemptCount) return result;
  } catch { return; }
}
