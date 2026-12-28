# Publishing

For a data source, choose a stable ID outside `local.*`, set the publisher and fill in `description` in `package.json`. Commit both lockfiles and the version bump to the default branch `main`. Run the release workflow only when authorized.

```bash
gh workflow run ci.yml --ref main -f publish=true
```

The workflow tests and packages macOS arm64, Linux x64 and Linux arm64, then publishes a GitHub release with checksums and provenance. For first review, submit the generated `<id>.registration.json` and `<id>.manifest.json` to `catalog/requests/` in [dorylab/dory-apps](https://github.com/dorylab/dory-apps). A maintainer reviews the repository, workflow, manifest and permissions.

App Center signs the catalog centrally after review. Routine releases sync automatically after verification. Resubmit changes to permissions, sources, workflow or other reviewed metadata. A failed check leaves the previous catalog intact. Keep legacy channels and signing keys separate.

See also · [packaging](packaging.md) · [permissions](permissions.md)
