#!/bin/sh
set -eu

fail() {
  printf 'install.sh: %s\n' "$1" >&2
  exit 1
}

os=$(uname -s)
machine=$(uname -m)

if [ "$os" != Linux ]; then
  fail "ravu runs on Linux only, not on $os"
fi

case "$machine" in
  x86_64) arch=x64 ;;
  aarch64) arch=arm64 ;;
  *) fail "ravu runs on x64 and arm64 only, not on $machine" ;;
esac

if command -v curl >/dev/null 2>&1; then
  download() { curl -fsSL -o "$2" "$1"; }
elif command -v wget >/dev/null 2>&1; then
  download() { wget -q -O "$2" "$1"; }
else
  fail 'neither curl nor wget is installed, install one of them and run this again'
fi

if command -v sha256sum >/dev/null 2>&1; then
  digest() { sha256sum "$1" | cut -d' ' -f1; }
elif command -v shasum >/dev/null 2>&1; then
  digest() { shasum -a 256 "$1" | cut -d' ' -f1; }
else
  fail 'neither sha256sum nor shasum is installed, so the download cannot be checked'
fi

release=${RAVU_RELEASE_URL:-https://github.com/moeru-ai/ravu/releases}
if [ -n "${RAVU_VERSION:-}" ]; then
  release="$release/download/v${RAVU_VERSION#v}"
else
  release="$release/latest/download"
fi

asset="ravu-linux-$arch.tar.gz"
install_dir=${RAVU_INSTALL_DIR:-$HOME/.local/bin}
target="$install_dir/ravu"

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

download "$release/$asset" "$work/$asset" || fail "cannot download $release/$asset"
download "$release/SHA256SUMS" "$work/SHA256SUMS" || fail "cannot download $release/SHA256SUMS"

expected=$(awk -v name="$asset" '$2 == name { print $1 }' "$work/SHA256SUMS")
[ -n "$expected" ] || fail "SHA256SUMS has no line for $asset"

actual=$(digest "$work/$asset")
if [ "$actual" != "$expected" ]; then
  fail "checksum mismatch for $asset: expected $expected but the download is $actual, nothing was installed"
fi

tar -xzf "$work/$asset" -C "$work" ravu

mkdir -p "$install_dir"
staged=$(mktemp "$install_dir/.ravu.XXXXXX")
cp "$work/ravu" "$staged"
chmod 755 "$staged"
mv -f "$staged" "$target"

on_path=0
case ":$PATH:" in
  *":$install_dir:"*) on_path=1 ;;
  *)
    printf 'add this line to your shell profile to run ravu by name:\n'
    printf '  export PATH="%s:$PATH"\n' "$install_dir"
    ;;
esac

printf 'installed %s to %s\n' "$("$target" --version)" "$target"

if [ -n "${RAVU_HOME:-}" ]; then
  config_file="$RAVU_HOME/config.toml"
else
  config_file="${XDG_CONFIG_HOME:-$HOME/.config}/ravu/config.toml"
fi

if [ -z "${RAVU_NO_SETUP:-}" ] && [ ! -f "$config_file" ] && [ -t 1 ] && (: </dev/tty) 2>/dev/null; then
  export PATH="$install_dir:$PATH"
  exec "$target" setup </dev/tty
fi

if [ ! -f "$config_file" ]; then
  if [ "$on_path" -eq 1 ]; then
    printf 'next: ravu setup\n'
  else
    printf 'next: export PATH="%s:$PATH" && ravu setup\n' "$install_dir"
  fi
fi
