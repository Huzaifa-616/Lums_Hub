# Prints your Android signing key as base64 so GitHub Actions can sign every APK with the
# SAME key as the one on your phone (so classmates can update without uninstalling).
# Paste the output into: GitHub repo → Settings → Secrets and variables → Actions →
# New repository secret → Name: ANDROID_KEYSTORE_BASE64
$ks = Join-Path $env:USERPROFILE '.android\debug.keystore'
if (-not (Test-Path $ks)) { Write-Error "No keystore found at $ks (build the Android app once first)."; exit 1 }
$b64 = [Convert]::ToBase64String([IO.File]::ReadAllBytes($ks))
Set-Clipboard -Value $b64
Write-Output "Copied $([math]::Round($b64.Length / 1KB, 1)) KB of base64 to your clipboard. Paste it as the ANDROID_KEYSTORE_BASE64 secret."
