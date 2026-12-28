import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { AutomationPermissions, SavedAutomationPermissions } from "./AutomationPermissions";

describe("AutomationPermissions", () => {
  it.each(["zh", "en"] as const)("distinguishes saved offline access from the full access draft in %s", locale => {
    const saved = (sandbox?: "workspace-write" | "danger-full-access") => renderToStaticMarkup(
      <SavedAutomationPermissions locale={locale} sandbox={sandbox} />
    );
    expect(saved()).toBe("");
    expect(saved("workspace-write")).toContain(locale === "zh" ? "请编辑并保存" : "Edit and save");
    expect(saved("danger-full-access")).toContain(locale === "zh" ? "完全访问" : "Full access");
    const draft = renderToStaticMarkup(
      <AutomationPermissions locale={locale} sandbox="danger-full-access" onSandboxChange={vi.fn()} />
    );
    expect(draft).toContain(locale === "zh" ? "工作区外" : "outside the workspace");
    expect(draft).not.toContain("checkbox");
  });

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
