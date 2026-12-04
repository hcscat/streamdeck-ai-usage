<#
.SYNOPSIS
  Part B-1: installs the AI Status Deck usage mirror into Claude Code's statusLine, atomically.
  Dry run by default (the stage folder with backups, patched copy, diff and manifest IS created;
  only the two target files are left untouched); -Apply performs the replacement.

.DESCRIPTION
  Steps (any failure before step 9 leaves both target files untouched):
    0. target exists, no junction/symlink in .claude or the targets, full SHA-256 == -ExpectedSha256
    1. unique stage folder <ClaudeDir>\.ai-status-deck-stage-<time>-<guid> (same volume as the target)
    2. backups of statusline-command.js and of an existing mirror module (or "did not exist")
    3. patch.mjs writes the patched copy into the stage (exit code must be 0)
    4. git diff --no-index must exit 1 (differences); 0 or >= 2 stops. Only added lines, and exactly
       as many as the committed .patch file has
    5. node --check on the patched copy
    6. the mirror module copy in the stage must hash like the repository file
    7. the target is hashed again (unchanged since step 0)
    8. manifest.json (state "planned") with the expected before/after SHA-256 of BOTH files
    -Apply only:
    9. manifest state "applying" written atomically BEFORE anything is replaced; both targets are
       re-checked against the "before" hashes
   10. mirror module first, then statusline-command.js, each by an atomic same-volume replace
       ([IO.File]::Replace / Move); hashes verified
   11. manifest state "applied" written atomically
  A run that stops in 10 or 11 leaves state "applying"; rollback-claude-mirror.ps1 then compares the
  files on disk with the manifest hashes and undoes whatever part was done.

  Output: human-readable lines, then one line "RESULT {json}".
  Exit codes: 0 ok, 10 precondition / hash mismatch, 11 backup or patch failed, 12 diff exit not 1,
  13 diff shape unexpected, 14 syntax or module copy failed, 15 a target changed during the run,
  16 replacement or its verification failed (state "applying"), 17 final manifest not written
  (state "applying").
  -SimulateFailure (tests only): 'statusline_replace' or 'final_manifest' makes that step fail.
#>
[CmdletBinding()]
param(
  [string]$ClaudeDir = $(if ($env:USERPROFILE) { Join-Path $env:USERPROFILE '.claude' } else { '' }),
  [Parameter(Mandatory = $true)][string]$ExpectedSha256,
  [switch]$Apply,
  [string]$Node = 'node',
  [string]$Git = 'git',
  [ValidateSet('', 'statusline_replace', 'final_manifest')][string]$SimulateFailure = ''
)
$ErrorActionPreference = 'Stop'

$repo = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$patchJs = Join-Path $repo 'integrations\claude-statusline\patch.mjs'
$patchFile = Join-Path $repo 'integrations\claude-statusline\statusline-command.patch'
$mirrorName = 'ai-status-deck-usage-mirror.mjs'
$mirrorSrc = Join-Path $repo "integrations\claude-statusline\$mirrorName"
$target = Join-Path $ClaudeDir 'statusline-command.js'
$mirrorDst = Join-Path $ClaudeDir $mirrorName
$stage = $null

function Get-Sha([string]$P) { (Get-FileHash -LiteralPath $P -Algorithm SHA256).Hash }
function Get-ShaOrNull([string]$P) { if (Test-Path -LiteralPath $P -PathType Leaf) { Get-Sha $P } else { $null } }
function Out-Result([hashtable]$Result, [int]$Code) {
  if ($stage -and -not $Result.ContainsKey('stage')) { $Result.stage = $stage }
  Write-Output ('RESULT ' + (ConvertTo-Json $Result -Compress -Depth 5))
  exit $Code
}
function Test-Reparse([string]$P) {
  $full = [System.IO.Path]::GetFullPath($P).TrimEnd('\')
  $cur = $full.Substring(0, 3)
  foreach ($part in $full.Substring(3).Split('\')) {
    $cur = Join-Path $cur $part
    if (-not (Test-Path -LiteralPath $cur)) { return $false }
    if ((Get-Item -LiteralPath $cur -Force).Attributes -band [System.IO.FileAttributes]::ReparsePoint) { return $true }
  }
  return $false
}
# Atomic manifest write: temp file in the stage, then Replace (or Move when it does not exist yet).
function Write-Manifest($Manifest) {
  $path = Join-Path $stage 'manifest.json'
  $tmp = Join-Path $stage ('manifest.' + [guid]::NewGuid().ToString('N').Substring(0, 8) + '.tmp')
  [System.IO.File]::WriteAllText($tmp, (ConvertTo-Json $Manifest -Depth 5), (New-Object System.Text.UTF8Encoding $false))
  if (Test-Path -LiteralPath $path) { [System.IO.File]::Replace($tmp, $path, [System.Management.Automation.Language.NullString]::Value) } else { [System.IO.File]::Move($tmp, $path) }
}

# 0. preconditions
if ([string]::IsNullOrWhiteSpace($ClaudeDir) -or $ClaudeDir -match '^[\\/]{2}' -or $ClaudeDir -notmatch '^[A-Za-z]:[\\/]') { Out-Result @{ ok = $false; step = 'unsafe_path' } 10 }
if (-not (Test-Path -LiteralPath $target -PathType Leaf)) { Out-Result @{ ok = $false; step = 'target_missing' } 10 }
if ((Test-Reparse $target) -or ((Test-Path -LiteralPath $mirrorDst) -and (Test-Reparse $mirrorDst))) { Out-Result @{ ok = $false; step = 'reparse_point' } 10 }
$before = Get-Sha $target
if ($before -ne $ExpectedSha256.ToUpperInvariant()) {
  Write-Output 'statusline-command.js is not the reviewed version: regenerate and review the diff first'
  Out-Result @{ ok = $false; step = 'hash'; actual_sha256 = $before } 10
}

# 1. unique stage on the same volume
$stage = Join-Path $ClaudeDir ('.ai-status-deck-stage-' + (Get-Date -Format 'yyyyMMdd-HHmmss') + '-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
New-Item -ItemType Directory -Path $stage | Out-Null
Write-Output "stage: $stage"

# 2. backups
$origCopy = Join-Path $stage 'statusline-command.js.orig'
Copy-Item -LiteralPath $target -Destination $origCopy
if ((Get-Sha $origCopy) -ne $before) { Out-Result @{ ok = $false; step = 'backup' } 11 }
$mirrorExisted = Test-Path -LiteralPath $mirrorDst -PathType Leaf
$mirrorBefore = $null
if ($mirrorExisted) {
  $mirrorOrig = Join-Path $stage "$mirrorName.orig"
  Copy-Item -LiteralPath $mirrorDst -Destination $mirrorOrig
  $mirrorBefore = Get-Sha $mirrorDst
  if ((Get-Sha $mirrorOrig) -ne $mirrorBefore) { Out-Result @{ ok = $false; step = 'backup_mirror' } 11 }
}

# 3. patched copy (patch.mjs refuses same path / existing output, never edits in place)
$patched = Join-Path $stage 'statusline-command.patched.js'
& $Node $patchJs $origCopy $patched | Out-Null
$patchExit = $LASTEXITCODE
if ($patchExit -ne 0) { Out-Result @{ ok = $false; step = 'patch'; patch_exit = $patchExit } 11 }

# 4. diff must exist (exit 1) and only add the expected number of lines
$diff = @(& $Git -c core.autocrlf=false -c core.safecrlf=false diff --no-index --no-color -- $origCopy $patched)
$diffExit = $LASTEXITCODE
Set-Content -LiteralPath (Join-Path $stage 'change.diff') -Value $diff -Encoding UTF8
if ($diffExit -ne 1) { Out-Result @{ ok = $false; step = 'diff'; diff_exit = $diffExit } 12 }
$added = @($diff | Where-Object { $_ -like '+*' -and $_ -notlike '+++*' }).Count
$removed = @($diff | Where-Object { $_ -like '-*' -and $_ -notlike '---*' }).Count
$expected = @(Get-Content -LiteralPath $patchFile -Encoding UTF8 | Where-Object { $_ -like '+*' -and $_ -notlike '+++*' }).Count
$diff | Where-Object { $_ -like '+*' -or $_ -like '-*' -or $_ -like '@@*' } | ForEach-Object { Write-Output "  $_" }
if ($removed -ne 0 -or $added -ne $expected) { Out-Result @{ ok = $false; step = 'diff_shape'; added_lines = $added; removed_lines = $removed; expected_added = $expected } 13 }

# 5. syntax
& $Node --check $patched
$nodeCheck = $LASTEXITCODE
if ($nodeCheck -ne 0) { Out-Result @{ ok = $false; step = 'node_check'; node_check = $nodeCheck } 14 }

# 6. mirror module staged
$mirrorNew = Join-Path $stage "$mirrorName.new"
Copy-Item -LiteralPath $mirrorSrc -Destination $mirrorNew
$mirrorAfter = Get-Sha $mirrorNew
$pinned = [regex]::Match((Get-Content -LiteralPath $patched -Raw -Encoding UTF8), "(?m)^const DECK_MIRROR_SHA256 = '([0-9a-f]{64})';")
if (-not $pinned.Success -or $mirrorAfter -ne $pinned.Groups[1].Value -or $mirrorAfter -ne (Get-Sha $mirrorSrc)) {
  Out-Result @{ ok = $false; step = 'mirror_copy' } 14
}

# 7. target unchanged since step 0
if ((Get-Sha $target) -ne $before) { Out-Result @{ ok = $false; step = 'target_changed' } 15 }

# 8. manifest with the expected hashes of both files
$after = Get-Sha $patched
$manifest = [ordered]@{
  state                = 'planned'
  created_at           = (Get-Date).ToString('o')
  target_sha256_before = $before
  target_sha256_after  = $after
  mirror_name          = $mirrorName
  mirror_existed       = $mirrorExisted
  mirror_sha256_before = $mirrorBefore
  mirror_sha256_after  = $mirrorAfter
  diff_exit            = $diffExit
  added_lines          = $added
  removed_lines        = $removed
}
Write-Manifest $manifest

$summary = @{ ok = $true; applied = $false; diff_exit = $diffExit; added_lines = $added; removed_lines = $removed; node_check = $nodeCheck }
if (-not $Apply) {
  Write-Output 'dry run: stage folder written (backups, patched copy, diff, manifest); nothing replaced. Add -Apply after reviewing the diff above.'
  Out-Result $summary 0
}

# 9. record "applying" before touching anything, then re-check both targets
$manifest.state = 'applying'
$manifest.applying_at = (Get-Date).ToString('o')
Write-Manifest $manifest
if ((Get-Sha $target) -ne $before -or (Get-ShaOrNull $mirrorDst) -ne $mirrorBefore) { Out-Result @{ ok = $false; step = 'target_changed_before_replace' } 15 }

# 10. atomic same-volume replacement: mirror module first (inactive until the statusline calls it)
try {
  if ($mirrorExisted) { [System.IO.File]::Replace($mirrorNew, $mirrorDst, (Join-Path $stage "$mirrorName.replaced")) }
  else { [System.IO.File]::Move($mirrorNew, $mirrorDst) }
} catch {
  Write-Output "mirror module replacement failed; run rollback-claude-mirror.ps1 -Stage `"$stage`""
  Out-Result @{ ok = $false; step = 'mirror_replace' } 16
}
try {
  if ($SimulateFailure -eq 'statusline_replace') { throw 'simulated statusline replacement failure' }
  [System.IO.File]::Replace($patched, $target, (Join-Path $stage 'statusline-command.js.replaced'))
} catch {
  Write-Output "statusline replacement failed after the mirror module was installed; run rollback-claude-mirror.ps1 -Stage `"$stage`""
  Out-Result @{ ok = $false; step = 'statusline_replace' } 16
}
if ((Get-Sha $target) -ne $after -or (Get-Sha $mirrorDst) -ne $mirrorAfter) { Out-Result @{ ok = $false; step = 'verify' } 16 }

# 11. final state
try {
  if ($SimulateFailure -eq 'final_manifest') { throw 'simulated manifest write failure' }
  $manifest.state = 'applied'
  $manifest.applied_at = (Get-Date).ToString('o')
  Write-Manifest $manifest
} catch {
  Write-Output "files replaced but the final manifest was not written; rollback-claude-mirror.ps1 -Stage `"$stage`" still works from the hashes"
  Out-Result @{ ok = $false; step = 'final_manifest' } 17
}
Write-Output "applied. rollback: tools\partb\rollback-claude-mirror.ps1 -Stage `"$stage`""
$summary.applied = $true
Out-Result $summary 0
