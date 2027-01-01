import { modelTiers } from "@forge/core";
import { executorTypes, taskCollaborationModes } from "@forge/db";
import { z } from "zod";
import { browserSteps, isLocalPreview } from "../workspace/task-preview.js";

export const strategySchema = z.enum(["quick", "plan", "loop", "pair", "analysis"]);
export const taskEnvironment = {
  snapshot: z.boolean().optional(),
  setupCommand: z.string().trim().optional(),
  previewCommand: z.string().trim().max(1000).optional(),
  previewUrl: z.string().trim().refine(value => !value || isLocalPreview(value)).optional(),
  previewSelector: z.string().trim().refine(value => {
    try { return !value || browserSteps(value).length > 0; } catch { return false; }
  }).optional()
};

export const taskCollaboratorSchema = z.object({
  model: z.string().trim().min(1).max(256).regex(/^[^\s-]\S*$/).optional(),
  effort: z.enum(["low", "medium", "high"]).optional(),
  access: z.enum(["read", "write"]).optional(),
  tier: z.enum(modelTiers).optional(),
  scope: z.array(z.string().trim().min(1).max(1024)).max(64).optional(),
  objective: z.enum(["cost", "balanced", "speed", "quality"]).optional(),
  tokenBudget: z.number().int().positive().optional(),
  maxUpgrades: z.number().int().min(0).max(2).optional(),
  condition: z.enum(["always", "risk", "failure"]).optional(),
  duty: z.enum(["plan", "execute", "review"]).optional(),
  executorType: z.enum(executorTypes),
  id: z.string().trim().min(1).optional(),
  label: z.string().trim().min(1).optional(),
  localCliPreset: z.string().trim().nullable().optional(),
  modelConfigId: z.string().trim().nullable().optional(),
  role: z.string().trim().nullable().optional()
});

export const createDirectTaskSchema = z.object({
  baselineTaskId: z.string().trim().min(1).optional(),
  ...taskEnvironment,
  strategy: strategySchema.optional(),
  automatic: z.boolean().optional(),
  isolated: z.boolean().default(false),
  body: z.string().trim().min(1),
  collaborationMode: z.enum(taskCollaborationModes).optional(),
  collaborators: z.array(taskCollaboratorSchema).optional(),
  executorType: z.enum(executorTypes).optional(),
  localCliPreset: z.string().trim().nullable().optional(),
  projectId: z.string().trim().min(1).nullable().optional(),
  title: z.string().trim().min(1),
  verifyCommands: z.array(z.string().trim().min(1)).optional()
}).refine(value => !value.previewCommand || (value.isolated && value.previewUrl))
  .refine(value => !value.previewSelector || value.previewUrl);

export const updateDirectTaskSchema = z.object({
  decisions: z.array(z.string().trim().min(1).max(500)).max(20).optional(),
  body: z.string().trim().min(1).optional(),
  collaborationMode: z.enum(taskCollaborationModes).optional(),
  collaborators: z.array(taskCollaboratorSchema).optional(),
  executorType: z.enum(executorTypes).optional(),
  localCliPreset: z.string().trim().nullable().optional(),
  title: z.string().trim().min(1).optional(),
  verifyCommands: z.array(z.string().trim().min(1)).optional()
});

export const planParallelScopesSchema = z.object({
  goal: z.string().trim().min(1),
  members: z.array(taskCollaboratorSchema).min(2).max(8),
  projectId: z.string().trim().min(1).nullable().optional()
});

export const runDirectTaskSchema = z.object({
  phase: z.object({
    action: z.enum(["implement", "inspect"]), runId: z.string().min(1),
    ids: z.array(z.string().regex(/^F\d+$/)).max(60).optional()
  }).optional(),
  consumePending: z.boolean().optional(),
  collaborationMode: z.enum(taskCollaborationModes).optional(),
  collaborators: z.array(taskCollaboratorSchema).optional(),
  executorType: z.enum(executorTypes).optional(),
  feedback: z.string().trim().optional(),
  autoApplyAfterRun: z.object({ complete: z.boolean() }).optional(),
  localCliPreset: z.string().trim().nullable().optional(),
  maxRetries: z.number().int().min(0).max(5).optional(),
  verifyCommands: z.array(z.string().trim().min(1)).optional()
});
