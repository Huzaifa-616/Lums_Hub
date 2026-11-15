import { nativeImage, type NativeImage } from 'electron'

/**
 * Draws the app icon in code (rounded gradient square with a white check mark),
 * so the project doesn't depend on image files.
 */
export function createAppIcon(size = 256): NativeImage {
  const buf = Buffer.alloc(size * size * 4)
  const r = size * 0.22 // corner radius
  const lerp = (a: number, b: number, t: number) => a + (b - a) * t
  const c1 = [62, 107, 82] // forest green
  const c2 = [52, 92, 70] // deeper green

  // Check mark polyline (in 0..1 units)
  const pts = [
    [0.28, 0.52],
    [0.44, 0.67],
    [0.73, 0.36]
  ].map(([x, y]) => [x * size, y * size])
  const stroke = size * 0.075

  const distToSeg = (px: number, py: number, ax: number, ay: number, bx: number, by: number) => {
    const dx = bx - ax
    const dy = by - ay
    const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy)))
    return Math.hypot(px - (ax + t * dx), py - (ay + t * dy))
  }

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const px = x + 0.5
      const py = y + 0.5
      // Signed distance to rounded rectangle
      const qx = Math.max(Math.abs(px - size / 2) - (size / 2 - r), 0)
      const qy = Math.max(Math.abs(py - size / 2) - (size / 2 - r), 0)
      const d = Math.hypot(qx, qy) - r
      const shapeA = Math.max(0, Math.min(1, 0.5 - d))
      if (shapeA <= 0) continue

      const t = (px + py) / (2 * size)
      let R = lerp(c1[0], c2[0], t)
      let G = lerp(c1[1], c2[1], t)
      let B = lerp(c1[2], c2[2], t)

      const dc = Math.min(
        distToSeg(px, py, pts[0][0], pts[0][1], pts[1][0], pts[1][1]),
        distToSeg(px, py, pts[1][0], pts[1][1], pts[2][0], pts[2][1])
      )
      const checkA = Math.max(0, Math.min(1, stroke / 2 - dc + 0.5))
      R = lerp(R, 255, checkA)
      G = lerp(G, 255, checkA)
      B = lerp(B, 255, checkA)

      const i = (y * size + x) * 4
      // BGRA, premultiplied alpha
      buf[i] = Math.round(B * shapeA)
      buf[i + 1] = Math.round(G * shapeA)
      buf[i + 2] = Math.round(R * shapeA)
      buf[i + 3] = Math.round(255 * shapeA)
    }
  }
  return nativeImage.createFromBitmap(buf, { width: size, height: size })
}
