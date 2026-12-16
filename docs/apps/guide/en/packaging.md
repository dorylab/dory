# Packaging

Generate unsigned review artifacts in `dist`. Verify `.doryapp` size and SHA-256 against `catalog-entry.json`. Exclude user data and secrets. The development preview is independent of installation.

```bash
npm run package
ls dist
```

Connection apps can target Desktop and Web. Web paths include the app ID and version. Build native drivers on each supported OS and architecture. Preserve project-specific packaging scripts for native dependencies.

See also · [publishing](publishing.md) · [testing](testing.md)
