import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { AutomationPermissions } from "./AutomationPermissions";

describe("AutomationPermissions", () => {
  it.each(["zh", "en"] as const)("lists missing capabilities next to the sandbox selector in %s", locale => {
    const html = renderToStaticMarkup(
      <AutomationPermissions locale={locale} sandbox="workspace-write-network" required={["network", "git-write"]}
        missing={["git-write"]} onRequiredChange={vi.fn()} onSandboxChange={vi.fn()} />
    );
    expect(html).toContain(locale === "zh" ? "Codex 执行权限" : "Codex execution permissions");
    expect(html).toContain(locale === "zh" ? "当前权限无法满足以下需求：写入 .git" : "requirements: Write .git");
    expect(html).toContain('role="alert"');
    expect(html).toContain('value="danger-full-access"');
  });
});
