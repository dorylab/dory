# Your Dory app

Use Node.js 24 or newer. Run `npm install` once if you skipped dependency installation.

1. Start `npm run dev` and open the development session in Dory Desktop on Apple Silicon. Use `npm run preview` for a browser with sample data only. Keep the terminal running and stop it with Ctrl+C.
2. Change the heading in `src/App.tsx` and save. React refreshes the component while preserving compatible state. CSS refreshes in place. Changing the root, the driver or the manifest may require a reload or a new grant.
3. Inspect calls, errors and permissions in the development toolbar. If Dory does not open, run `npm run doctor`. Use `npm run dev -- --desktop` to require Desktop, or `npm run dev -- --browser` for the browser.
4. Edit `dory.manifest.json` to name your app and declare its views and minimum permissions. Change the local publisher and ID before submitting for review.

## Where the data comes from

Check `type` in the manifest.

- **Connection** apps use the selected Dory connection. Event Explorer starts with a sample events view. Try searching for `timeout`. The browser uses fixtures only. To try real data, use Desktop's authorization flow to select one connection, table and field mapping. The temporary view is read-only. Call `useViewQuery()` or the structured query APIs on `useDory()`.
- **Data source** apps use the Node driver in `driver/index.ts`. The CLI runs it locally with your OS privileges. The starter reads `fixtures/notes.json`. Use `npm run dev -- --desktop --directory /absolute/path` for a different directory containing notes.json. Keep native dependencies inside `driver` and commit its lockfile, for example after `npm --prefix driver install <package>`. Your UI receives records via the SDK and never needs a filesystem path.

## Test and share

Run `npm test`, `npm run check`, then `npm run build`. Use `npm run package` to build unsigned review archives in `dist/` together with SHA-256 checksums and a catalog draft with placeholder URLs. Connection apps package Desktop and both Linux targets in one run. Data sources use the current target, with a generated GitHub Actions matrix to build macOS arm64 and Linux x64/arm64 separately. The packager uses the driver lockfile and disables dependency install scripts.

These files are for local verification and review. App Center requires official signing and approval. Keep keys, test data and your source tree out of the archives.
