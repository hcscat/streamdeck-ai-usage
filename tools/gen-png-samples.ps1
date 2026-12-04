# Phase 0: PNG twins of the Korean SVG samples (rendered by Windows GDI+, Malgun Gothic) and the
# manifest icons. Uses only System.Drawing shipped with Windows; installs nothing.
# Usage: powershell -NoProfile -ExecutionPolicy Bypass -File tools/gen-png-samples.ps1
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
$root = Split-Path -Parent $PSScriptRoot
$plugin = Join-Path $root 'streamdeck\local.ai-status-deck.sdPlugin'
$outs = @((Join-Path $root 'streamdeck\samples'), (Join-Path $plugin 'imgs\samples'))

function New-Key([int]$size, [string]$bg, [object[]]$lines, [string]$border, [object]$bar) {
  $bmp = New-Object System.Drawing.Bitmap $size, $size
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.SmoothingMode = 'AntiAlias'
  $g.TextRenderingHint = 'AntiAliasGridFit'
  $g.Clear([System.Drawing.Color]::Transparent)
  $s = $size / 144.0
  $path = New-Object System.Drawing.Drawing2D.GraphicsPath
  $r = 32 * $s
  $path.AddArc(0, 0, $r, $r, 180, 90); $path.AddArc($size - $r - 1, 0, $r, $r, 270, 90)
  $path.AddArc($size - $r - 1, $size - $r - 1, $r, $r, 0, 90); $path.AddArc(0, $size - $r - 1, $r, $r, 90, 90)
  $path.CloseFigure()
  $g.FillPath((New-Object System.Drawing.SolidBrush ([System.Drawing.ColorTranslator]::FromHtml($bg))), $path)
  if ($border) { $g.DrawPath((New-Object System.Drawing.Pen ([System.Drawing.ColorTranslator]::FromHtml($border)), (6 * $s)), $path) }
  if ($bar) {
    $g.FillRectangle((New-Object System.Drawing.SolidBrush ([System.Drawing.ColorTranslator]::FromHtml('#495057'))), 14 * $s, 110 * $s, 116 * $s, 6 * $s)
    $g.FillRectangle((New-Object System.Drawing.SolidBrush ([System.Drawing.ColorTranslator]::FromHtml($bar.color))), 14 * $s, 110 * $s, 116 * $s * $bar.pct / 100, 6 * $s)
  }
  $fmt = New-Object System.Drawing.StringFormat
  $fmt.Alignment = 'Center'
  foreach ($l in $lines) {
    $font = New-Object System.Drawing.Font 'Malgun Gothic', ([float]($l.size * $s * 0.75)), ([System.Drawing.FontStyle]::Bold), ([System.Drawing.GraphicsUnit]::Point)
    $brush = New-Object System.Drawing.SolidBrush ([System.Drawing.ColorTranslator]::FromHtml($l.color))
    # SVG y is the baseline; GDI+ y is the top of the line box.
    $top = ($l.y - $l.size * 0.95) * $s
    $g.DrawString($l.text, $font, $brush, (New-Object System.Drawing.RectangleF 0, $top, $size, ($l.size * 1.6 * $s)), $fmt)
  }
  $g.Dispose()
  return $bmp
}

function L($y, $size, $color, $text) { @{ y = $y; size = $size; color = $color; text = $text } }

$samples = [ordered]@{
  'project-attention' = @{ bg = '#E8590C'; border = '#FFFFFF'; lines = @((L 44 26 '#FFFFFF' '웹앱'), (L 88 30 '#FFFFFF' '확인필요'), (L 126 18 '#CED4DA' '작업 1 · 확인 1')) }
  'usage-claude-5h'   = @{ bg = '#111418'; bar = @{ pct = 63; color = '#2F9E44' }; lines = @((L 30 20 '#CED4DA' 'Claude 5h'), (L 80 40 '#FFFFFF' '63%'), (L 104 16 '#CED4DA' '남음'), (L 136 16 '#CED4DA' '2h 15m')) }
  'usage-reset'       = @{ bg = '#111418'; lines = @((L 30 20 '#CED4DA' 'Gemini 5h'), (L 80 30 '#FFFFFF' '리셋됨'), (L 136 16 '#CED4DA' '갱신 대기')) }
}
foreach ($dir in $outs) { New-Item -ItemType Directory -Force $dir | Out-Null }
foreach ($name in $samples.Keys) {
  $spec = $samples[$name]
  $bmp = New-Key 144 $spec.bg $spec.lines $spec.border $spec.bar
  foreach ($dir in $outs) { $bmp.Save((Join-Path $dir "$name.png"), [System.Drawing.Imaging.ImageFormat]::Png) }
  $bmp.Dispose()
}

# Manifest images, per the Stream Deck SDK image guidelines:
#   plugin icon 256/512 (coloured), category icon 28/56 and action list icons 20/40: white glyph on
#   transparent; key images (States.Image) 72/144: coloured key faces, separate files.
function Save-Png($bmp, [string]$file) {
  New-Item -ItemType Directory -Force (Split-Path $file) | Out-Null
  $bmp.Save($file, [System.Drawing.Imaging.ImageFormat]::Png)
  $bmp.Dispose()
}

# White glyphs on a transparent 1x canvas of $size; drawn in a 20-unit grid, scaled.
function New-Glyph([int]$size, [string]$kind) {
  $bmp = New-Object System.Drawing.Bitmap $size, $size
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.SmoothingMode = 'AntiAlias'
  $g.Clear([System.Drawing.Color]::Transparent)
  $u = $size / 20.0
  $white = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::White)
  $pen = New-Object System.Drawing.Pen ([System.Drawing.Color]::White), ([float](1.6 * $u))
  switch ($kind) {
    'deck' {      # 2x2 keys
      foreach ($x in 2, 11) { foreach ($y in 2, 11) { $g.FillRectangle($white, $x * $u, $y * $u, 7 * $u, 7 * $u) } }
    }
    'project' {   # key outline with a status dot
      $g.DrawRectangle($pen, 2.5 * $u, 2.5 * $u, 15 * $u, 15 * $u)
      $g.FillEllipse($white, 7 * $u, 7 * $u, 6 * $u, 6 * $u)
    }
    'usage' {     # gauge bar, two thirds full
      $g.DrawRectangle($pen, 2 * $u, 7 * $u, 16 * $u, 6 * $u)
      $g.FillRectangle($white, 3.5 * $u, 8.5 * $u, 9 * $u, 3 * $u)
    }
    'test' {      # checkerboard: the Phase 0 render test
      foreach ($x in 0..3) { foreach ($y in 0..3) { if ((($x + $y) % 2) -eq 0) { $g.FillRectangle($white, (2 + 4 * $x) * $u, (2 + 4 * $y) * $u, 4 * $u, 4 * $u) } } }
    }
  }
  $g.Dispose()
  return $bmp
}

foreach ($scale in 1, 2) {
  $suffix = if ($scale -eq 2) { '@2x' } else { '' }
  Save-Png (New-Key (256 * $scale) '#1971C2' @((L 96 56 '#FFFFFF' 'AI')) $null $null) (Join-Path $plugin "imgs\plugin$suffix.png")
  Save-Png (New-Glyph (28 * $scale) 'deck') (Join-Path $plugin "imgs\category$suffix.png")
  Save-Png (New-Glyph (20 * $scale) 'project') (Join-Path $plugin "imgs\actions\project$suffix.png")
  Save-Png (New-Glyph (20 * $scale) 'usage') (Join-Path $plugin "imgs\actions\usage$suffix.png")
  Save-Png (New-Glyph (20 * $scale) 'test') (Join-Path $plugin "imgs\actions\render-test$suffix.png")
  Save-Png (New-Key (72 * $scale) '#343A40' @((L 60 30 '#FFFFFF' '프로젝트'), (L 100 26 '#CED4DA' '미지정')) $null $null) (Join-Path $plugin "imgs\keys\project$suffix.png")
  Save-Png (New-Key (72 * $scale) '#111418' @((L 80 40 '#FFFFFF' '--'), (L 130 20 '#CED4DA' '사용량')) $null $null) (Join-Path $plugin "imgs\keys\usage$suffix.png")
  Save-Png (New-Key (72 * $scale) '#5F3DC4' @((L 70 30 '#FFFFFF' 'TEST'), (L 110 22 '#FFFFFF' '렌더')) $null $null) (Join-Path $plugin "imgs\keys\render-test$suffix.png")
}
Write-Output ("wrote {0} PNG samples x {1} folders, plugin/category/list icons and key images" -f $samples.Count, $outs.Count)
