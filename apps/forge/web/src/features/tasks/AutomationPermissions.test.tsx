import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { AutomationPermissions } from "./AutomationPermissions";

describe("AutomationPermissions", () => {
  it.each(["zh", "en"] as const)("offers two scopes with an advisory for workspace access in %s", locale => {
    const html = renderToStaticMarkup(
      <AutomationPermissions locale={locale} sandbox="workspace-write-network" onSandboxChange={vi.fn()} />
    );
    expect(html).toContain(locale === "zh" ? "Codex 执行权限" : "Codex execution permissions");
    expect(html).toContain(locale === "zh" ? "可联网和监听本地端口" : "Allows network access and local listeners");
    expect(html).toContain('value="danger-full-access"');
    expect(html).toContain('value="workspace-write-network"');
    expect(html).not.toContain('value="workspace-write"');
    expect(html).not.toContain("checkbox");
  });
});
