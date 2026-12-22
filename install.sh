#!/bin/sh
# Forge installer for Linux, macOS and WSL (D193). Downloads the latest release (or FORGE_VERSION) of this
# platform's binary, checks it against SHA256SUMS and installs it as ~/.local/bin/forge.
#
#   curl -fsSL https://raw.githubusercontent.com/lucasbatiiista/forge/main/install.sh | sh
#
# FORGE_VERSION=0.1.0     a given release instead of the latest
# FORGE_INSTALL_DIR=dir   where to install (default ~/.local/bin)
# FORGE_NO_MCP=1          do not register the forge MCP server with the agents found (D194)
# A private repository is reached through the GitHub CLI sign-in (`gh auth login`).
set -eu

REPO="${FORGE_REPO:-lucasbatiiista/forge}"
DIR="${FORGE_INSTALL_DIR:-$HOME/.local/bin}"
VERSION="${FORGE_VERSION:-}"

say() { printf '%s\n' "$*"; }
die() { printf 'forge install: %s\n' "$*" >&2; exit 1; }

case "$(uname -s)" in
  Linux) os=linux ;;
  Darwin) os=darwin ;;
  MINGW* | MSYS* | CYGWIN*) die "on Windows use install.ps1 (PowerShell), or run this inside WSL" ;;
  *) die "unsupported system: $(uname -s)" ;;
esac
case "$(uname -m)" in
  x86_64 | amd64) arch=x64 ;;
  aarch64 | arm64) arch=arm64 ;;
  *) die "unsupported processor: $(uname -m)" ;;
esac
asset="forge-$os-$arch"

if [ -n "$VERSION" ]; then
  tag="core-v$VERSION"
  base="https://github.com/$REPO/releases/download/$tag"
else
  tag=""
  base="https://github.com/$REPO/releases/latest/download"
fi
base="${FORGE_DOWNLOAD_BASE:-$base}"

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT INT TERM

fetch() { # url file
  if command -v curl >/dev/null 2>&1; then curl -fsSL --retry 2 -o "$2" "$1"
  elif command -v wget >/dev/null 2>&1; then wget -q -O "$2" "$1"
  else die "needs curl or wget"; fi
}

say "Downloading $asset${VERSION:+ $VERSION}…"
if ! { fetch "$base/$asset" "$tmp/$asset" && fetch "$base/SHA256SUMS" "$tmp/SHA256SUMS"; } 2>/dev/null; then
  # a private repository: the GitHub CLI downloads with the user's own sign-in
  if command -v gh >/dev/null 2>&1 && gh auth status >/dev/null 2>&1; then
    rm -f "$tmp/$asset" "$tmp/SHA256SUMS"
    gh release download $tag --repo "$REPO" --pattern "$asset" --pattern SHA256SUMS --dir "$tmp" ||
      die "could not download the release from $REPO"
  else
    die "could not download $asset from $REPO (if the repository is private, sign in with \`gh auth login\` first)"
  fi
fi

want="$(awk -v n="$asset" '$2 == n || $2 == "*" n { print $1 }' "$tmp/SHA256SUMS")"
if command -v sha256sum >/dev/null 2>&1; then got="$(sha256sum "$tmp/$asset" | awk '{ print $1 }')"
else got="$(shasum -a 256 "$tmp/$asset" | awk '{ print $1 }')"; fi
[ -n "$want" ] && [ "$want" = "$got" ] || die "$asset does not match SHA256SUMS; nothing was installed"

mkdir -p "$DIR"
cp "$tmp/$asset" "$DIR/.forge-install.tmp"
chmod 755 "$DIR/.forge-install.tmp"
mv -f "$DIR/.forge-install.tmp" "$DIR/forge" # a rename replaces even a running forge ui safely

say "Installed forge $("$DIR/forge" --version) in $DIR/forge"
case ":$PATH:" in
  *":$DIR:"*) ;;
  *) say "Add $DIR to your PATH, e.g. in ~/.bashrc or ~/.zshrc:  export PATH=\"$DIR:\$PATH\"" ;;
esac
# register the forge MCP server with the agents found here (Claude Code, Codex, OpenCode…); FORGE_NO_MCP=1 skips it
if [ "${FORGE_NO_MCP:-}" != "1" ]; then
  say "Registering the forge MCP server with your agents…"
  "$DIR/forge" mcp install || say "Could not register the MCP server; run \`forge mcp install\` later."
fi
say "Start it with:  forge ui     ·  update later with:  forge update"
