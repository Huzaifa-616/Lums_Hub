// Automatically stamps the release tag version (e.g. v1.0.2 -> 1.0.2) across Desktop, Android & iOS
// before CI builds so in-app update checks never loop on stale version strings.
import { readFileSync, writeFileSync } from 'fs'

const raw = (process.argv[2] || '').trim().replace(/^refs\/tags\//, '').replace(/^v/i, '')
if (!/^\d+\.\d+\.\d+$/.test(raw)) {
  console.log(`[stamp-version] Skipping non-semver ref: ${process.argv[2] || '(empty)'}`)
  process.exit(0)
}

const [maj, min, pat] = raw.split('.').map((n) => parseInt(n, 10) || 0)
const buildNum = Math.max(2, maj * 10000 + min * 100 + pat)

// 1. src/shared/updater.ts
const updaterPath = 'src/shared/updater.ts'
writeFileSync(
  updaterPath,
  readFileSync(updaterPath, 'utf8').replace(
    /export const APP_VERSION = '[^']+'/,
    `export const APP_VERSION = '${raw}'`
  )
)

// 2. package.json
const pkgPath = 'package.json'
const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'))
pkg.version = raw
writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + '\n')

// 3. android/app/build.gradle
const gradlePath = 'android/app/build.gradle'
writeFileSync(
  gradlePath,
  readFileSync(gradlePath, 'utf8')
    .replace(/versionCode\s+\d+/, `versionCode ${buildNum}`)
    .replace(/versionName\s+"[^"]+"/, `versionName "${raw}"`)
)

// 4. ios/App/App.xcodeproj/project.pbxproj
const pbxPath = 'ios/App/App.xcodeproj/project.pbxproj'
writeFileSync(
  pbxPath,
  readFileSync(pbxPath, 'utf8')
    .replace(/MARKETING_VERSION = [^;]+;/g, `MARKETING_VERSION = ${raw};`)
    .replace(/CURRENT_PROJECT_VERSION = [^;]+;/g, `CURRENT_PROJECT_VERSION = ${buildNum};`)
)

console.log(`[stamp-version] Stamped version ${raw} (build ${buildNum}) across Desktop, Android & iOS.`)
