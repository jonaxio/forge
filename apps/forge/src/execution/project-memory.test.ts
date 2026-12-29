import { expect, it } from "vitest";
import { projectContext } from "./project-memory.js";

it("prefers matching notes, skips disabled notes and never splits an entry", () => {
  const note = { text: "Always", keywords: "", enabled: true };
  expect(projectContext(undefined, "test")).toBe("");
  const context = projectContext([note, note, { ...note, enabled: false, text: "Hidden" },
    { ...note, keywords: "UI，页面", text: "Browser" },
    { ...note, keywords: "database", text: "SQL" },
    ...["a", "b", "c"].map(char => ({ ...note, text: char.repeat(1000) }))
  ], "ui fix");
  expect(context).toContain('["Browser","Always","aaa');
  expect(context).not.toMatch(/SQL|Hidden|ccc/);
});
