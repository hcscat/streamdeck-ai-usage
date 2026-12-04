<#
.SYNOPSIS
  Part B-1 rollback: undoes whatever apply-claude-mirror.ps1 did, using its stage folder.

.DESCRIPTION
  Works from the files on disk, not from the recorded state: "planned", "applying" (a run that
  stopped half-way) and "applied" are all handled by comparing each file with the manifest's
  before/after SHA-256.
    1. both backups are verified first (statusline backup == before; mirror backup == before when one
       existed); a damaged backup stops everything (exit 22) before any change
    2. plan, with nothing changed yet:
       statusline-command.js == after  -> restore from backup   | == before -> leave | else exit 20
       mirror module (existed before)  == after -> restore      | == before -> leave | else exit 21
       mirror module (did not exist)   == after -> remove       | absent    -> leave | else exit 21
    3. statusline first (it is what calls the mirror), then the mirror module; atomic same-volume
       replace/move; results verified; manifest state "rolled_back" written atomically
  Nothing to do -> "already": true. -RemoveUsageData also deletes claude-usage.json (-DeckDir).

  Output: human-readable lines, then one line "RESULT {json}".
  Exit codes: 0 ok, 19 bad stage, 20 statusline changed by someone else, 21 mirror module changed by
  someone else, 22 a backup does not match its recorded hash, 23 post-restore verification failed.
#>
[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)][string]$Stage,
  [switch]$RemoveUsageData,
  [string]$DeckDir = $(if ($env:LOCALAPPDATA) { Join-Path $env:LOCALAPPDATA 'AIStatusDeck' } else { '' })
)
$ErrorActionPreference = 'Stop'

function Get-Sha([string]$P) { (Get-FileHash -LiteralPath $P -Algorithm SHA256).Hash }
function Get-ShaOrNull([string]$P) { if (Test-Path -LiteralPath $P -PathType Leaf) { Get-Sha $P } else { $null } }
function Out-Result([hashtable]$Result, [int]$Code) {
  Write-Output ('RESULT ' + (ConvertTo-Json $Result -Compress -Depth 5))
  exit $Code
}
function New-Name([string]$Base) { Join-Path $Stage ($Base + '.' + [guid]::NewGuid().ToString('N').Substring(0, 8)) }
function Write-Manifest($Manifest) {
  $path = Join-Path $Stage 'manifest.json'
  $tmp = New-Name 'manifest.tmp'
  [System.IO.File]::WriteAllText($tmp, (ConvertTo-Json $Manifest -Depth 5), (New-Object System.Text.UTF8Encoding $false))
  [System.IO.File]::Replace($tmp, $path, [System.Management.Automation.Language.NullString]::Value)
}

$manifestPath = Join-Path $Stage 'manifest.json'
if (-not (Test-Path -LiteralPath $manifestPath -PathType Leaf)) { Out-Result @{ ok = $false; step = 'no_manifest' } 19 }
$m = Get-Content -LiteralPath $manifestPath -Raw -Encoding UTF8 | ConvertFrom-Json
$mirrorName = 'ai-status-deck-usage-mirror.mjs'
if ($m.mirror_name -cne $mirrorName -or $m.state -cnotin @('planned', 'applying', 'applied', 'rolled_back')) {
  Out-Result @{ ok = $false; step = 'bad_manifest' } 19
}
if ($m.state -in @('planned', 'rolled_back')) {
  Out-Result @{ ok = $true; already = $true; state = [string]$m.state } 0
}
$claudeDir = Split-Path -Parent ([System.IO.Path]::GetFullPath($Stage))
$target = Join-Path $claudeDir 'statusline-command.js'
$mirrorDst = Join-Path $claudeDir $mirrorName
$origCopy = Join-Path $Stage 'statusline-command.js.orig'
$mirrorOrig = Join-Path $Stage "$mirrorName.orig"

# 1. backups first
if ((Get-ShaOrNull $origCopy) -ne $m.target_sha256_before) { Out-Result @{ ok = $false; step = 'backup_hash' } 22 }
if ($m.mirror_existed -and (Get-ShaOrNull $mirrorOrig) -ne $m.mirror_sha256_before) { Out-Result @{ ok = $false; step = 'mirror_backup_hash' } 22 }

# 2. plan from what is on disk
$targetNow = Get-ShaOrNull $target
$mirrorNow = Get-ShaOrNull $mirrorDst
if ($targetNow -eq $m.target_sha256_after) { $targetAction = 'restore' }
elseif ($targetNow -eq $m.target_sha256_before) { $targetAction = 'none' }
else {
  Write-Output 'statusline-command.js is neither the original nor the installed version: not touching anything'
  Out-Result @{ ok = $false; step = 'target_changed' } 20
}
if ($m.mirror_existed) {
  if ($mirrorNow -eq $m.mirror_sha256_after) { $mirrorAction = 'restore' }
  elseif ($mirrorNow -eq $m.mirror_sha256_before) { $mirrorAction = 'none' }
  else { $mirrorAction = 'conflict' }
} else {
  if ($null -eq $mirrorNow) { $mirrorAction = 'none' }
  elseif ($mirrorNow -eq $m.mirror_sha256_after) { $mirrorAction = 'remove' }
  else { $mirrorAction = 'conflict' }
}
if ($mirrorAction -eq 'conflict') {
  Write-Output "$mirrorName is neither the original nor the installed version: not touching anything"
  Out-Result @{ ok = $false; step = 'mirror_changed' } 21
}
if ($targetAction -eq 'none' -and $mirrorAction -eq 'none') { Out-Result @{ ok = $true; already = $true; state = [string]$m.state } 0 }

# 3. act: statusline first
if ($targetAction -eq 'restore') {
  $restore = New-Name 'statusline-command.js.restore'
  Copy-Item -LiteralPath $origCopy -Destination $restore
  [System.IO.File]::Replace($restore, $target, (New-Name 'statusline-command.js.rolledback'))
}
if ($mirrorAction -eq 'restore') {
  $restoreM = New-Name "$mirrorName.restore"
  Copy-Item -LiteralPath $mirrorOrig -Destination $restoreM
  [System.IO.File]::Replace($restoreM, $mirrorDst, (New-Name "$mirrorName.rolledback"))
} elseif ($mirrorAction -eq 'remove') {
  [System.IO.File]::Move($mirrorDst, (New-Name "$mirrorName.removed"))
}

$okTarget = (Get-ShaOrNull $target) -eq $m.target_sha256_before
$okMirror = if ($m.mirror_existed) { (Get-ShaOrNull $mirrorDst) -eq $m.mirror_sha256_before } else { -not (Test-Path -LiteralPath $mirrorDst) }
if (-not ($okTarget -and $okMirror)) { Out-Result @{ ok = $false; step = 'verify' } 23 }

$removedData = $false
if ($RemoveUsageData -and $DeckDir) {
  $data = Join-Path $DeckDir 'claude-usage.json'
  if (Test-Path -LiteralPath $data -PathType Leaf) { Remove-Item -LiteralPath $data; $removedData = $true }
}
$previousState = [string]$m.state
$m | Add-Member -NotePropertyName state -NotePropertyValue 'rolled_back' -Force
$m | Add-Member -NotePropertyName rolled_back_at -NotePropertyValue (Get-Date).ToString('o') -Force
Write-Manifest $m
Write-Output "rolled back (statusline: $targetAction, mirror module: $mirrorAction, previous state: $previousState)"
Out-Result @{ ok = $true; already = $false; previous_state = $previousState; statusline = $targetAction; mirror = $mirrorAction; removed_usage_data = $removedData } 0
