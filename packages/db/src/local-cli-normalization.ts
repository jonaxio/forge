import type { ModelConfig } from "./contracts.js";
import {
  reasoningEfforts,
  type ExecutorType,
  type ReasoningEffort
} from "./domain.js";

export const localCliPresetNames: Record<string, string> = {
  claude: "Claude Code",
  codex: "Codex CLI",
  opencode: "OpenCode",
  agy: "Antigravity CLI",
  gemini: "Gemini CLI",
  cursor: "Cursor Agent",
  dsh: "DeepSeek Harness (dsh)",
  pi: "Pi Coding Agent",
  trae: "TRAE CLI",
  copilot: "GitHub Copilot CLI",
  custom: "Custom Local CLI"
};

const effortCapableCliPresets = new Set(["claude", "codex", "agy", "trae"]);

export function isReasoningEffortValue(value: unknown): value is ReasoningEffort {
  return typeof value === "string" && (reasoningEfforts as readonly string[]).includes(value);
}

export function supportsModelConfigEffort(input: {
  kind: ExecutorType;
  localCliPreset?: string | null;
  modelProvider?: string | null;
}): boolean {
  if (input.kind === "local-cli") {
    return effortCapableCliPresets.has((input.localCliPreset ?? "").trim().toLowerCase());
  }
  return input.modelProvider === "openai";
}

function splitArgs(input: string): string[] | null {
  const parts: string[] = [];
  let current = "";
  let quote: "'" | '"' | null = null;
  let escaping = false;

  for (const char of input.trim()) {
    if (escaping) {
      current += char;
      escaping = false;
      continue;
    }
    if (char === "\\") {
      escaping = true;
      continue;
    }
    if (quote) {
      if (char === quote) quote = null;
      else current += char;
      continue;
    }
    if (char === "'" || char === '"') {
      quote = char;
      continue;
    }
    if (/\s/.test(char)) {
      if (current) {
        parts.push(current);
        current = "";
      }
      continue;
    }
    current += char;
  }

  if (quote) return null;
  if (escaping) current += "\\";
  if (current) parts.push(current);
  return parts;
}

function formatArg(token: string): string {
  if (!token) return '""';
  if (!/[\s"'\\]/.test(token)) return token;
  return `"${token.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

function matchEffortConfigPair(pair: string): string | null {
  const match = /^model_reasoning_effort=["']?([a-z]+)["']?$/i.exec(pair.trim());
  return match?.[1]?.toLowerCase() ?? null;
}

export function extractEffortFromExtraArgs(
  rawExtraArgs?: string | null
): { effort?: ReasoningEffort; extraArgs: string; removed: boolean } {
  const trimmed = rawExtraArgs?.trim() ?? "";
  if (!trimmed) {
    return { extraArgs: "", removed: false };
  }
  const tokens = splitArgs(trimmed);
  if (!tokens) {
    return { extraArgs: trimmed, removed: false };
  }

  let extracted: ReasoningEffort | undefined;
  let removed = false;
  const kept: string[] = [];

  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i]!;
    if (token === "--effort" && tokens[i + 1]) {
      const candidate = tokens[i + 1]!.trim().toLowerCase();
      if (isReasoningEffortValue(candidate)) {
        extracted = candidate;
        removed = true;
        i += 1;
        continue;
      }
    }
    if (token.startsWith("--effort=")) {
      const candidate = token
        .slice("--effort=".length)
        .trim()
        .replace(/^["']|["']$/g, "")
        .toLowerCase();
      if (isReasoningEffortValue(candidate)) {
        extracted = candidate;
        removed = true;
        continue;
      }
    }
    if ((token === "-c" || token === "--config") && tokens[i + 1]) {
      const candidate = matchEffortConfigPair(tokens[i + 1]!);
      if (candidate && isReasoningEffortValue(candidate)) {
        extracted = candidate;
        removed = true;
        i += 1;
        continue;
      }
    }
    if (token.startsWith("-c=") || token.startsWith("--config=")) {
      const candidate = matchEffortConfigPair(token.slice(token.indexOf("=") + 1));
      if (candidate && isReasoningEffortValue(candidate)) {
        extracted = candidate;
        removed = true;
        continue;
      }
    }
    kept.push(token);
  }

  return {
    ...(extracted ? { effort: extracted } : {}),
    extraArgs: removed ? kept.map(formatArg).join(" ") : trimmed,
    removed
  };
}

export function extractEffortSuffixFromName(
  name: string
): { baseName: string; effort?: ReasoningEffort } {
  const trimmed = name.trim();
  const match = /^(.*?)\s*[·•-]\s*(low|medium|high|低|中|高)$/i.exec(trimmed);
  if (!match) {
    return { baseName: trimmed };
  }
  const baseName = match[1]!.trim();
  if (!baseName) {
    return { baseName: trimmed };
  }
  const rawEffort = match[2]!.toLowerCase();
  const mapped: ReasoningEffort =
    rawEffort === "低"
      ? "low"
      : rawEffort === "中"
        ? "medium"
        : rawEffort === "高"
          ? "high"
          : (rawEffort as ReasoningEffort);
  return { baseName, effort: mapped };
}

export type MergedModelConfigRef = {
  targetId: string;
  label: string;
  effort?: ReasoningEffort;
  model?: string;
};

export function normalizeModelConfigs(
  rawConfigs: ModelConfig[],
  storedDefaultId: string
): {
  modelConfigs: ModelConfig[];
  defaultModelConfigId: string;
  mergedByOldId: Map<string, MergedModelConfigRef>;
  changed: boolean;
} {
  let changed = false;
  const mergedByOldId = new Map<string, MergedModelConfigRef>();

  const cleaned = rawConfigs.map((item): ModelConfig => {
    if (item.kind === "local-cli") {
      const preset = item.localCliPreset?.trim() || "custom";
      const canonicalName = preset !== "custom" ? localCliPresetNames[preset.toLowerCase()] : undefined;
      const fromArgs = extractEffortFromExtraArgs(item.localCliExtraArgs);
      const fromName = extractEffortSuffixFromName(item.name);
      const canEffort = supportsModelConfigEffort({ kind: "local-cli", localCliPreset: preset });
      const explicitEffort = isReasoningEffortValue(item.effort) ? item.effort : undefined;
      const resolvedEffort = canEffort
        ? explicitEffort ?? fromArgs.effort ?? (canonicalName && fromName.baseName.toLowerCase() === canonicalName.toLowerCase() ? fromName.effort : undefined)
        : undefined;
      const nextName =
        canonicalName && fromName.effort && fromName.baseName.toLowerCase() === canonicalName.toLowerCase()
          ? canonicalName
          : item.name;
      const nextExtraArgs = fromArgs.extraArgs;

      if (
        nextName !== item.name ||
        nextExtraArgs !== (item.localCliExtraArgs ?? "") ||
        resolvedEffort !== item.effort ||
        preset !== item.localCliPreset
      ) {
        changed = true;
      }

      const next: ModelConfig = {
        ...item,
        localCliExtraArgs: nextExtraArgs,
        localCliPreset: preset,
        name: nextName
      };
      if (resolvedEffort) {
        next.effort = resolvedEffort;
      } else {
        delete next.effort;
      }
      return next;
    }

    const canEffort = supportsModelConfigEffort({
      kind: "model-api",
      modelProvider: item.modelProvider
    });
    const resolvedEffort = canEffort && isReasoningEffortValue(item.effort) ? item.effort : undefined;
    if (resolvedEffort !== item.effort) {
      changed = true;
    }
    const next: ModelConfig = { ...item };
    if (resolvedEffort) {
      next.effort = resolvedEffort;
    } else {
      delete next.effort;
    }
    return next;
  });

  // Group built-in local-cli configs by preset to enforce 1 record per built-in CLI tool
  const presetIndices = new Map<string, number[]>();
  cleaned.forEach((item, index) => {
    if (item.kind !== "local-cli") return;
    const preset = (item.localCliPreset ?? "custom").trim().toLowerCase();
    if (!preset || preset === "custom") return;
    const list = presetIndices.get(preset);
    if (list) list.push(index);
    else presetIndices.set(preset, [index]);
  });

  const droppedIndices = new Set<number>();
  const result = [...cleaned];

  for (const [preset, indices] of presetIndices.entries()) {
    if (indices.length <= 1) continue;
    changed = true;
    const group = indices.map((idx) => cleaned[idx]!);
    const canonicalName = localCliPresetNames[preset] ?? group[0]!.name;
    const defaultMatch = group.find((cfg) => cfg.id === storedDefaultId);
    const baseMatch = group.find(
      (cfg) => cfg.name.trim().toLowerCase() === canonicalName.toLowerCase() && !cfg.effort
    ) ?? group.find(
      (cfg) => cfg.name.trim().toLowerCase() === canonicalName.toLowerCase()
    );
    const primary = defaultMatch ?? baseMatch ?? group[0]!;
    const anchorIndex = indices[0]!;

    const mergedConfig: ModelConfig = {
      ...primary,
      localCliCommandOverride:
        primary.localCliCommandOverride?.trim() ||
        group.find((cfg) => cfg.localCliCommandOverride?.trim())?.localCliCommandOverride?.trim() ||
        "",
      localCliExtraArgs:
        primary.localCliExtraArgs?.trim() ||
        group.find((cfg) => cfg.localCliExtraArgs?.trim())?.localCliExtraArgs?.trim() ||
        "",
      localCliModel:
        primary.localCliModel?.trim() ||
        group.find((cfg) => cfg.localCliModel?.trim())?.localCliModel?.trim() ||
        "",
      localCliPermissionMode:
        primary.localCliPermissionMode ??
        group.find((cfg) => cfg.localCliPermissionMode)?.localCliPermissionMode ??
        "auto-approve",
      localCliPreset: preset,
      name: canonicalName
    };
    if (defaultMatch?.effort) {
      mergedConfig.effort = defaultMatch.effort;
    } else if (!defaultMatch && baseMatch && !baseMatch.effort) {
      delete mergedConfig.effort;
    }

    result[anchorIndex] = mergedConfig;

    for (let i = 0; i < indices.length; i += 1) {
      const idx = indices[i]!;
      const original = rawConfigs[idx]!;
      const normalizedItem = cleaned[idx]!;
      if (idx !== anchorIndex) {
        droppedIndices.add(idx);
      }
      if (original.id !== mergedConfig.id) {
        mergedByOldId.set(original.id, {
          targetId: mergedConfig.id,
          label: mergedConfig.name,
          ...(normalizedItem.effort ? { effort: normalizedItem.effort } : {}),
          ...(normalizedItem.localCliModel?.trim() ? { model: normalizedItem.localCliModel.trim() } : {})
        });
      }
    }
  }

  const finalConfigs = result.filter((_, idx) => !droppedIndices.has(idx));
  const remappedDefault =
    mergedByOldId.get(storedDefaultId)?.targetId ?? storedDefaultId;
  const resolvedDefaultId = finalConfigs.some((item) => item.id === remappedDefault)
    ? remappedDefault
    : finalConfigs[0]?.id ?? "";

  if (resolvedDefaultId !== storedDefaultId) {
    changed = true;
  }

  return {
    modelConfigs: finalConfigs,
    defaultModelConfigId: resolvedDefaultId,
    mergedByOldId,
    changed
  };
}
