# Install a private Dory app

Use **App Center → Install from local files** to install a built app without publishing it. Desktop copies the app to your profile. Docker enables App Center by default. On direct Linux Web deployments, enable App Center first. Platform admins can upload and manage local apps. Docker organization owners and admins can do this too. Installation applies to all organizations on that server. Headless has no App Center.

## Prepare the files

If you already have a trusted build, skip this step. For your own project, use a unique ID such as `local.events` in `dory.manifest.json`. From the project root, run one command for your destination.

| Destination               | Build folder                        | Package                               |
| ------------------------- | ----------------------------------- | ------------------------------------- |
| Desktop on macOS arm64    | `npm run build -- --target desktop` | `npm run package -- --target desktop` |
| Web on Linux x64 or arm64 | `npm run build -- --target web`     | `npm run package -- --target web`     |

Build data source apps on the target OS and CPU architecture. Keep credentials and real datasets out of the build.

## Install and update

1. Click **Choose app folder** and select the project root or its `.dory/build` folder. If your browser hides the build folder, use **Choose .doryapp file** and select the matching package from `dist/`.
2. Check the ID, version, permissions and content SHA-256 against a trusted source. Dory has not reviewed the app or authenticated its publisher. The displayed hash covers extracted files. It differs from the compressed archive's checksum.
3. For a data source, enable **Allow local native drivers** and confirm the specific build. Native drivers run outside the sandbox with the permissions of Dory or its server process. Each install, update and rollback needs explicit confirmation.
4. Confirm the installation and keep App Center open during verification. Dory checks the copy before activation. Editing the original folder leaves the installed version unchanged.

For **Update from local files**, keep the ID, publisher, type and driver ID. Increase the version beyond both the installed and rollback versions, rebuild and select the new files. Blocking local native drivers stops their sessions and disables those apps. To resume, allow drivers again and enable each app.

[App Center and server setup](../README.md) · [Packaging](../guide/en/packaging.md)
