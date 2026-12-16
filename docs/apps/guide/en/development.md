# Local development

On macOS Apple Silicon, install a Developer Kit enabled Dory Desktop. Start the CLI and approve the project path. Check requests and effective permissions in the inspector. For browser-only work run `npm run preview`.

```bash
npm run doctor
npm run dev -- --desktop
```

Inspect requests, permissions and backend diagnostics. Reapprove changes to the manifest. If Desktop does not open, check `--channel beta` and run `npm run doctor`.

See also · [cli](cli.md) · [testing](testing.md)
