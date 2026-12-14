#!/usr/bin/env bash
# Build the Electron copy of libduckdb with Excel linked in, so codesign can
# sign one ordinary dylib without invalidating a DuckDB extension footer.
set -euo pipefail
cd "$(dirname "$0")/.."
output="${1:?expected output dylib path}"
version_info=$(node --input-type=module -e "
  import { DuckDBInstance } from '@duckdb/node-api';
  const db = await DuckDBInstance.create(':memory:');
  const connection = await db.connect();
  const [v] = (await connection.runAndReadAll('PRAGMA version')).getRowObjectsJson();
  console.log(v.library_version, v.source_id);
  connection.closeSync();
  db.closeSync();
")
read -r version revision <<< "$version_info"
arch=$(uname -m)
recipe=$(shasum -a 256 scripts/build-macos-duckdb.sh | cut -d ' ' -f 1)
cache="${XDG_CACHE_HOME:-$HOME/.cache}/dory/macos-duckdb/$arch-$revision-$recipe"
mkdir -p "$cache" "$(dirname "$output")"

if [[ ! -f "$cache/libduckdb.dylib" ]]; then
    work=$(mktemp -d "${TMPDIR:-/tmp}/dory-duckdb.XXXXXXXX")
    trap 'rm -rf "$work"' EXIT
    git clone --quiet --depth 1 --branch "$version" https://github.com/duckdb/duckdb.git "$work/duckdb"
    [[ "$(git -C "$work/duckdb" rev-parse --short=10 HEAD)" == "$revision" ]] || { echo "DuckDB source does not match the Node binding" >&2; exit 1; }

    # Use the minizip-ng release pinned by duckdb-excel with macOS system zlib/expat.
    curl --fail --silent --show-error --location --retry 3 https://codeload.github.com/zlib-ng/minizip-ng/tar.gz/refs/tags/4.0.7 -o "$work/minizip.tar.gz"
    echo "af9c8743d34bbc8f371a018debfab5f857aadb9a1129b048dbce9085122bef209ade34837784f91424c9eba92406d2e222476d9f8038839908679f7b7dc9e3eb  $work/minizip.tar.gz" | shasum -a 512 -c -
    tar -xzf "$work/minizip.tar.gz" -C "$work"
    sdk=$(xcrun --sdk macosx --show-sdk-path)
    common=(-G Ninja -DCMAKE_BUILD_TYPE=Release "-DCMAKE_OSX_SYSROOT=$sdk" "-DCMAKE_OSX_ARCHITECTURES=$arch" -DCMAKE_OSX_DEPLOYMENT_TARGET=11.0 -DCMAKE_POLICY_VERSION_MINIMUM=3.5 "-DZLIB_LIBRARY=$sdk/usr/lib/libz.tbd" "-DZLIB_INCLUDE_DIR=$sdk/usr/include")
    cmake -S "$work/minizip-ng-4.0.7" -B "$work/minizip-build" "${common[@]}" \
        -DCMAKE_INSTALL_PREFIX="$work/prefix" -DBUILD_SHARED_LIBS=OFF -DMZ_LIB_SUFFIX=-ng \
        -DMZ_FETCH_LIBS=OFF -DMZ_BZIP2=OFF -DMZ_LZMA=OFF -DMZ_ZSTD=OFF -DMZ_LIBCOMP=OFF \
        -DMZ_OPENSSL=OFF -DMZ_PKCRYPT=OFF -DMZ_WZAES=OFF -DMZ_ICONV=OFF
    cmake --build "$work/minizip-build" --target install

    # The release config supplies the Excel commit and DuckDB compatibility patches.
    cmake -S "$work/duckdb" -B "$work/build" "${common[@]}" -DBUILD_UNITTESTS=OFF -DBUILD_SHELL=OFF \
        "-DOVERRIDE_GIT_DESCRIBE=$version-0-g$revision" "-DCMAKE_PREFIX_PATH=$work/prefix" "-DEXPAT_LIBRARY=$sdk/usr/lib/libexpat.tbd" "-DEXPAT_INCLUDE_DIR=$sdk/usr/include" \
        "-DDUCKDB_EXTENSION_CONFIGS=$work/duckdb/.github/config/bundled_extensions.cmake;$work/duckdb/.github/config/extensions/excel.cmake"
    # Excel includes <minizip-ng/mz.h>; upstream's target exports include/minizip-ng.
    CPLUS_INCLUDE_PATH="$work/prefix/include${CPLUS_INCLUDE_PATH:+:$CPLUS_INCLUDE_PATH}" \
        cmake --build "$work/build" --target duckdb --parallel "${CMAKE_BUILD_PARALLEL_LEVEL:-2}"
    excel_source="$work/build/_deps/excel_extension_fc-src"
    cat "$excel_source/LICENSE" "$excel_source/src/excel/numformat/LICENSE" "$work/minizip-ng-4.0.7/LICENSE" > "$cache/Excel-NOTICES.txt"
    mv "$work/build/src/libduckdb.dylib" "$cache/libduckdb.dylib"
fi
cp "$cache/libduckdb.dylib" "$output"
cp "$cache/Excel-NOTICES.txt" "$(dirname "$output")/"
