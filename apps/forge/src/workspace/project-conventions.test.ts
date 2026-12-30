import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { detectProjectConventions } from "./project-conventions.js";

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length) {
    await rm(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("detectProjectConventions", () => {
  it("detects verify commands and operational memories for Go + Node + AGENTS.md repos", async () => {
    const dir = await mkdtemp(join(tmpdir(), "forge-conv-"));
    tempDirs.push(dir);
    await writeFile(join(dir, "go.mod"), "module example.com/demo\n");
    await writeFile(join(dir, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n");
    await writeFile(
      join(dir, "package.json"),
      JSON.stringify({ scripts: { typecheck: "tsc --noEmit", lint: "eslint .", test: "vitest run" } })
    );
    await writeFile(join(dir, "AGENTS.md"), "# Guide\nOnly deploy from main branch.\n");
    await mkdir(join(dir, "docs/skill"), { recursive: true });
    await writeFile(join(dir, "docs/changelog.txt"), "2026-12-30 init\n");
    await mkdir(join(dir, "scripts"), { recursive: true });
    await writeFile(join(dir, "scripts/dev.py"), "#!/usr/bin/env python3\n");

    const detected = await detectProjectConventions(dir);
    expect(detected.detectedStack).toEqual(expect.arrayContaining(["node", "go", "dev-script"]));
    expect(detected.verifyCommands).toEqual(
      expect.arrayContaining(["pnpm typecheck", "pnpm lint", "pnpm test", "go test ./..."])
    );
    expect(detected.memories.some(m => m.text.includes("AGENTS.md"))).toBe(true);
    expect(detected.memories.some(m => m.text.includes("docs/changelog.txt"))).toBe(true);
    expect(detected.memories.some(m => m.text.includes("docs/skill/"))).toBe(true);
    expect(detected.memories.some(m => m.text.includes("scripts/dev.py"))).toBe(true);
  });
});
