# 生成 Windows 安装包所需的图标与 NSIS 品牌图（一次性资产，产物提交到 desktop/assets）。
#
# 用法：powershell -ExecutionPolicy Bypass -File tools\make-win-assets.ps1
# 依赖：Windows PowerShell 5.1 + System.Drawing（无需额外安装）。
#
# 产物：
#   desktop\assets\ghost.ico        多尺寸应用图标（16/24/32/48/64/128/256）
#   desktop\assets\welcome.bmp      NSIS 欢迎页 164x314 24bpp
#   desktop\assets\header.bmp       NSIS 页眉 150x57 24bpp

param(
  [string]$Source = (Join-Path $PSScriptRoot '..\web\assets\icon-512.png'),
  [string]$OutDir = (Join-Path $PSScriptRoot '..\desktop\assets')
)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing

$sourcePath = (Resolve-Path $Source).Path
New-Item -ItemType Directory -Force -Path $OutDir | Out-Null
$outDirPath = (Resolve-Path $OutDir).Path

function New-ScaledBitmap([System.Drawing.Image]$image, [int]$size) {
  $bitmap = New-Object System.Drawing.Bitmap($size, $size, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
  try {
    $graphics.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
    $graphics.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
    $graphics.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality
    $graphics.DrawImage($image, (New-Object System.Drawing.Rectangle(0, 0, $size, $size)))
  } finally {
    $graphics.Dispose()
  }
  return $bitmap
}

function ConvertTo-BmpFile([System.Drawing.Bitmap]$bitmap32, [string]$path) {
  $flat = New-Object System.Drawing.Bitmap($bitmap32.Width, $bitmap32.Height, [System.Drawing.Imaging.PixelFormat]::Format24bppRgb)
  $graphics = [System.Drawing.Graphics]::FromImage($flat)
  try {
    $graphics.Clear([System.Drawing.Color]::White)
    $graphics.DrawImage($bitmap32, 0, 0, $bitmap32.Width, $bitmap32.Height)
  } finally {
    $graphics.Dispose()
  }
  try {
    # NSIS 只认标准 BMP：先存 PNG 再交给 GDI+ 转 24bpp BMP
    $flat.Save($path, [System.Drawing.Imaging.ImageFormat]::Bmp)
  } finally {
    $flat.Dispose()
  }
}

$sourceImage = [System.Drawing.Image]::FromFile($sourcePath)
try {
  # ---------- 图标 ----------
  $sizes = @(16, 24, 32, 48, 64, 128, 256)
  $frames = @()
  foreach ($size in $sizes) {
    $bitmap = New-ScaledBitmap $sourceImage $size
    $stream = New-Object System.IO.MemoryStream
    $bitmap.Save($stream, [System.Drawing.Imaging.ImageFormat]::Png)
    $frames += ,@($size, $stream.ToArray())
    $stream.Dispose()
    $bitmap.Dispose()
  }

  $icoPath = Join-Path $outDirPath 'ghost.ico'
  $file = [System.IO.File]::Open($icoPath, [System.IO.FileMode]::Create)
  $writer = New-Object System.IO.BinaryWriter($file)
  try {
    $writer.Write([uint16]0)            # reserved
    $writer.Write([uint16]1)            # type = icon
    $writer.Write([uint16]$frames.Count)
    $offset = 6 + (16 * $frames.Count)
    foreach ($frame in $frames) {
      $size = [int]$frame[0]
      $data = [byte[]]$frame[1]
      $dimension = if ($size -ge 256) { 0 } else { $size }
      $writer.Write([byte]$dimension)   # width（0 表示 256）
      $writer.Write([byte]$dimension)   # height
      $writer.Write([byte]0)            # palette
      $writer.Write([byte]0)            # reserved
      $writer.Write([uint16]1)          # planes
      $writer.Write([uint16]32)         # bpp
      $writer.Write([uint32]$data.Length)
      $writer.Write([uint32]$offset)
      $offset += $data.Length
    }
    foreach ($frame in $frames) { $writer.Write([byte[]]$frame[1]) }
  } finally {
    $writer.Dispose()
    $file.Dispose()
  }
  Write-Host ("icon  -> {0} ({1:N1} KB)" -f $icoPath, ((Get-Item $icoPath).Length / 1KB))

  # ---------- 欢迎页 164x314 ----------
  $welcome = New-Object System.Drawing.Bitmap(164, 314, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $g = [System.Drawing.Graphics]::FromImage($welcome)
  try {
    $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
    $g.TextRenderingHint = [System.Drawing.Text.TextRenderingHint]::AntiAliasGridFit
    $rect = New-Object System.Drawing.Rectangle(0, 0, 164, 314)
    $gradient = New-Object System.Drawing.Drawing2D.LinearGradientBrush($rect, [System.Drawing.Color]::FromArgb(255, 26, 22, 43), [System.Drawing.Color]::FromArgb(255, 74, 57, 128), 90.0)
    $g.FillRectangle($gradient, $rect)
    $gradient.Dispose()

    # 柔和光晕
    $glowPath = New-Object System.Drawing.Drawing2D.GraphicsPath
    $glowPath.AddEllipse(-40, -30, 190, 190)
    $glow = New-Object System.Drawing.Drawing2D.PathGradientBrush($glowPath)
    $glow.CenterColor = [System.Drawing.Color]::FromArgb(90, 170, 140, 255)
    $glow.SurroundColors = @([System.Drawing.Color]::FromArgb(0, 170, 140, 255))
    $g.FillPath($glow, $glowPath)
    $glow.Dispose()
    $glowPath.Dispose()

    $avatar = New-ScaledBitmap $sourceImage 96
    $avatarPath = New-Object System.Drawing.Drawing2D.GraphicsPath
    $avatarPath.AddEllipse(34, 44, 96, 96)
    $g.SetClip($avatarPath)
    $g.DrawImage($avatar, 34, 44, 96, 96)
    $g.ResetClip()
    $avatar.Dispose()
    $ring = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(180, 200, 180, 255), 2)
    $g.DrawEllipse($ring, 34, 44, 96, 96)
    $ring.Dispose()
    $avatarPath.Dispose()

    $titleFont = New-Object System.Drawing.Font('Microsoft YaHei', 12, [System.Drawing.FontStyle]::Bold, [System.Drawing.GraphicsUnit]::Point)
    $subFont = New-Object System.Drawing.Font('Microsoft YaHei', 8, [System.Drawing.FontStyle]::Regular, [System.Drawing.GraphicsUnit]::Point)
    $tinyFont = New-Object System.Drawing.Font('Consolas', 6.5, [System.Drawing.FontStyle]::Regular, [System.Drawing.GraphicsUnit]::Point)
    $white = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(255, 246, 244, 251))
    $lavender = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(200, 190, 172, 255))
    $dim = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(150, 180, 168, 220))
    $center = New-Object System.Drawing.StringFormat
    $center.Alignment = [System.Drawing.StringAlignment]::Center

    $g.DrawString('幽灵 · AI 管家', $titleFont, $white, (New-Object System.Drawing.RectangleF(0, 160, 164, 26)), $center)
    $g.DrawString('桌面版 · 本机服务', $subFont, $lavender, (New-Object System.Drawing.RectangleF(0, 186, 164, 20)), $center)
    $g.DrawString('WINDOWS 10 / 11 · X64', $tinyFont, $dim, (New-Object System.Drawing.RectangleF(0, 286, 164, 16)), $center)

    $titleFont.Dispose(); $subFont.Dispose(); $tinyFont.Dispose()
    $white.Dispose(); $lavender.Dispose(); $dim.Dispose(); $center.Dispose()
  } finally {
    $g.Dispose()
  }
  $welcomePath = Join-Path $outDirPath 'welcome.bmp'
  ConvertTo-BmpFile $welcome $welcomePath
  $welcome.Dispose()
  Write-Host ("welcome -> {0} ({1:N1} KB)" -f $welcomePath, ((Get-Item $welcomePath).Length / 1KB))

  # ---------- 页眉 150x57 ----------
  $header = New-Object System.Drawing.Bitmap(150, 57, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $g = [System.Drawing.Graphics]::FromImage($header)
  try {
    $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
    $g.TextRenderingHint = [System.Drawing.Text.TextRenderingHint]::AntiAliasGridFit
    $g.Clear([System.Drawing.Color]::FromArgb(255, 246, 244, 251))
    $accent = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(255, 108, 92, 231))
    $g.FillRectangle($accent, 0, 54, 150, 3)
    $accent.Dispose()
    $mini = New-ScaledBitmap $sourceImage 34
    $g.DrawImage($mini, 8, 11, 34, 34)
    $mini.Dispose()
    $nameFont = New-Object System.Drawing.Font('Microsoft YaHei', 9, [System.Drawing.FontStyle]::Bold, [System.Drawing.GraphicsUnit]::Point)
    $tagFont = New-Object System.Drawing.Font('Microsoft YaHei', 6.5, [System.Drawing.FontStyle]::Regular, [System.Drawing.GraphicsUnit]::Point)
    $ink = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(255, 45, 38, 74))
    $muted = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(255, 120, 110, 150))
    $g.DrawString('幽灵 · AI 管家', $nameFont, $ink, 50, 12)
    $g.DrawString('Windows 桌面版', $tagFont, $muted, 50, 32)
    $nameFont.Dispose(); $tagFont.Dispose(); $ink.Dispose(); $muted.Dispose()
  } finally {
    $g.Dispose()
  }
  $headerPath = Join-Path $outDirPath 'header.bmp'
  ConvertTo-BmpFile $header $headerPath
  $header.Dispose()
  Write-Host ("header  -> {0} ({1:N1} KB)" -f $headerPath, ((Get-Item $headerPath).Length / 1KB))
} finally {
  $sourceImage.Dispose()
}
