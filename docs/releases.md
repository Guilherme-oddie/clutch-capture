# Windows release process

Stable releases are distributed as an x64 per-user NSIS installer and a portable directory ZIP. Both contain the same application and pinned production dependencies. `npm run dist:win` builds them without publishing; `npm run pack:win` builds only `release/win-unpacked`.

The workflow derives the version from `package.json`, requires the same version in the lockfile and source manifest, and reads notes from `docs/releases/vX.Y.Z.md`. Versions must be numeric stable `X.Y.Z` values, without leading zeroes, prerelease/build suffixes, whitespace, or path characters. Package names and `vX.Y.Z` tags use only that validated version; malformed values fail before publication.

## Installer and data

The app ID is `com.clutchcapture.desktop`, the executable is `ClutchCapture.exe`, and the default installation directory is `ClutchCapture` below the current user's Programs directory, normally `%LOCALAPPDATA%\Programs`. The NSIS include pins that directory independently of the version and npm package name. Existing installation-location registry values are reused on upgrade. Start menu/desktop shortcuts use **Clutch Capture**.

The one-click installer is explicitly per-user, requests no administrator elevation, omits the elevation helper, and never runs the app on completion. A normal uninstall removes the app's current-user Windows startup registration and keeps application data; an upgrade keeps that registration. Highlights in the selected output directory and settings in the Windows user profile are not installer payloads and are not removed by uninstall. Closing the dashboard keeps the app in the tray; use **Exit** before replacing or removing a ZIP directory.

`npmRebuild` remains false. Audify's native module and DLLs, FFmpeg, and the native binding loader dependencies are unpacked outside ASAR. The pipeline compares the packaged Audify/FFmpeg binaries with the installed pinned dependencies and checks the packaged app version and tray resource. These checks inspect files without opening audio devices or starting the packaged executable.

## Validation and publication

The `Windows release` workflow runs on pull requests to `main` and pushes to `main`. A fresh Windows checkout uses the exact event SHA and contains repository sources plus dependencies installed with `npm ci`; local settings, user videos, exported GSI configuration, and work directories are excluded. It runs:

1. `npm run check` and `npm test`.
2. `npm run test:background`, using an isolated hidden Electron instance with synthetic sources and no physical input devices. Ordinary source-mode smoke runs keep Windows startup changes disabled; disposable Windows CI additionally registers, reads, and removes a fixture through Electron's native current-user login API. The fixture is never launched, and an interactive Windows sign-in is not tested.
3. `npm run dist:win`, including the production interface build and both Windows packages.
4. A silent installer/update/uninstall round trip on the disposable GitHub-hosted Windows runner. It checks the stable per-user path, installed executable/ASAR/tray/native hashes, no automatic app launch, startup-entry preservation on update/removal on uninstall, and preservation of isolated user data. Pre-existing installation/data/startup entries cause a failure; cleanup touches only this test's paths and registry value. The helper refuses to run outside a GitHub-hosted Windows Actions environment and is never run locally.
5. Packaged version, native-binary, source-SHA, clean-tracked-tree, and resource checks.
6. SHA-256 checksums and a source manifest, uploaded as a workflow artifact for review.

Pull requests cannot publish. Publication requires a validated push to this repository's `main` with a stable package version, either introducing that version or retrying it while its release tag is still absent. All preceding steps must succeed. This permits a corrective main commit after a check/build failure without changing the version. Once the tag exists, later same-version commits do not publish; rerun the original source run to resume its matching draft. A tag at the wrong source commit needs deliberate maintainer intervention or a new version and is never moved automatically. A separate job has `contents: write`; build/test jobs have read-only repository permissions. No personal access token or local Git credential is used.

Before changing GitHub state, the publish job rechecks the manifest version against the checked-out package, asset hashes, manifest source SHA, repository identity, event/ref, and current `main` SHA. It creates the derived version tag at that validated source SHA or verifies an existing lightweight/annotated tag resolves to that exact commit. It never moves an existing tag or changes earlier releases. The GitHub API creates a draft release, uploads all expected assets, then publishes it. Reruns can resume a matching draft; an already published asset is never replaced. A mismatching version, tag, source marker, checksum, or unexpected asset fails publication.

The release contains the installer, ZIP, `SHA256SUMS.txt`, `SOURCE.json`, and notes with the source commit. `SHA256SUMS.txt` covers the two packages, manifest, and notes. To verify a downloaded package in PowerShell:

```powershell
Get-FileHash .\ClutchCapture-Setup-1.1.2-x64.exe -Algorithm SHA256
Get-FileHash .\ClutchCapture-1.1.2-win-x64.zip -Algorithm SHA256
```

Compare each result with its entry in `SHA256SUMS.txt`. Checksums establish file integrity relative to that release; the application is not code-signed. The workflow uses the automatic `GITHUB_TOKEN`; GitHub does not start a separate tag-triggered workflow for tags created with that token, so validation and publication stay in this workflow. See [GitHub's token/event rules](https://docs.github.com/en/actions/concepts/security/github_token).

The installer helper is a required CI check, not evidence of a successful run until the workflow completes. It derives the installer filename from the validated package version while keeping the installation path and startup app ID stable. It does not launch the installed app or test a real Windows sign-in. Future stable releases require matching package/lockfile version updates and versioned notes reviewed in a pull request; they reuse these guards. Existing version tags and published assets, including 1.0.0, remain immutable. This is not an automatic updater. For runtime evidence and remaining physical installation/login checks, see [Validation](validation.md), [1.1.2 notes](releases/v1.1.2.md), [1.0.1 notes](releases/v1.0.1.md), and [1.0.0 notes](releases/v1.0.0.md).

Configuration and API references: [electron-builder 26 NSIS options](https://www.electron.build/v26/docs/nsis/), [Git references](https://docs.github.com/en/rest/git/refs), [releases](https://docs.github.com/en/rest/releases/releases), and [release assets/digests](https://docs.github.com/en/rest/releases/assets).
