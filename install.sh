#!/usr/bin/env sh
set -eu

FORGE_REPO="${FORGE_REPO:-jonaxliang/forge}"
FORGE_NPM_PACKAGE="${FORGE_NPM_PACKAGE:-@jonaxliang/forge}"
FORGE_VERSION="${FORGE_VERSION:-latest}"
FORGE_BRANCH="${FORGE_BRANCH:-master}"

fail() {
  printf "Error: %s\n" "$1" >&2
  exit 1
}

if ! command -v node >/dev/null 2>&1; then
  fail "Node.js 22+ is required. Install Node.js from https://nodejs.org/ and retry."
fi

if ! command -v npm >/dev/null 2>&1; then
  fail "npm is required alongside Node.js 22+."
fi

NODE_MAJOR=$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null || printf "0")
case "$NODE_MAJOR" in
  ''|*[!0-9]*)
    fail "Unable to detect Node.js version."
    ;;
esac

if [ "$NODE_MAJOR" -lt 22 ]; then
  fail "Forge requires Node.js 22 or newer (found $(node -v))."
fi

STRICT_ALLOW_SCRIPTS=$(npm config get strict-allow-scripts 2>/dev/null || printf "false")

npm_install_global() {
  TARGET="$1"
  set -- install -g "$TARGET"
  if [ -n "${FORGE_NPM_PREFIX:-}" ]; then
    set -- "$@" --prefix "$FORGE_NPM_PREFIX"
  fi
  if [ "$STRICT_ALLOW_SCRIPTS" = "true" ]; then
    set -- "$@" "--allow-scripts=better-sqlite3"
  fi
  npm "$@"
}

TMP_DIR=""
cleanup() {
  if [ -n "$TMP_DIR" ] && [ -d "$TMP_DIR" ]; then
    rm -rf "$TMP_DIR"
  fi
}
trap cleanup EXIT INT TERM

install_from_tarball_url() {
  URL="$1"
  if ! command -v curl >/dev/null 2>&1; then
    return 1
  fi
  if ! curl -fsSLI "$URL" >/dev/null 2>&1; then
    return 1
  fi
  TMP_DIR=$(mktemp -d "${TMPDIR:-/tmp}/forge-install.XXXXXX")
  ARCHIVE="$TMP_DIR/forge-npm.tgz"
  printf "Downloading prebuilt Forge package from %s ...\n" "$URL"
  curl -fsSL "$URL" -o "$ARCHIVE"
  npm_install_global "$ARCHIVE"
  return 0
}

install_from_source_archive() {
  if ! command -v curl >/dev/null 2>&1 || ! command -v tar >/dev/null 2>&1; then
    fail "curl and tar are required to build Forge from GitHub source."
  fi
  if [ "$FORGE_VERSION" = "latest" ]; then
    REF_PATH="heads/${FORGE_BRANCH}"
  else
    case "$FORGE_VERSION" in
      v*) REF_PATH="tags/${FORGE_VERSION}" ;;
      *) REF_PATH="tags/v${FORGE_VERSION}" ;;
    esac
  fi
  SRC_URL="https://github.com/${FORGE_REPO}/archive/refs/${REF_PATH}.tar.gz"
  TMP_DIR=$(mktemp -d "${TMPDIR:-/tmp}/forge-src.XXXXXX")
  printf "Building Forge from GitHub (%s) ...\n" "$SRC_URL"
  curl -fsSL "$SRC_URL" -o "$TMP_DIR/source.tar.gz"
  mkdir -p "$TMP_DIR/src"
  tar -xzf "$TMP_DIR/source.tar.gz" -C "$TMP_DIR/src" --strip-components=1

  if command -v pnpm >/dev/null 2>&1; then
    (
      cd "$TMP_DIR/src"
      pnpm install --frozen-lockfile
      node scripts/pack-npm.mjs --stable-copy
    )
  else
    (
      cd "$TMP_DIR/src"
      npx --yes pnpm@9.15.4 install --frozen-lockfile
      npx --yes pnpm@9.15.4 run pack:npm -- --stable-copy
    )
  fi
  npm_install_global "$TMP_DIR/src/release/forge-npm.tgz"
}

if [ -n "${FORGE_TARBALL_URL:-}" ]; then
  install_from_tarball_url "$FORGE_TARBALL_URL" || fail "Failed to download $FORGE_TARBALL_URL"
else
  PKG_SPEC="${FORGE_NPM_PACKAGE}@${FORGE_VERSION}"
  if npm view "$PKG_SPEC" version >/dev/null 2>&1; then
    printf "Installing %s from npm ...\n" "$PKG_SPEC"
    npm_install_global "$PKG_SPEC"
  else
    if [ "$FORGE_VERSION" = "latest" ]; then
      RELEASE_URL="https://github.com/${FORGE_REPO}/releases/latest/download/forge-npm.tgz"
    else
      case "$FORGE_VERSION" in
        v*) RELEASE_TAG="$FORGE_VERSION" ;;
        *) RELEASE_TAG="v${FORGE_VERSION}" ;;
      esac
      RELEASE_URL="https://github.com/${FORGE_REPO}/releases/download/${RELEASE_TAG}/forge-npm.tgz"
    fi

    if ! install_from_tarball_url "$RELEASE_URL"; then
      install_from_source_archive
    fi
  fi
fi

printf "\nForge is installed! Quick commands:\n"
printf "  forge            # start Web console & API on http://127.0.0.1:8666\n"
printf "  forge --daemon   # start in background\n"
printf "  forge status     # inspect health and PID\n"
printf "  forge doctor     # verify environment and local Agent CLIs\n"
