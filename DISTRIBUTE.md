# Sharing LUMS Hub with friends (clean installs, no USB)

Every build made by the release pipeline is **clean**: no accounts, passwords, cookies or
`hub-data.json`. Each person signs in with their own LUMS ID on first launch, and everything
stays on their own device.

## One-time setup (you, ~10 minutes)

1. Create a free GitHub account → **New repository** → name it `lums-hub` → **Public**
   (release downloads from private repos need a GitHub login).
2. In this folder run:
   ```powershell
   git add -A
   git commit -m "LUMS Hub: all devices"
   git branch -M main
   git remote add origin https://github.com/<your-username>/lums-hub.git
   git push -u origin main
   ```
3. Optional but recommended — so Android updates install over the old version:
   `powershell -ExecutionPolicy Bypass -File scripts/export-android-key.ps1`, then paste the
   clipboard into **Settings → Secrets and variables → Actions → New secret** named
   `ANDROID_KEYSTORE_BASE64`.
4. Publish a release:
   ```powershell
   git tag v1.0.0
   git push origin v1.0.0
   ```
   (or open **Actions → Release LUMS Hub → Run workflow**). About 15 minutes later
   `https://github.com/<your-username>/lums-hub/releases/latest` has all four installers.

**Share that one link.** For every update, bump the tag (`v1.0.1`, …) and push it.

## What your friends do

| Device | File | First-run steps |
|---|---|---|
| **Windows 10/11** | `LUMS-Hub-Windows-Setup.exe` | Double-click. If SmartScreen appears: **More info → Run anyway**. Installs in seconds with Desktop + Start Menu shortcuts. |
| **Mac** (M1–M4 & Intel) | `LUMS-Hub-macOS-universal.dmg` | Open → drag **LUMS Hub** to **Applications**. First launch: right-click the app → **Open → Open**. If macOS says it's "damaged": run `xattr -cr "/Applications/LUMS Hub.app"` in Terminal once. |
| **Android** | `LUMS-Hub-Android.apk` | Open the link on the phone → download → tap → allow **Install unknown apps** for the browser → if Play Protect warns, tap **More details → Install anyway**. |
| **iPhone / iPad** | `LUMS-Hub-iOS.ipa` | **Via USB cable (Windows or Mac) or Wi-Fi:** Install free **Sideloadly** (plus iTunes / Apple Devices from Microsoft Store on Windows for Apple's USB driver) → plug in the iPhone/iPad via USB → drag in `LUMS-Hub-iOS.ipa` → sign with any free Apple ID → on the iPhone/iPad open **Settings → General → VPN & Device Management → Trust** and enable **Developer Mode** (**Settings → Privacy & Security**). Free Apple IDs re-sign every 7 days; **SideStore** / **AltStore** refreshes automatically over Wi-Fi without plugging in again. |

### Easiest iPhone/iPad option (paid)
Join the **Apple Developer Program** (USD 99/year). Upload the same Xcode project to
**TestFlight** and share a public invite link. Friends just tap the link, install
TestFlight, and get updates automatically. Up to 10,000 testers, no cable, no 7-day expiry.
Since everything else is already set up, you'd only need a Mac (or a CI signing step) for the upload.

## Why there are warnings
The installers aren't signed with paid certificates (Microsoft or Apple). That's why Windows
SmartScreen and macOS Gatekeeper show a warning on first launch. The app is still safe and
the warning only appears once.
