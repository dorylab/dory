# Signed desktop compatibility check

Run this check on Apple Silicon when changing Electron, the platform bundle, the native binding or the static export configuration. Use a disposable checkout of the external `lancedb-studio` probe revision `ce6639e` and follow its README to build the two pages and fixture A. The production Studio UI has a different message contract.

Build Dory with Node 24, the repository Yarn version and the same Developer ID identity used by the release team. Use a dedicated build directory and a short-lived local test profile. Keep the existing entitlements. Never run this harness against a user's installed app or their database.

```sh
yarn install --immutable
export DORY_RUNTIME=desktop NEXT_PUBLIC_DORY_RUNTIME=desktop DB_TYPE=pglite DORY_BUILD_ARCH=arm64
yarn electron:standalone
yarn electron:compile
SKIP_NOTARIZE=1 yarn workspace dory exec electron-builder --config electron-builder.mjs -c.forceCodeSigning=true --mac --arm64 --dir --publish never
node scripts/acceptance/app-native-smoke.mjs apps/electron/dist/mac-arm64/Dory.app "$STUDIO_PROBE"
```

The script verifies the Developer ID signature and hardened runtime, starts the packaged app, copies the independent fixture into its isolated profile and exercises a disposable utility process. It checks real data and versions, kills the child, reads again, navigates the static export in a sandboxed frame, reloads and repeats after a restart. The test runner drives Electron through Playwright. No test-only IPC is installed in the product.

This check covers native loading and static page compatibility. Release validation also needs the production installer, SDK, navigation and recovery tests. Notarization and publication are separate release jobs.
