# Dependencies

Use Node.js 24 and npm. Commit the root `package-lock.json` for frontend, backend and tooling. For a data source also commit `driver/package-lock.json`. Restore them separately.

Run `npm ci` in the project root. For data sources also run `npm ci --prefix driver`. Pure JavaScript modules for the backend must bundle without native code or host APIs. Install platform-specific libraries only in the driver project. Review dependencies before running development scripts.

[project.quality](project.quality.md) · [datasource](datasource.md) · [packaging](packaging.md)
