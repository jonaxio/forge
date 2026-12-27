import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { isInstalledInNodeModules } from "../config/sqlite-path.js";

type ResolveReleaseAssetsRootOptions = {
  configuredRoot?: string;
  currentDirectory: string;
  home?: string;
};

export function resolveReleaseAssetsRoot({
  configuredRoot,
  currentDirectory,
  home = homedir()
}: ResolveReleaseAssetsRootOptions) {
  const releaseRoot =
    configuredRoot ??
    (isInstalledInNodeModules(currentDirectory)
      ? join(home, ".forge", "releases")
      : join(currentDirectory, "../../..", "release"));

  mkdirSync(releaseRoot, { recursive: true });

  return releaseRoot;
}
