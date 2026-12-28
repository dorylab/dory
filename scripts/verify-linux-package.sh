#!/usr/bin/env bash
set -euo pipefail

cd apps/electron/dist
version=$(node -p "require('../package.json').version")
base="Dory-$version-linux-$DORY_BUILD_ARCH"
manifest="$DORY_UPDATE_CHANNEL-linux"
binary=dory
if [[ "$DORY_DISTRIBUTION" == beta ]]; then binary=dory-beta; fi
if [[ "$DORY_BUILD_ARCH" != x64 ]]; then manifest+="-$DORY_BUILD_ARCH"; fi

test "$(dpkg-deb -f "$base.deb" Architecture)" = "$(dpkg --print-architecture)"
test "$(dpkg-deb -f "$base.deb" Package)" = "$binary"
/usr/bin/python3 - "$manifest.yml" "$base" "$version" <<'PY'
import base64
import hashlib
import sys
import yaml

manifest, base, version = sys.argv[1:]
with open(manifest) as stream:
    info = yaml.safe_load(stream)
files = {entry['url']: entry['sha512'] for entry in info['files']}
if info['version'] != version or set(files) != {base + '.AppImage', base + '.deb'}:
    sys.exit(f'Unexpected release metadata in {manifest}: {list(files)}')
for name, checksum in files.items():
    with open(name, 'rb') as stream:
        digest = hashlib.file_digest(stream, 'sha512').digest()
    if base64.b64encode(digest).decode() != checksum:
        sys.exit(f'Incorrect digest for {name}')
PY

# Use the packaged Electron ABI and resolve dependencies from the shipped standalone tree.
verify_runtime() (
    cd "$1"
    test -s resources/app-update.yml
    ELECTRON_RUN_AS_NODE=1 "./$binary" - <<'NODE'
const { createRequire } = require('node:module');
const load = createRequire(process.cwd() + '/resources/standalone/apps/web/server.js');
const db = new (load('better-sqlite3'))(':memory:');
db.prepare('SELECT 1').get();
db.close();
load('nodejs-polars').DataFrame({ value: [1] });
load('@duckdb/node-api').DuckDBInstance.create(':memory:').then(instance => instance.closeSync());
NODE
)

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
image="$PWD/$base.AppImage"
(
    cd "$tmp"
    "$image" --appimage-extract >/dev/null
    test ! -e squashfs-root/resources/package-type
    verify_runtime squashfs-root
)
dpkg-deb -x "$base.deb" "$tmp/deb"
test "$(cat "$tmp"/deb/opt/*/resources/package-type)" = deb
verify_runtime "$tmp"/deb/opt/*
