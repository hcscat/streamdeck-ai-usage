# PNG twins of the E design SVG samples and the manifest images. Rasterizes the exact SVG text that
# tools/gen-samples.mjs wrote (core/render.mjs output) with WPF, which ships with Windows; installs
# nothing, no network. Supports only the SVG subset the renderer emits: rect, circle, path (the ring arc
# and the 24x24 icon paths, arc flags normalized), a <g transform="translate(x y) scale(s)"> icon group,
# userSpaceOnUse linear gradients in a root <defs> and one centered <text>.
# Usage: powershell -NoProfile -File tools/gen-png-samples.ps1 [-Sample usage-e1-claude-safe]
param(
  [ValidateSet('usage-e1-claude-safe', 'usage-e2-codex-warn', 'usage-e3-gemini-danger', 'usage-blink-off', 'usage-stale')]
  [string]$Sample
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName PresentationCore, PresentationFramework, WindowsBase, System.Drawing
$root = Split-Path -Parent $PSScriptRoot
$plugin = Join-Path $root 'streamdeck\local.ai-status-deck.sdPlugin'
$samplesDir = Join-Path $root 'streamdeck\samples'
$inv = [Globalization.CultureInfo]::InvariantCulture

function Get-Num([string]$s, [double]$default = 0) {
  if ([string]::IsNullOrEmpty($s)) { return $default }
  return [double]::Parse($s, $inv)
}

function Get-Color([string]$hex, [double]$opacity = 1) {
  $c = [System.Windows.Media.ColorConverter]::ConvertFromString($hex)
  $c.A = [byte][Math]::Round(255 * $opacity)
  return $c
}

# SVG path data -> WPF path markup: tokens separated, arc flags split into single characters.
$numRe = [regex]'\G[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?'
function Convert-PathData([string]$d) {
  $out = New-Object System.Text.StringBuilder
  $i = 0; $cmd = ''; $arg = 0
  while ($i -lt $d.Length) {
    $c = $d[$i]
    if ('MmLlHhVvCcSsQqTtAaZz'.IndexOf($c) -ge 0) { $cmd = [string]$c; $arg = 0; [void]$out.Append(" $c "); $i++; continue }
    if (" `t`r`n,".IndexOf($c) -ge 0) { $i++; continue }
    if (($cmd -ceq 'a' -or $cmd -ceq 'A') -and (($arg % 7) -eq 3 -or ($arg % 7) -eq 4)) { [void]$out.Append("$c "); $arg++; $i++; continue }
    $m = $numRe.Match($d, $i)
    if (-not $m.Success) { throw "unsupported path data at $i" }
    [void]$out.Append($m.Value + ' '); $i += $m.Length; $arg++
  }
  return $out.ToString()
}

function New-Pen($el, [double]$scaleDash = 1) {
  $stroke = $el.GetAttribute('stroke')
  if (-not $stroke -or $stroke -eq 'none') { return $null }
  $width = Get-Num $el.GetAttribute('stroke-width') 1
  $brush = New-Object System.Windows.Media.SolidColorBrush (Get-Color $stroke (Get-Num $el.GetAttribute('stroke-opacity') 1))
  $pen = New-Object System.Windows.Media.Pen $brush, $width
  if ($el.GetAttribute('stroke-linecap') -eq 'round') { $pen.StartLineCap = 'Round'; $pen.EndLineCap = 'Round' }
  $dash = $el.GetAttribute('stroke-dasharray')
  if ($dash) {
    $parts = @($dash -split '[\s,]+' | ForEach-Object { (Get-Num $_) / $width })
    $pen.DashStyle = [System.Windows.Media.DashStyle]::new([double[]]$parts, [double]0)
    $pen.DashCap = 'Flat'
  }
  return $pen
}

function New-Fill($el, $gradients) {
  $fill = $el.GetAttribute('fill')
  if (-not $el.HasAttribute('fill')) { $fill = '#000000' }
  if ($fill -eq 'none') { return $null }
  if ($fill -match '^url\(#([^)]+)\)$') { return $gradients[$Matches[1]] }
  return New-Object System.Windows.Media.SolidColorBrush (Get-Color $fill (Get-Num $el.GetAttribute('fill-opacity') 1))
}

function Push-Rotate($dc, $el) {
  $t = $el.GetAttribute('transform')
  if ($t -match '^rotate\(([-\d.]+) ([-\d.]+) ([-\d.]+)\)$') {
    $dc.PushTransform((New-Object System.Windows.Media.RotateTransform (Get-Num $Matches[1]), (Get-Num $Matches[2]), (Get-Num $Matches[3])))
    return 1
  }
  return 0
}

function Draw-Children($dc, $node, $gradients) {
  foreach ($el in $node.ChildNodes) {
    if ($el.NodeType -ne 'Element') { continue }
    switch ($el.LocalName) {
      'defs' {
        foreach ($g in $el.ChildNodes) {
          if ($g.LocalName -ne 'linearGradient') { continue }
          $brush = New-Object System.Windows.Media.LinearGradientBrush
          $brush.MappingMode = 'Absolute'
          $brush.StartPoint = New-Object System.Windows.Point (Get-Num $g.GetAttribute('x1')), (Get-Num $g.GetAttribute('y1'))
          $brush.EndPoint = New-Object System.Windows.Point (Get-Num $g.GetAttribute('x2')), (Get-Num $g.GetAttribute('y2'))
          foreach ($s in $g.ChildNodes) {
            $stop = New-Object System.Windows.Media.GradientStop (Get-Color $s.GetAttribute('stop-color') (Get-Num $s.GetAttribute('stop-opacity') 1)), (Get-Num $s.GetAttribute('offset'))
            $brush.GradientStops.Add($stop)
          }
          $gradients[$g.GetAttribute('id')] = $brush
        }
      }
      'rect' {
        $rect = New-Object System.Windows.Rect (Get-Num $el.GetAttribute('x')), (Get-Num $el.GetAttribute('y')), (Get-Num $el.GetAttribute('width')), (Get-Num $el.GetAttribute('height'))
        $rx = Get-Num $el.GetAttribute('rx')
        $dc.DrawRoundedRectangle((New-Fill $el $gradients), (New-Pen $el), $rect, $rx, $rx)
      }
      'circle' {
        $pushed = Push-Rotate $dc $el
        $center = New-Object System.Windows.Point (Get-Num $el.GetAttribute('cx')), (Get-Num $el.GetAttribute('cy'))
        $r = Get-Num $el.GetAttribute('r')
        $dc.DrawEllipse((New-Fill $el $gradients), (New-Pen $el), $center, $r, $r)
        for ($k = 0; $k -lt $pushed; $k++) { $dc.Pop() }
      }
      'path' {
        $pushed = Push-Rotate $dc $el
        $rule = if ($el.GetAttribute('fill-rule') -eq 'evenodd') { 'F0 ' } else { 'F1 ' }
        $geom = [System.Windows.Media.Geometry]::Parse($rule + (Convert-PathData $el.GetAttribute('d')))
        $dc.DrawGeometry((New-Fill $el $gradients), (New-Pen $el), $geom)
        for ($k = 0; $k -lt $pushed; $k++) { $dc.Pop() }
      }
      'g' {
        $t = $el.GetAttribute('transform')
        if ($t -notmatch '^translate\(([-\d.]+) ([-\d.]+)\) scale\(([\d.]+)\)$') { throw "unsupported group transform: $t" }
        $dc.PushTransform((New-Object System.Windows.Media.TranslateTransform (Get-Num $Matches[1]), (Get-Num $Matches[2])))
        $dc.PushTransform((New-Object System.Windows.Media.ScaleTransform (Get-Num $Matches[3]), (Get-Num $Matches[3])))
        Draw-Children $dc $el $gradients
        $dc.Pop(); $dc.Pop()
      }
      'text' {
        $weight = if ($el.GetAttribute('font-weight') -eq '700') { [System.Windows.FontWeights]::Bold } else { [System.Windows.FontWeights]::Normal }
        $face = New-Object System.Windows.Media.Typeface (New-Object System.Windows.Media.FontFamily 'Segoe UI'), ([System.Windows.FontStyles]::Normal), $weight, ([System.Windows.FontStretches]::Normal)
        $brush = New-Object System.Windows.Media.SolidColorBrush (Get-Color $el.GetAttribute('fill'))
        $ft = New-Object System.Windows.Media.FormattedText $el.InnerText, $inv, ([System.Windows.FlowDirection]::LeftToRight), $face, (Get-Num $el.GetAttribute('font-size')), $brush
        $x = (Get-Num $el.GetAttribute('x')) - $ft.Width / 2
        $y = (Get-Num $el.GetAttribute('y')) - $ft.Baseline
        $dc.DrawText($ft, (New-Object System.Windows.Point $x, $y))
      }
    }
  }
}

function Save-SvgPng([string]$svgFile, [int]$size, [string]$pngFile) {
  $doc = New-Object System.Xml.XmlDocument
  $doc.Load($svgFile)
  $dv = New-Object System.Windows.Media.DrawingVisual
  $dc = $dv.RenderOpen()
  $dc.PushTransform((New-Object System.Windows.Media.ScaleTransform ($size / 144.0), ($size / 144.0)))
  Draw-Children $dc $doc.DocumentElement @{}
  $dc.Pop()
  $dc.Close()
  $bmp = New-Object System.Windows.Media.Imaging.RenderTargetBitmap $size, $size, 96, 96, ([System.Windows.Media.PixelFormats]::Pbgra32)
  $bmp.Render($dv)
  $enc = New-Object System.Windows.Media.Imaging.PngBitmapEncoder
  $enc.Frames.Add([System.Windows.Media.Imaging.BitmapFrame]::Create($bmp))
  New-Item -ItemType Directory -Force (Split-Path $pngFile) | Out-Null
  $stream = [IO.File]::Create($pngFile)
  try { $enc.Save($stream) } finally { $stream.Dispose() }
}

$pngSamples = @('usage-e1-claude-safe', 'usage-e2-codex-warn', 'usage-e3-gemini-danger', 'usage-blink-off', 'usage-stale')
foreach ($name in $pngSamples) {
  if ($Sample -and $name -ne $Sample) { continue }
  Save-SvgPng (Join-Path $samplesDir "$name.svg") 144 (Join-Path $samplesDir "$name.png")
}
if ($Sample) {
  Write-Output "wrote $Sample.png"
  return
}

# Manifest images, per the Stream Deck SDK image guidelines:
#   plugin icon 256/512 (coloured), category icon 28/56 and action list icon 20/40: white glyph on
#   transparent; key image (States.Image) 72/144: the default key face, a separate file.
function New-Glyph([int]$size, [string]$kind) {
  $bmp = New-Object System.Drawing.Bitmap $size, $size
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.SmoothingMode = 'AntiAlias'
  $g.Clear([System.Drawing.Color]::Transparent)
  $u = $size / 20.0
  $white = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::White)
  switch ($kind) {
    'deck' {      # 2x2 keys
      foreach ($x in 2, 11) { foreach ($y in 2, 11) { $g.FillRectangle($white, $x * $u, $y * $u, 7 * $u, 7 * $u) } }
    }
    'usage' {     # ring, three quarters full, around a dot
      $track = New-Object System.Drawing.Pen ([System.Drawing.Color]::FromArgb(90, 255, 255, 255)), ([float](2.4 * $u))
      $ring = New-Object System.Drawing.Pen ([System.Drawing.Color]::White), ([float](2.4 * $u))
      $g.DrawEllipse($track, 3 * $u, 3 * $u, 14 * $u, 14 * $u)
      $g.DrawArc($ring, 3 * $u, 3 * $u, 14 * $u, 14 * $u, -90, 270)
      $g.FillEllipse($white, 8 * $u, 8 * $u, 4 * $u, 4 * $u)
    }
  }
  $g.Dispose()
  return $bmp
}
function Save-Bitmap($bmp, [string]$file) {
  New-Item -ItemType Directory -Force (Split-Path $file) | Out-Null
  $bmp.Save($file, [System.Drawing.Imaging.ImageFormat]::Png)
  $bmp.Dispose()
}

foreach ($scale in 1, 2) {
  $suffix = if ($scale -eq 2) { '@2x' } else { '' }
  Save-SvgPng (Join-Path $samplesDir 'usage-e1-claude-safe.svg') (256 * $scale) (Join-Path $plugin "imgs\plugin$suffix.png")
  Save-Bitmap (New-Glyph (28 * $scale) 'deck') (Join-Path $plugin "imgs\category$suffix.png")
  Save-Bitmap (New-Glyph (20 * $scale) 'usage') (Join-Path $plugin "imgs\actions\usage$suffix.png")
  Save-SvgPng (Join-Path $samplesDir 'key-default.svg') (72 * $scale) (Join-Path $plugin "imgs\keys\usage$suffix.png")
}
Write-Output ("wrote {0} PNG samples, plugin/category/list icons and key images" -f $pngSamples.Count)
