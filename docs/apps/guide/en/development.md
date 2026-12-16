# Local development

On macOS Apple Silicon, install a Developer Kit enabled Dory Desktop. Start the CLI and approve the project path. Check requests and effective permissions in the inspector. For browser-only work run `npm run preview`.

```bash
npm run doctor
npm run dev -- --desktop
```

Vite refreshes components. Static Next.js exports reload the page after a successful build. If the host does not open, check the channel (`--channel beta`) and run `doctor` again. Manifest changes need a new approval.

See also · [cli](cli.md) · [testing](testing.md)
