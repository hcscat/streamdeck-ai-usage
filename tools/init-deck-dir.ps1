<#
.SYNOPSIS
  Checks (default), creates and hardens (-Apply) or undoes (-Rollback) the AI Status Deck output folder.

.DESCRIPTION
  Optional (advanced) step. In the zero-config install the Orca bridge creates %LOCALAPPDATA%\AIStatusDeck
  itself (only that last folder, below a trusted existing parent; core ensureTrustedDir). This script
  additionally hardens the folder's owner and DACL and records the change. The Claude statusline mirror
  never creates the folder. This is also the operating root that the Stream Deck plugin and the mirror
  check (PLAN 6.1/6.2).

  Rules:
    - local FIXED drive path only (no UNC, no device path, no mapped network or removable drive)
    - no junction/symlink in any existing component of the path
    - an existing folder is kept as it is: its files are never deleted; every child must not be a
      reparse point and must be owned by the current user, SYSTEM or Administrators; the old ACL
      (SDDL) is saved in the install record before it is changed
    - -Apply: owner = current user; DACL protected from inheritance with exactly three allow entries:
      current user, SYSTEM, Administrators (FullControl, inherited by children)
    - -Apply writes an install record (JSON) to -RecordDir (default %TEMP%): path, created, sddl_before
    - -Rollback -RecordFile <record>: a folder this run created is removed only if it holds nothing but
      the deck's own files (state.json, claude-usage.json, their temp files); otherwise it is kept
      (exit 36). An existing folder gets its saved ACL back; its files are never touched.

  Output: human-readable lines, then one line "RESULT {json}".
  Exit codes: 0 ok, 30 unsafe path / not a local fixed drive, 31 reparse point (path or child),
  32 parent missing / not a folder, 33 check mode found an unsafe DACL, 34 hardening did not verify,
  35 a child is owned by someone else, 36 rollback found foreign files in a created folder,
  37 bad install record.

.EXAMPLE
  powershell -NoProfile -ExecutionPolicy Bypass -File tools\init-deck-dir.ps1                       # check only
  powershell -NoProfile -ExecutionPolicy Bypass -File tools\init-deck-dir.ps1 -Apply                # create + harden
  powershell -NoProfile -ExecutionPolicy Bypass -File tools\init-deck-dir.ps1 -Rollback -RecordFile <record.json>
#>
[CmdletBinding()]
param(
  [string]$Path = $(if ($env:LOCALAPPDATA) { Join-Path $env:LOCALAPPDATA 'AIStatusDeck' } else { '' }),
  [switch]$Apply,
  [string]$RecordDir = $env:TEMP,
  [switch]$Rollback,
  [string]$RecordFile = '',
  [switch]$PrepareRoots,
  [string]$ClaudeDir = $(if ($env:USERPROFILE) { Join-Path $env:USERPROFILE '.claude' } else { '' }),
  [string]$CodexDir = $(if ($env:CODEX_HOME) { $env:CODEX_HOME } elseif ($env:USERPROFILE) { Join-Path $env:USERPROFILE '.codex' } else { '' }),
  [string]$GeminiDir = $(if ($env:AGY_USAGE_MIRROR_DIR) { $env:AGY_USAGE_MIRROR_DIR } elseif ($env:USERPROFILE) { Join-Path $env:USERPROFILE '.gemini\antigravity-cli\quota-mirror' } else { '' })
)
$ErrorActionPreference = 'Stop'

function Out-Result([hashtable]$Result, [int]$Code) {
  Write-Output ('RESULT ' + (ConvertTo-Json $Result -Compress -Depth 5))
  exit $Code
}

$me = [System.Security.Principal.WindowsIdentity]::GetCurrent().User
$system = New-Object System.Security.Principal.SecurityIdentifier 'S-1-5-18'
$admins = New-Object System.Security.Principal.SecurityIdentifier 'S-1-5-32-544'
$allowed = @($me.Value, $system.Value, $admins.Value)
$writeRights = [int64]([System.Security.AccessControl.FileSystemRights]'WriteData, AppendData, WriteExtendedAttributes, WriteAttributes, Delete, DeleteSubdirectoriesAndFiles, ChangePermissions, TakeOwnership')
$writeMask = $writeRights -bor 0x10000000 -bor 0x40000000  # + GENERIC_ALL, GENERIC_WRITE
$ownFiles = '^(state\.json|claude-usage\.json|\.(state|claude-usage)\.json\.\d+\.[a-z0-9]+\.tmp)$'
$sections = [System.Security.AccessControl.AccessControlSections]::Access

# ---------- rollback ----------
if ($PrepareRoots -and ($Apply -or $Rollback)) { Out-Result @{ ok = $false; code = 'conflicting_modes' } 37 }
if ($Rollback) {
  if (-not $RecordFile -or -not (Test-Path -LiteralPath $RecordFile -PathType Leaf)) { Out-Result @{ ok = $false; code = 'no_record' } 37 }
  $rec = Get-Content -LiteralPath $RecordFile -Raw -Encoding UTF8 | ConvertFrom-Json
  $dir = [string]$rec.path
  if (-not $dir -or $dir -match '^[\\/]{2}' -or $dir -notmatch '^[A-Za-z]:[\\/]') { Out-Result @{ ok = $false; code = 'bad_record' } 37 }
  if (-not (Test-Path -LiteralPath $dir)) { Out-Result @{ ok = $true; removed = $false; acl_restored = $false; note = 'folder already gone' } 0 }
  $item = Get-Item -LiteralPath $dir -Force
  if ($item.Attributes -band [System.IO.FileAttributes]::ReparsePoint) { Out-Result @{ ok = $false; code = 'reparse_point' } 31 }
  if ($rec.created) {
    $children = @(Get-ChildItem -LiteralPath $dir -Force)
    $foreign = @($children | Where-Object { $_.PSIsContainer -or ($_.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -or $_.Name -notmatch $ownFiles })
    if ($foreign.Count -gt 0) {
      Write-Output ("rollback: kept the folder, it holds {0} item(s) that are not the deck's own files" -f $foreign.Count)
      Out-Result @{ ok = $false; code = 'foreign_files'; removed = $false } 36
    }
    foreach ($c in $children) { Remove-Item -LiteralPath $c.FullName -Force }
    Remove-Item -LiteralPath $dir -Force
    Write-Output 'rollback: removed the folder this install created'
    Out-Result @{ ok = $true; removed = $true; acl_restored = $false } 0
  }
  if (-not $rec.sddl_before) { Out-Result @{ ok = $false; code = 'no_saved_acl' } 37 }
  $sec = New-Object System.Security.AccessControl.DirectorySecurity
  $sec.SetSecurityDescriptorSddlForm([string]$rec.sddl_before, [System.Security.AccessControl.AccessControlSections]::Access)
  $item.SetAccessControl($sec)
  $now = $item.GetAccessControl().GetSecurityDescriptorSddlForm([System.Security.AccessControl.AccessControlSections]::Access)
  $want = (New-Object System.Security.AccessControl.DirectorySecurity)
  $want.SetSecurityDescriptorSddlForm([string]$rec.sddl_before, [System.Security.AccessControl.AccessControlSections]::Access)
  $restored = ($now -eq $want.GetSecurityDescriptorSddlForm([System.Security.AccessControl.AccessControlSections]::Access))
  Write-Output "rollback: previous ACL restored=$restored, files untouched"
  Out-Result @{ ok = $restored; removed = $false; acl_restored = $restored } $(if ($restored) { 0 } else { 34 })
}

# ---------- 1. lexical, before touching the file system (no SMB traffic for \\server\share) ----------
if ([string]::IsNullOrWhiteSpace($Path) -or $Path -match '^[\\/]{2}' -or $Path -notmatch '^[A-Za-z]:[\\/]') {
  Out-Result @{ ok = $false; code = 'unsafe_path' } 30
}
$full = [System.IO.Path]::GetFullPath($Path).TrimEnd('\')
$driveRoot = $full.Substring(0, 3)
$drive = New-Object System.IO.DriveInfo $driveRoot
if ($drive.DriveType -ne [System.IO.DriveType]::Fixed) { Out-Result @{ ok = $false; code = 'not_local_fixed_drive' } 30 }

# ---------- 2. every existing component: no reparse point; all but the last must exist ----------
$parts = $full.Substring(3).Split('\')
$cur = $driveRoot
$exists = $false
for ($i = 0; $i -lt $parts.Length; $i++) {
  $cur = Join-Path $cur $parts[$i]
  if (-not (Test-Path -LiteralPath $cur)) {
    if ($i -lt $parts.Length - 1) { Out-Result @{ ok = $false; code = 'parent_missing' } 32 }
    break
  }
  $item = Get-Item -LiteralPath $cur -Force
  if ($item.Attributes -band [System.IO.FileAttributes]::ReparsePoint) { Out-Result @{ ok = $false; code = 'reparse_point' } 31 }
  if ($i -eq $parts.Length - 1) {
    if (-not $item.PSIsContainer) { Out-Result @{ ok = $false; code = 'not_dir' } 32 }
    $exists = $true
  }
}

function Get-ExtraWriters($Acl, [bool]$IncludeInherited = $true) {
  $extra = @()
  foreach ($rule in $Acl.GetAccessRules($true, $IncludeInherited, [System.Security.Principal.SecurityIdentifier])) {
    if ($rule.AccessControlType -ne [System.Security.AccessControl.AccessControlType]::Allow) { continue }
    if (([int64]$rule.FileSystemRights -band $writeMask) -eq 0) { continue }
    if ($allowed -notcontains $rule.IdentityReference.Value) { $extra += $rule.IdentityReference.Value }
  }
  $extra | Select-Object -Unique
}

function Get-Report([string]$Dir) {
  $acl = (Get-Item -LiteralPath $Dir -Force).GetAccessControl()
  $owner = $acl.GetOwner([System.Security.Principal.SecurityIdentifier]).Value
  return @{
    owner_ok              = ($owner -eq $me.Value)
    extra_writers         = @(Get-ExtraWriters $acl)
    inheritance_protected = [bool]$acl.AreAccessRulesProtected
  }
}

# Children of an existing folder: never deleted; no reparse point; owned by us/SYSTEM/Administrators.
function Test-Children([string]$Dir) {
  foreach ($c in @(Get-ChildItem -LiteralPath $Dir -Force)) {
    if ($c.Attributes -band [System.IO.FileAttributes]::ReparsePoint) { return 'reparse_point_child' }
    $acl = $c.GetAccessControl()
    $owner = $acl.GetOwner([System.Security.Principal.SecurityIdentifier]).Value
    if ($allowed -notcontains $owner) { return 'foreign_owner_child' }
    if ($c.Name -match $ownFiles -and @(Get-ExtraWriters $acl $false).Count -gt 0) { return 'foreign_writer_child' }
  }
  return $null
}

# Return a mount-manager volume path, never the drive-letter alias used during preflight.
function Get-PinnedRoot([string]$Candidate, [bool]$Optional) {
  if (-not $Candidate -and $Optional) { return $null }
  if ($Candidate -notmatch '^[A-Za-z]:[\\/]' -or $Candidate.Substring(3) -match '(?:^|[\\/])(?:\.{1,2})(?:[\\/]|$)|[:"*?<>|\x00-\x1f]') {
    throw 'unsafe_root'
  }
  $resolved = [IO.Path]::GetFullPath($Candidate).TrimEnd('\')
  if ($resolved.Length -le 3) { throw 'unsafe_root' }
  $drivePath = $resolved.Substring(0, 3)
  if ((New-Object IO.DriveInfo $drivePath).DriveType -ne [IO.DriveType]::Fixed) { throw 'not_local_fixed_drive' }
  $letter = $resolved.Substring(0, 1)
  $volume = @(Get-Volume -DriveLetter $letter | Where-Object { $_.DriveType -eq 'Fixed' })
  if ($volume.Count -ne 1 -or $volume[0].Path -notmatch '^\\\\\?\\Volume\{[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\}\\$') {
    throw 'volume_identity_unavailable'
  }
  $parent = $drivePath
  foreach ($segment in $resolved.Substring(3).Split('\')) {
    if ($segment -match '[ .]$|^(?:CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³])(?:\.|$)') { throw 'unsafe_root' }
    $parent = Join-Path $parent $segment
    if (-not (Test-Path -LiteralPath $parent)) {
      if ($Optional) { return $null }
      throw 'missing_root'
    }
    $item = Get-Item -LiteralPath $parent -Force
    if (-not $item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'unsafe_root' }
  }
  $rootAcl = (Get-Item -LiteralPath $resolved -Force).GetAccessControl()
  if ($allowed -notcontains $rootAcl.GetOwner([System.Security.Principal.SecurityIdentifier]).Value -or @(Get-ExtraWriters $rootAcl).Count) {
    throw 'unsafe_root_acl'
  }
  return $volume[0].Path + $resolved.Substring(3)
}

if ($exists) {
  if (-not (Get-Report $full).owner_ok) { Out-Result @{ ok = $false; code = 'foreign_owner' } 33 }
  $childProblem = Test-Children $full
  if ($childProblem -eq 'reparse_point_child') { Out-Result @{ ok = $false; code = $childProblem } 31 }
  if ($childProblem) { Out-Result @{ ok = $false; code = $childProblem } 35 }
}

if ($PrepareRoots) {
  if ($Apply -or -not $exists) { Out-Result @{ ok = $false; code = 'initialize_deck_first' } 33 }
  $deckReport = Get-Report $full
  if (-not $deckReport.inheritance_protected -or $deckReport.extra_writers.Count -gt 0) {
    Out-Result @{ ok = $false; code = 'unsafe_deck_acl' } 33
  }
  try {
    $configuration = @{
      schema = 1
      deck = Get-PinnedRoot $full $false
      claude = Get-PinnedRoot $ClaudeDir $true
      codex = Get-PinnedRoot $CodexDir $true
      gemini = Get-PinnedRoot $GeminiDir $true
    }
  } catch {
    $known = @('unsafe_root', 'not_local_fixed_drive', 'volume_identity_unavailable', 'missing_root', 'unsafe_root_acl')
    $reason = if ($known -contains $_.Exception.Message) { $_.Exception.Message } else { 'preflight_io' }
    Out-Result @{ ok = $false; code = 'root_preflight_failed'; reason = $reason } 30
  }
  Out-Result @{ ok = $true; configuration = $configuration } 0
}

if (-not $Apply) {
  if (-not $exists) {
    Write-Output "check: $full does not exist yet (run with -Apply to create it)"
    Out-Result @{ ok = $true; exists = $false; would_create = $true } 0
  }
  $r = Get-Report $full
  $ok = $r.owner_ok -and $r.extra_writers.Count -eq 0
  Write-Output ("check: owner_ok={0} extra_writers={1} protected={2}" -f $r.owner_ok, ($r.extra_writers -join ','), $r.inheritance_protected)
  $r.ok = $ok; $r.exists = $true
  Out-Result $r $(if ($ok) { 0 } else { 33 })
}

# ---------- -Apply ----------
$sddlBefore = $null
if ($exists) {
  $sddlBefore = (Get-Item -LiteralPath $full -Force).GetAccessControl().GetSecurityDescriptorSddlForm($sections)
  $created = $false
} else {
  New-Item -ItemType Directory -Path $full | Out-Null
  $created = $true
}
# Re-check the folder itself (it must not have been swapped for a junction meanwhile).
if ((Get-Item -LiteralPath $full -Force).Attributes -band [System.IO.FileAttributes]::ReparsePoint) { Out-Result @{ ok = $false; code = 'reparse_point' } 31 }

# Install record first, so a failure below can still be undone.
if (-not $RecordDir -or -not (Test-Path -LiteralPath $RecordDir -PathType Container)) { Out-Result @{ ok = $false; code = 'no_record_dir' } 37 }
$record = Join-Path $RecordDir ('ai-status-deck-init-' + (Get-Date -Format 'yyyyMMdd-HHmmss') + '-' + [guid]::NewGuid().ToString('N').Substring(0, 8) + '.json')
$recordData = [ordered]@{ path = $full; created = $created; sddl_before = $sddlBefore; applied_at = (Get-Date).ToString('o') }
[System.IO.File]::WriteAllText($record, (ConvertTo-Json $recordData -Depth 5), (New-Object System.Text.UTF8Encoding $false))

$acl = New-Object System.Security.AccessControl.DirectorySecurity
$currentOwner = (Get-Item -LiteralPath $full -Force).GetAccessControl().GetOwner([System.Security.Principal.SecurityIdentifier]).Value
if ($currentOwner -ne $me.Value) { Out-Result @{ ok = $false; code = 'foreign_owner' } 33 }
$acl.SetAccessRuleProtection($true, $false)
$inherit = [System.Security.AccessControl.InheritanceFlags]'ContainerInherit, ObjectInherit'
$prop = [System.Security.AccessControl.PropagationFlags]::None
foreach ($sid in @($me, $system, $admins)) {
  $acl.AddAccessRule((New-Object System.Security.AccessControl.FileSystemAccessRule($sid, [System.Security.AccessControl.FileSystemRights]::FullControl, $inherit, $prop, [System.Security.AccessControl.AccessControlType]::Allow)))
}
try {
  (Get-Item -LiteralPath $full -Force).SetAccessControl($acl)
} catch {
  Write-Output 'apply: could not set the DACL'
  $r = Get-Report $full
  $r.ok = $false; $r.exists = $true; $r.code = 'set_acl_failed'; $r.record = $record; $r.created = $created
  Out-Result $r 34
}

$r = Get-Report $full
$ok = $r.owner_ok -and $r.extra_writers.Count -eq 0 -and $r.inheritance_protected
Write-Output ("apply: created={0} owner_ok={1} extra_writers={2} protected={3} record={4}" -f $created, $r.owner_ok, ($r.extra_writers -join ','), $r.inheritance_protected, $record)
$r.ok = $ok; $r.exists = $true; $r.created = $created; $r.record = $record
Out-Result $r $(if ($ok) { 0 } else { 34 })
