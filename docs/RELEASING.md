# Releasing

What a release is made of, and how each piece is signed.

## 1. The version

`VERSION` holds the app version (for example `0.4.2`); `installer/package.json` holds the version of
the guided installer (`1.2.1`). Bump them, commit, and tag `v<version>` on `main`.

## 2. The packages

| Package | Built by |
| --- | --- |
| RPM, x64 and arm64 | the `build-release-packages` workflow (run it by hand, with the tag) |
| AppImage, deb, tar.gz (x64 and arm64) | `cd installer && npm run dist:linux` |
| Windows installer | `cd installer && npm run dist:win` (on Windows, or with wine) |
| macOS disk image | `cd installer && npx electron-builder --mac dmg` (on a Mac) |

The installer downloads the app from `main` when it runs, so the packages only change when the
installer itself changes.

## 3. Signing

Put the built files in one folder and run:

```bash
scripts/sign-release.sh <folder>
```

Three kinds of signature, each with what it needs. A kind whose credentials are missing is skipped
and says so; nothing is faked.

**GPG, every file.** Always done, with the release key. It writes `<file>.asc` next to each file,
`SHA256SUMS.txt` with its own signature, and `release-signing-key.asc`. This is what proves a file is
the one that was published; it works on every system and needs nothing but the public key.

**Windows, the `.exe`.** Needs a code-signing certificate (`.pfx`) and `osslsigncode`:

```bash
WINDOWS_PFX=/path/to/certificate.pfx WINDOWS_PFX_PASSWORD=… scripts/sign-release.sh dist
```

electron-builder signs by itself when it builds, if `CSC_LINK` (the `.pfx` or its base64) and
`CSC_KEY_PASSWORD` are in the environment; `signtoolOptions` in `installer/package.json` names the
publisher and the time server. Check a file with `osslsigncode verify -in CorbotSetup-1.2.1.exe`.

**macOS, the `.dmg`.** Needs a Mac, an Apple Developer ID and the Xcode tools:

```bash
APPLE_DEVELOPER_ID="Developer ID Application: …" scripts/sign-release.sh dist
```

electron-builder signs and notarizes during the build when `APPLE_ID`,
`APPLE_APP_SPECIFIC_PASSWORD` and `APPLE_TEAM_ID` are set (`installer/scripts/notarize.js`). Check a
file with `codesign --verify --verbose=2` and `spctl --assess --type execute`.

Without a Windows certificate and an Apple account, the GPG signature is the only one there is. It is
enough to prove a file was not changed; it does not stop a browser's warning the first time a file is
run.

## 4. Publishing

Create the release on the tag, attach every file of the folder (packages, `.asc`, `SHA256SUMS.txt`
and its `.asc`, `release-signing-key.asc`), and write the notes. A release can be sent to a share of
installs by adding `rollout: 25` to its notes; the rest of the installs are told the release exists
but do not get it yet.

## 5. Checking a release

```bash
gpg --import release-signing-key.asc
sha256sum -c SHA256SUMS.txt
gpg --verify CorbotSetup-1.2.1-x86_64.AppImage.asc CorbotSetup-1.2.1-x86_64.AppImage
```
