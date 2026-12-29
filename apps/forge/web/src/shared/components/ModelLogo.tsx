import type { ReactNode } from "react";

const modelLogos = new Map([
  ["dsh", "deepseek"],
  ["pi", "pi"], ["trae", "trae"], ["copilot", "githubcopilot"],
  ["codex", "codex"], ["claude", "claude"], ["opencode", "opencode"],
  ["agy", "antigravity"], ["gemini", "gemini"], ["cursor", "cursor"],
  ["anthropic", "claude"], ["google", "gemini"], ["deepseek", "deepseek"],
  ["openai", "openai"], ["mistral", "mistral"], ["groq", "groq"],
  ["ollama", "ollama"], ["lmstudio", "lmstudio"], ["openrouter", "openrouter"]
]);

const monochromeModelLogos = new Set([
  "cursor",
  "githubcopilot",
  "groq",
  "lmstudio",
  "ollama",
  "openai",
  "opencode",
  "openrouter",
  "pi"
]);

export function getModelLogo(brand?: string | null) {
  const logo = modelLogos.get(brand ?? "");
  if (!logo) return null;
  const className = monochromeModelLogos.has(logo)
    ? "model-logo model-logo--monochrome"
    : "model-logo";
  return <img className={className} src={`/brand/models/${logo}.svg`} alt="" width={16} height={16} />;
}

export function ModelLogo({ brand, fallback = null }: {
  brand?: string | null;
  fallback?: ReactNode;
}) {
  return getModelLogo(brand) ?? fallback;
}
