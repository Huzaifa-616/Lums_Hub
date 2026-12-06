import { app, nativeImage, type NativeImage } from 'electron'
import { existsSync, readFileSync, writeFileSync } from 'fs'
import { join } from 'path'

function findIconPngPath(): string | null {
  const candidates = [
    join(app.getAppPath(), 'assets', 'icon-512.png'),
    join(__dirname, '../../assets/icon-512.png'),
    join(process.cwd(), 'assets', 'icon-512.png')
  ]
  for (const p of candidates) {
    if (existsSync(p)) return p
  }
  return null
}

/**
 * Loads the custom LUMS Hub squircle icon (`assets/icon-512.png`) and resizes
 * crisply for Windows window, taskbar, and system tray icons.
 */
export function createAppIcon(size = 256): NativeImage {
  const pngPath = findIconPngPath()
  if (pngPath) {
    const img = nativeImage.createFromPath(pngPath)
    if (!img.isEmpty()) {
      return size === 512 ? img : img.resize({ width: size, height: size, quality: 'best' })
    }
  }
  return nativeImage.createEmpty()
}

/**
 * Writes a crisp multi-size Windows .ico file (256x256 PNG-in-ICO container)
 * to disk so Desktop & Start Menu shortcuts display the LUMS Hub icon.
 */
export function ensureAppIco(destPath: string): string {
  try {
    const pngPath = findIconPngPath()
    const png =
      pngPath && existsSync(pngPath)
        ? nativeImage.createFromBuffer(readFileSync(pngPath)).resize({ width: 256, height: 256, quality: 'best' }).toPNG()
        : createAppIcon(256).toPNG()
    const header = Buffer.alloc(22)
    header.writeUInt16LE(0, 0) // Reserved
    header.writeUInt16LE(1, 2) // Type 1 = ICO
    header.writeUInt16LE(1, 4) // 1 image
    header.writeUInt8(0, 6) // Width 256 (0 means 256)
    header.writeUInt8(0, 7) // Height 256
    header.writeUInt8(0, 8) // Palette
    header.writeUInt8(0, 9) // Reserved
    header.writeUInt16LE(1, 10) // Color planes
    header.writeUInt16LE(32, 12) // Bits per pixel
    header.writeUInt32LE(png.length, 14) // Image byte size
    header.writeUInt32LE(22, 18) // Offset to PNG data
    writeFileSync(destPath, Buffer.concat([header, png]))
  } catch {
    /* ignore */
  }
  return destPath
}
