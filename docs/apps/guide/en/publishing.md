# Publishing

Submit the package, publisher identity, requested access, release notes and test evidence for review. Keep production signing keys outside the app, build logs and prompts.

After approval the publisher replaces placeholder URLs and signs the catalog. Test install, upgrade, disable and reinstall in App Center on each supported target. Enable App Center on Web/Docker. Headless stays disabled.

The public App Center release has two signed channels. By default, preserve every byte of the legacy catalog, media index and signatures. A separate legacy update requires explicit user approval, compatibility with the legacy protocol and successful testing on Dory 0.40.0. Merge only the approved entries into the legacy files, preserve all others, advance the revision and sign each file again.

See also · [packaging](packaging.md) · [permissions](permissions.md)
