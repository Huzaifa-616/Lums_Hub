# Generates platform icons from assets/icon-512.png
#  - ios/App/App/Assets.xcassets/AppIcon.appiconset/AppIcon-512@2x.png (1024x1024, opaque — Apple rejects alpha)
#  - build/icon.png (1024x1024, macOS / Linux)
#  - build/icon.ico (16..256 multi-size, Windows installer)
Add-Type -AssemblyName System.Drawing
$root = Split-Path -Parent $PSScriptRoot
$src = [System.Drawing.Image]::FromFile((Join-Path $root 'assets\icon-512.png'))
New-Item -ItemType Directory -Force -Path (Join-Path $root 'build') | Out-Null

function New-Canvas([int]$size) {
  $bmp = New-Object System.Drawing.Bitmap($size, $size, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality
  $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
  $g.CompositingQuality = [System.Drawing.Drawing2D.CompositingQuality]::HighQuality
  return @($bmp, $g)
}

# iOS: crop away the outer bezel, flatten onto the dark squircle fill, fully opaque
$c = New-Canvas 1024; $bmp = $c[0]; $g = $c[1]
$g.Clear([System.Drawing.Color]::FromArgb(255, 28, 28, 31))
$inset = 42
$g.DrawImage($src, (New-Object System.Drawing.Rectangle(0, 0, 1024, 1024)), $inset, $inset, (512 - 2 * $inset), (512 - 2 * $inset), [System.Drawing.GraphicsUnit]::Pixel)
$g.Dispose()
$opaque = New-Object System.Drawing.Bitmap(1024, 1024, [System.Drawing.Imaging.PixelFormat]::Format24bppRgb)
$g2 = [System.Drawing.Graphics]::FromImage($opaque); $g2.DrawImage($bmp, 0, 0, 1024, 1024); $g2.Dispose()
$iosPath = Join-Path $root 'ios\App\App\Assets.xcassets\AppIcon.appiconset\AppIcon-512@2x.png'
$opaque.Save($iosPath, [System.Drawing.Imaging.ImageFormat]::Png)
$opaque.Dispose(); $bmp.Dispose()

# macOS / Linux: 1024 with ~10% transparent padding like native macOS icons
$c = New-Canvas 1024; $bmp = $c[0]; $g = $c[1]
$g.Clear([System.Drawing.Color]::Transparent)
$g.DrawImage($src, 100, 100, 824, 824)
$g.Dispose()
$bmp.Save((Join-Path $root 'build\icon.png'), [System.Drawing.Imaging.ImageFormat]::Png)
$bmp.Dispose()

# Windows multi-size ICO (PNG-compressed entries)
$sizes = @(16, 24, 32, 48, 64, 128, 256)
$pngs = @()
foreach ($s in $sizes) {
  $c = New-Canvas $s; $bmp = $c[0]; $g = $c[1]
  $g.Clear([System.Drawing.Color]::Transparent)
  $g.DrawImage($src, 0, 0, $s, $s)
  $g.Dispose()
  $ms = New-Object System.IO.MemoryStream
  $bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
  $pngs += , $ms.ToArray()
  $bmp.Dispose()
}
$out = New-Object System.IO.MemoryStream
$w = New-Object System.IO.BinaryWriter($out)
$w.Write([UInt16]0); $w.Write([UInt16]1); $w.Write([UInt16]$sizes.Count)
$offset = 6 + 16 * $sizes.Count
for ($i = 0; $i -lt $sizes.Count; $i++) {
  $s = $sizes[$i]; $len = $pngs[$i].Length
  $dim = if ($s -ge 256) { 0 } else { $s }
  $w.Write([byte]$dim); $w.Write([byte]$dim); $w.Write([byte]0); $w.Write([byte]0)
  $w.Write([UInt16]1); $w.Write([UInt16]32); $w.Write([UInt32]$len); $w.Write([UInt32]$offset)
  $offset += $len
}
foreach ($p in $pngs) { $w.Write($p) }
$w.Flush()
[System.IO.File]::WriteAllBytes((Join-Path $root 'build\icon.ico'), $out.ToArray())
$src.Dispose()
Write-Output "Icons generated: $iosPath, build\icon.png, build\icon.ico"
