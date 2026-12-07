<#
.SYNOPSIS
  Registers the verified AI_STATUS_DECK_LOCAL_ROOTS in the Windows user environment (dry run by default),
  -Apply stores it with a backup record first, -Rollback puts the previous value back.

.DESCRIPTION
  Stream Deck, Orca and Claude Code read their trusted roots only from AI_STATUS_DECK_LOCAL_ROOTS
  (core/atomic-file.mjs approvedLocalRoot). Storing it in the user environment lets them find it after a
  reboot without starting them from a prepared PowerShell.

  Source of the value:
    - user environment (default): always init-deck-dir.ps1 -PrepareRoots, which checks the fixed local
      volume, junctions, owner and ACL of every root (-Path/-ClaudeDir/-CodexDir/-GeminiDir pass through).
      A hand-written -Configuration is refused here (exit 40, direct_configuration_not_allowed), and so is
      a -Path other than %LOCALAPPDATA%\AIStatusDeck (exit 40, custom_deck_unsupported): the Orca bridge
      never receives this variable and always writes the default deck folder.
    - -StoreFile <json> (tests only): a mock store; -Configuration '<json>' is accepted only there.
  The value is checked again: schema 1, only deck/claude/codex/gemini, deck required, every root a local
  volume GUID path (\\?\Volume{GUID}\...) without relative, reserved or unsafe segments, compact JSON at
  most 8192 characters (the runtime limit).

  Record folder policy (Test-RecordDir), the same for -Apply (the -RecordDir) and -Rollback (the folder
  of -RecordFile): local fixed drive, not UNC, no reparse point in any segment, the folder owned by the
  current user/SYSTEM/Administrators without any other writer, and its parent owned by one of them and not
  granting anyone else the rights to replace the folder (delete child, change permissions, take ownership,
  full/generic all).

  Modes:
    (default)  dry run: prints what would change. Nothing is written. Values (paths) are never printed.
    -Apply     takes the store lock, checks the record folder, refuses a record over 16 KiB before writing
               anything (record_too_large), creates a NEW record file (store identity, previous value,
               SHA-256 of the new value), compares the current value again, stores the value, reads it back.
               The same value again changes nothing.
    -Rollback -RecordFile <record>
               opens the record once (FileShare.Read: it cannot be replaced, written or deleted while open)
               and checks, on that handle, its identity against the path, its owner/ACL and its size
               (<= 16 KiB), then reads it from the same handle. The schema and the store identity (user SID,
               or the mock file's normalized path hash) must match. Restores the previous value (or removes
               the variable) only while the stored value is still the one that install wrote.
  One -Apply/-Rollback per store at a time, across all sessions of the user: an exclusive lock file
  (FileShare.None, deleted on close) in the deck folder (user store, same folder policy) or next to the
  mock store. It is released in finally. A second run waits -LockTimeoutMs, then exits 46.

  Output: human-readable lines, then one line "RESULT {json}" on every exit, errors included.
  Exit codes: 0 ok, 40 bad or not allowed configuration, 41 init-deck-dir.ps1 -PrepareRoots failed,
  42 bad/untrusted/mismatched/too large record or unsafe record folder, 43 value changed (since apply, or
  during it), 44 read, record or write failure (RESULT names the record when one exists), 45 conflicting
  options, 46 busy or lock folder unsafe, 47 unexpected error.

.EXAMPLE
  powershell -NoProfile -ExecutionPolicy Bypass -File tools\deck-env.ps1                          # dry run
  powershell -NoProfile -ExecutionPolicy Bypass -File tools\deck-env.ps1 -Apply -RecordDir <folder>
  powershell -NoProfile -ExecutionPolicy Bypass -File tools\deck-env.ps1 -Rollback -RecordFile <record.json>
#>
[CmdletBinding()]
param(
  [string]$Configuration = '',
  [switch]$Apply,
  [switch]$Rollback,
  [string]$RecordDir = $env:TEMP,
  [string]$RecordFile = '',
  [string]$StoreFile = '',
  [string]$Path = '',
  [string]$ClaudeDir = '',
  [string]$CodexDir = '',
  [string]$GeminiDir = '',
  [int]$LockTimeoutMs = 10000,
  [ValidateSet('', 'read', 'record', 'reread', 'write', 'verify', 'change_before_write')]
  [string]$SimulateFailure = ''
)
$ErrorActionPreference = 'Stop'
$Name = 'AI_STATUS_DECK_LOCAL_ROOTS'
$Roles = @('deck', 'claude', 'codex', 'gemini')
$RecordKeys = @('kind', 'schema', 'name', 'store', 'store_id', 'previous_set', 'previous_value', 'new_sha256', 'applied_at')
$RecordMaxBytes = 16384
$LockName = '.deck-env.lock'

function Out-Result([hashtable]$Result, [int]$Code) {
  Write-Output ('RESULT ' + (ConvertTo-Json $Result -Compress -Depth 5))
  exit $Code  # runs the enclosing finally blocks (lock release)
}

function Get-Sha256([string]$Text) {
  $sha = [System.Security.Cryptography.SHA256]::Create()
  try { return ([BitConverter]::ToString($sha.ComputeHash([System.Text.Encoding]::UTF8.GetBytes($Text)))).Replace('-', '') } finally { $sha.Dispose() }
}

# ---------- options that never reach the store ----------
if ($Apply -and $Rollback) { Out-Result @{ ok = $false; code = 'conflicting_modes' } 45 }
if ($SimulateFailure -and -not $StoreFile) { Out-Result @{ ok = $false; code = 'simulation_needs_store_file' } 45 }
if ($Configuration -and -not $StoreFile) {
  Write-Output 'the user environment only takes roots verified by init-deck-dir.ps1 -PrepareRoots (omit -Configuration)'
  Out-Result @{ ok = $false; code = 'direct_configuration_not_allowed' } 40
}
# The Orca bridge never receives AI_STATUS_DECK_LOCAL_ROOTS (plugin host env allowlist) and always writes
# %LOCALAPPDATA%\AIStatusDeck, and the readers refuse an explicit deck elsewhere (deck_not_default), so the
# user environment only takes the default deck folder. A custom -Path stays possible for mock stores.
if ($Path -and -not $StoreFile) {
  $localAppData = [Environment]::GetFolderPath([Environment+SpecialFolder]::LocalApplicationData)
  $defaultDeck = if ($localAppData) { [System.IO.Path]::GetFullPath((Join-Path $localAppData 'AIStatusDeck')).TrimEnd('\') } else { '' }
  try { $wantedDeck = [System.IO.Path]::GetFullPath($Path).TrimEnd('\') } catch { $wantedDeck = '' }
  if (-not $defaultDeck -or -not [string]::Equals($wantedDeck, $defaultDeck, [System.StringComparison]::OrdinalIgnoreCase)) {
    Write-Output 'the Orca bridge always writes %LOCALAPPDATA%\AIStatusDeck: a custom deck folder is not supported in the user environment (omit -Path)'
    Out-Result @{ ok = $false; code = 'custom_deck_unsupported' } 40
  }
}

$me = [System.Security.Principal.WindowsIdentity]::GetCurrent().User
$allowed = @($me.Value, 'S-1-5-18', 'S-1-5-32-544')
$writeRights = [int64]([System.Security.AccessControl.FileSystemRights]'WriteData, AppendData, WriteExtendedAttributes, WriteAttributes, Delete, DeleteSubdirectoriesAndFiles, ChangePermissions, TakeOwnership')
$writeMask = $writeRights -bor 0x10000000 -bor 0x40000000  # + GENERIC_ALL, GENERIC_WRITE
# Rights on a parent folder that let someone remove or re-permission a child folder and put another in its place.
$replaceMask = [int64]([System.Security.AccessControl.FileSystemRights]'DeleteSubdirectoriesAndFiles, ChangePermissions, TakeOwnership') -bor 0x10000000

function Get-ForeignAces($Acl, [int64]$Mask) {
  $extra = @()
  foreach ($rule in $Acl.GetAccessRules($true, $true, [System.Security.Principal.SecurityIdentifier])) {
    if ($rule.AccessControlType -ne [System.Security.AccessControl.AccessControlType]::Allow) { continue }
    if (([int64]$rule.FileSystemRights -band $Mask) -eq 0) { continue }
    if ($allowed -notcontains $rule.IdentityReference.Value) { $extra += $rule.IdentityReference.Value }
  }
  $extra | Select-Object -Unique
}
function Test-AclOwnedByUs($Acl) {
  return ($allowed -contains $Acl.GetOwner([System.Security.Principal.SecurityIdentifier]).Value) -and (@(Get-ForeignAces $Acl $writeMask).Count -eq 0)
}

# Same policy for the -Apply record folder, the folder of a -Rollback record and the user-store lock folder.
function Test-RecordDir([string]$Dir) {
  if (-not $Dir -or $Dir -match '^[\\/]{2}' -or $Dir -notmatch '^[A-Za-z]:[\\/]') { return 'not_local_path' }
  $full = [System.IO.Path]::GetFullPath($Dir).TrimEnd('\')
  if ($full.Length -le 3) { return 'drive_root' }
  if ((New-Object System.IO.DriveInfo $full.Substring(0, 3)).DriveType -ne [System.IO.DriveType]::Fixed) { return 'not_local_fixed_drive' }
  $cur = $full.Substring(0, 3)
  foreach ($part in $full.Substring(3).Split('\')) {
    $cur = Join-Path $cur $part
    $item = Get-Item -LiteralPath $cur -Force -ErrorAction SilentlyContinue
    if (-not $item) { return 'missing' }
    if ($item.Attributes -band [System.IO.FileAttributes]::ReparsePoint) { return 'reparse_point' }
    if (-not $item.PSIsContainer) { return 'missing' }
  }
  if (-not (Test-AclOwnedByUs $item.GetAccessControl())) { return 'foreign_owner_or_writer' }
  $parentAcl = (Get-Item -LiteralPath (Split-Path -Parent $full) -Force).GetAccessControl()
  if ($allowed -notcontains $parentAcl.GetOwner([System.Security.Principal.SecurityIdentifier]).Value) { return 'foreign_parent_owner' }
  if (@(Get-ForeignAces $parentAcl $replaceMask).Count -gt 0) { return 'foreign_parent_writer' }
  return $null
}

# File identity (volume serial + file index) of an open handle.
function Get-FileIdentity($Handle) {
  if (-not ('AIStatusDeck.FileId' -as [type])) {
    Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;
namespace AIStatusDeck {
  public static class FileId {
    [StructLayout(LayoutKind.Sequential)]
    struct Info {
      public uint Attributes;
      public System.Runtime.InteropServices.ComTypes.FILETIME Created, Accessed, Written;
      public uint Volume, SizeHigh, SizeLow, Links, IndexHigh, IndexLow;
    }
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool GetFileInformationByHandle(SafeFileHandle handle, out Info info);
    public static string Of(SafeFileHandle handle) {
      Info i;
      if (!GetFileInformationByHandle(handle, out i)) return null;
      return i.Volume.ToString("X8") + ":" + i.IndexHigh.ToString("X8") + i.IndexLow.ToString("X8");
    }
  }
}
'@
  }
  return [AIStatusDeck.FileId]::Of($Handle)
}

# ---------- store identity ----------
$storeKind = if ($StoreFile) { 'file' } else { 'user' }
$storeId = if ($StoreFile) { 'file:' + (Get-Sha256 ([System.IO.Path]::GetFullPath($StoreFile).ToLowerInvariant())) } else { 'user:' + $me.Value }

function Read-StoreFile {
  if (-not (Test-Path -LiteralPath $StoreFile -PathType Leaf)) { return @{} }
  $text = [System.IO.File]::ReadAllText($StoreFile)
  $map = @{}
  if ($text.Trim()) { foreach ($p in (ConvertFrom-Json $text).PSObject.Properties) { $map[$p.Name] = [string]$p.Value } }
  return $map
}
function Get-Stored {
  if ($StoreFile) { $m = Read-StoreFile; if ($m.ContainsKey($Name)) { return $m[$Name] } else { return $null } }
  return [Environment]::GetEnvironmentVariable($Name, [EnvironmentVariableTarget]::User)
}
function Write-StoreFile([hashtable]$Map) {
  $tmp = "$StoreFile.$PID.tmp"
  [System.IO.File]::WriteAllText($tmp, (ConvertTo-Json $Map -Compress -Depth 3), (New-Object System.Text.UTF8Encoding $false))
  Move-Item -LiteralPath $tmp -Destination $StoreFile -Force
}
function Set-Stored($Value) {  # untyped: a [string] parameter would turn $null into ""
  if ($StoreFile) {
    $m = Read-StoreFile
    if ($null -eq $Value) { $m.Remove($Name) } else { $m[$Name] = $Value }
    Write-StoreFile $m
    return
  }
  # User scope (HKCU\Environment); Windows broadcasts the change to programs started afterwards.
  [Environment]::SetEnvironmentVariable($Name, $Value, [EnvironmentVariableTarget]::User)
}
function Test-SameValue($A, $B) { if ($null -eq $A) { return $null -eq $B }; return ($null -ne $B) -and ($A -ceq $B) }

# ---------- one -Apply/-Rollback per store, across every session of the user ----------
function Get-UserLockDir {
  $localAppData = [Environment]::GetFolderPath([Environment+SpecialFolder]::LocalApplicationData)
  if ($localAppData) { Join-Path $localAppData 'AIStatusDeck' }
}

$script:lock = $null
function Enter-StoreLock {
  if ($StoreFile) { $lockPath = [System.IO.Path]::GetFullPath($StoreFile) + '.lock' }
  else {
    # The HKCU value belongs to the user, independently of the selected deck or process environment.
    $lockDir = Get-UserLockDir
    $problem = Test-RecordDir $lockDir
    if ($problem) { Out-Result @{ ok = $false; code = 'lock_unavailable'; reason = $problem } 46 }
    $lockPath = Join-Path ([System.IO.Path]::GetFullPath($lockDir).TrimEnd('\')) $LockName
  }
  $deadline = [DateTime]::UtcNow.AddMilliseconds([Math]::Max(0, $LockTimeoutMs))
  while ($true) {
    try {
      $script:lock = New-Object System.IO.FileStream($lockPath, [System.IO.FileMode]::OpenOrCreate, [System.IO.FileAccess]::ReadWrite, [System.IO.FileShare]::None, 1, [System.IO.FileOptions]::DeleteOnClose)
      return
    } catch [System.IO.IOException], [System.UnauthorizedAccessException] {
      if ([DateTime]::UtcNow -ge $deadline) {
        Write-Output 'another deck-env.ps1 run holds this store; nothing changed'
        Out-Result @{ ok = $false; code = 'busy' } 46
      }
      Start-Sleep -Milliseconds 50
    }
  }
}

try {
  # ---------- rollback ----------
  if ($Rollback) {
    if (-not $RecordFile) { Out-Result @{ ok = $false; code = 'no_record' } 42 }
    if ($RecordFile -notmatch '^[A-Za-z]:[\\/]' -or $RecordFile.Substring(3) -match '[:*?"<>|\x00-\x1f]') {
      Out-Result @{ ok = $false; code = 'unsafe_record_dir'; reason = 'not_local_path' } 42
    }
    $recordPath = [System.IO.Path]::GetFullPath($RecordFile)
    $dirProblem = Test-RecordDir (Split-Path -Parent $recordPath)
    if ($dirProblem) {
      Write-Output "rollback: the record folder is not safe ($dirProblem); nothing changed"
      Out-Result @{ ok = $false; code = 'unsafe_record_dir'; reason = $dirProblem } 42
    }
    $item = Get-Item -LiteralPath $recordPath -Force -ErrorAction SilentlyContinue
    if (-not $item -or $item.PSIsContainer) { Out-Result @{ ok = $false; code = 'no_record' } 42 }
    if ($item.Attributes -band [System.IO.FileAttributes]::ReparsePoint) {
      Out-Result @{ ok = $false; code = 'untrusted_record'; reason = 'reparse_point' } 42
    }
    # Read and validate on the first handle. A second handle compares the path identity only.
    # FileShare.Read prevents writing, renaming or deleting the file while the first handle is open.
    try { $stream = [System.IO.File]::Open($recordPath, [System.IO.FileMode]::Open, [System.IO.FileAccess]::Read, [System.IO.FileShare]::Read) }
    catch { Out-Result @{ ok = $false; code = 'no_record'; reason = 'open_failed' } 42 }
    try {
      $probe = [System.IO.File]::Open($recordPath, [System.IO.FileMode]::Open, [System.IO.FileAccess]::Read, [System.IO.FileShare]::Read)
      try {
        $identity = Get-FileIdentity $stream.SafeFileHandle
        $sameFile = $identity -and ($identity -ceq (Get-FileIdentity $probe.SafeFileHandle))
      } finally { $probe.Dispose() }
      if (-not $sameFile) { Out-Result @{ ok = $false; code = 'untrusted_record'; reason = 'identity' } 42 }
      if (-not (Test-AclOwnedByUs $stream.GetAccessControl())) {
        Write-Output 'rollback: the record is writable by someone else; nothing changed'
        Out-Result @{ ok = $false; code = 'untrusted_record'; reason = 'acl' } 42
      }
      if ($stream.Length -gt $RecordMaxBytes) { Out-Result @{ ok = $false; code = 'bad_record'; reason = 'too_large' } 42 }
      $buffer = New-Object byte[] ([int]$stream.Length)
      $read = 0
      while ($read -lt $buffer.Length) { $n = $stream.Read($buffer, $read, $buffer.Length - $read); if ($n -le 0) { break }; $read += $n }
      if ($read -ne $buffer.Length -or $stream.ReadByte() -ne -1) { Out-Result @{ ok = $false; code = 'bad_record'; reason = 'changed_while_reading' } 42 }
    } finally { $stream.Dispose() }
    $text = (New-Object System.Text.UTF8Encoding $false).GetString($buffer).TrimStart([char]0xFEFF)
    try { $rec = ConvertFrom-Json $text } catch { Out-Result @{ ok = $false; code = 'bad_record'; reason = 'json' } 42 }
    $keys = @($rec.PSObject.Properties.Name)
    $shapeOk = ($keys.Count -eq $RecordKeys.Count) -and (@($keys | Where-Object { $RecordKeys -notcontains $_ }).Count -eq 0) -and
      $rec.kind -eq 'ai-status-deck/env' -and $rec.schema -eq 1 -and $rec.name -eq $Name -and @('user', 'file') -contains $rec.store -and
      [string]$rec.store_id -match '^(user:S-1-[0-9-]+|file:[0-9A-F]{64})$' -and [string]$rec.new_sha256 -cmatch '^[0-9A-F]{64}$' -and
      $rec.previous_set -is [bool] -and $(if ($rec.previous_set) { $rec.previous_value -is [string] } else { $null -eq $rec.previous_value })
    if (-not $shapeOk) { Out-Result @{ ok = $false; code = 'bad_record'; reason = 'schema' } 42 }
    if ($rec.store -ne $storeKind -or $rec.store_id -ne $storeId) { Out-Result @{ ok = $false; code = 'store_mismatch' } 42 }

    Enter-StoreLock
    $previous = if ($rec.previous_set) { [string]$rec.previous_value } else { $null }
    try { $current = Get-Stored } catch { Out-Result @{ ok = $false; code = 'read_failed'; record = $recordPath } 44 }
    if (Test-SameValue $previous $current) {
      Write-Output 'rollback: the previous value is already in place'
      Out-Result @{ ok = $true; restored = $false; already = $true } 0
    }
    if ($null -eq $current -or (Get-Sha256 $current) -ne $rec.new_sha256) {
      Write-Output 'rollback: the stored value is no longer the one this install wrote; nothing changed'
      Out-Result @{ ok = $false; code = 'changed_since_apply' } 43
    }
    try {
      Set-Stored $previous
      $ok = Test-SameValue $previous (Get-Stored)
    } catch {
      Out-Result @{ ok = $false; code = 'write_failed'; record = $recordPath } 44
    }
    Write-Output ("rollback: previous value restored={0} (previously set={1})" -f $ok, $rec.previous_set)
    Out-Result @{ ok = $ok; restored = $ok; already = $false; previous_set = [bool]$rec.previous_set } $(if ($ok) { 0 } else { 44 })
  }

  # ---------- the value: init-deck-dir.ps1 -PrepareRoots (or -Configuration for a mock store) ----------
  if (-not $Configuration) {
    $prepare = @{ PrepareRoots = $true }
    foreach ($k in 'Path', 'ClaudeDir', 'CodexDir', 'GeminiDir') { $v = Get-Variable -Name $k -ValueOnly; if ($v) { $prepare[$k] = $v } }
    $lines = @(& (Join-Path $PSScriptRoot 'init-deck-dir.ps1') @prepare)
    $code = $LASTEXITCODE
    $last = @($lines | Where-Object { "$_".StartsWith('RESULT ') }) | Select-Object -Last 1
    $prepared = if ($last) { "$last".Substring(7) | ConvertFrom-Json } else { $null }
    if ($code -ne 0 -or -not $prepared -or -not $prepared.ok -or -not $prepared.configuration) {
      $reason = if ($prepared -and $prepared.code) { [string]$prepared.code } else { 'no_result' }
      Write-Output "prepare: init-deck-dir.ps1 -PrepareRoots failed ($reason, exit $code)"
      Out-Result @{ ok = $false; code = 'prepare_roots_failed'; reason = $reason } 41
    }
    $Configuration = ConvertTo-Json $prepared.configuration -Compress -Depth 3
  }

  function Test-PinnedRoot([string]$Value) {
    if ($Value.Length -gt 1024) { return $false }
    $m = [regex]::Match($Value, '^\\\\\?\\Volume\{[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}\}\\')
    if (-not $m.Success) { return $false }
    $rest = $Value.Substring($m.Length)
    if (-not $rest) { return $false }
    foreach ($part in $rest.Split('\')) {
      if (-not $part -or $part -match '[/:\x00-\x1f*?"<>|]|[ .]$|^(?:CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³])(?:\.|$)') { return $false }
    }
    return $true
  }

  try { $cfg = ConvertFrom-Json $Configuration } catch { $cfg = $null }
  $problem = $null
  if (-not $cfg -or $cfg -isnot [System.Management.Automation.PSCustomObject]) { $problem = 'not_an_object' }
  else {
    $keys = @($cfg.PSObject.Properties.Name)
    if (($cfg.schema -isnot [int] -and $cfg.schema -isnot [long]) -or $cfg.schema -ne 1) { $problem = 'schema' }
    elseif (@($keys | Where-Object { $_ -ne 'schema' -and $Roles -notcontains $_ }).Count) { $problem = 'unknown_key' }
    elseif (-not $cfg.deck) { $problem = 'no_deck' }
    else {
      foreach ($role in $Roles) {
        $v = $cfg.$role
        if ($null -eq $v) { continue }
        if ($v -isnot [string] -or -not (Test-PinnedRoot $v)) { $problem = "unsafe_root:$role"; break }
      }
    }
  }
  $ordered = [ordered]@{ schema = 1 }
  if (-not $problem) { foreach ($role in $Roles) { $ordered[$role] = $cfg.$role } }
  $value = if (-not $problem) { ConvertTo-Json $ordered -Compress -Depth 3 } else { '' }
  if (-not $problem -and $value.Length -gt 8192) { $problem = 'too_long' }
  if ($problem) {
    Write-Output "configuration rejected: $problem"
    Out-Result @{ ok = $false; code = 'bad_configuration'; reason = $problem } 40
  }
  $rolesSet = @($Roles | Where-Object { $null -ne $cfg.$_ })

  if (-not $Apply) {
    try { if ($SimulateFailure -eq 'read') { throw 'simulated read failure' }; $current = Get-Stored } catch { Out-Result @{ ok = $false; code = 'read_failed' } 44 }
    $same = Test-SameValue $value $current
    Write-Output ("dry run: store={0} currently set={1} would change={2} roles={3}" -f $storeKind, ($null -ne $current), (-not $same), ($rolesSet -join ','))
    Out-Result @{ ok = $true; mode = 'dry_run'; store = $storeKind; current_set = ($null -ne $current); would_change = (-not $same); roles = $rolesSet } 0
  }

  # ---------- -Apply ----------
  $dirProblem = Test-RecordDir $RecordDir
  if ($dirProblem) {
    Write-Output "apply: the record folder is not safe ($dirProblem); nothing changed"
    Out-Result @{ ok = $false; code = 'unsafe_record_dir'; reason = $dirProblem } 42
  }
  Enter-StoreLock
  try { if ($SimulateFailure -eq 'read') { throw 'simulated read failure' }; $current = Get-Stored } catch { Out-Result @{ ok = $false; code = 'read_failed' } 44 }
  if (Test-SameValue $value $current) {
    Write-Output 'apply: the same value is already stored; nothing changed'
    Out-Result @{ ok = $true; mode = 'apply'; changed = $false; roles = $rolesSet } 0
  }

  $record = Join-Path ([System.IO.Path]::GetFullPath($RecordDir).TrimEnd('\')) ('ai-status-deck-env-' + (Get-Date -Format 'yyyyMMdd-HHmmss') + '-' + [guid]::NewGuid().ToString('N').Substring(0, 8) + '.json')
  $recordData = [ordered]@{
    kind           = 'ai-status-deck/env'
    schema         = 1
    name           = $Name
    store          = $storeKind
    store_id       = $storeId
    previous_set   = ($null -ne $current)
    previous_value = $current
    new_sha256     = (Get-Sha256 $value)
    applied_at     = (Get-Date).ToString('o')
  }
  $bytes = (New-Object System.Text.UTF8Encoding $false).GetBytes((ConvertTo-Json $recordData -Depth 3))
  # The rollback refuses records over 16 KiB, so a bigger one would be a backup that cannot be used.
  if ($bytes.Length -gt $RecordMaxBytes) {
    Write-Output ("apply: the backup record would be {0} bytes (limit {1}); nothing changed" -f $bytes.Length, $RecordMaxBytes)
    Out-Result @{ ok = $false; code = 'record_too_large'; bytes = $bytes.Length; limit = $RecordMaxBytes } 42
  }
  # Record first (a new file only), so the previous value survives any failure below.
  $created = $false
  try {
    if ($SimulateFailure -eq 'record') { throw 'simulated record failure' }
    $fs = [System.IO.File]::Open($record, [System.IO.FileMode]::CreateNew, [System.IO.FileAccess]::Write, [System.IO.FileShare]::None)
    $created = $true
    try { $fs.Write($bytes, 0, $bytes.Length); $fs.Flush($true) } finally { $fs.Dispose() }
  } catch {
    if ($created) { Remove-Item -LiteralPath $record -Force -ErrorAction SilentlyContinue }
    Write-Output 'apply: the backup record could not be written; nothing changed'
    Out-Result @{ ok = $false; code = 'record_failed' } 44
  }

  if ($SimulateFailure -eq 'change_before_write') { $m = Read-StoreFile; $m[$Name] = 'changed-by-someone-else'; Write-StoreFile $m }
  # Compare again right before the write: someone outside this script (System Properties, another tool)
  # may have changed the value since it was read.
  try { if ($SimulateFailure -eq 'reread') { throw 'simulated read failure' }; $again = Get-Stored } catch {
    Write-Output "apply: reading the value before the write failed; nothing written, record kept: $record"
    Out-Result @{ ok = $false; code = 'read_failed'; record = $record } 44
  }
  if (-not (Test-SameValue $current $again)) {
    Remove-Item -LiteralPath $record -Force
    Write-Output 'apply: the value changed while preparing; nothing written'
    Out-Result @{ ok = $false; code = 'changed_during_apply' } 43
  }

  try {
    if ($SimulateFailure -eq 'write') { throw 'simulated write failure' }
    Set-Stored $value
  } catch {
    Write-Output "apply: storing the value failed; the record is kept: $record"
    Out-Result @{ ok = $false; code = 'write_failed'; record = $record } 44
  }
  try {
    if ($SimulateFailure -eq 'verify') { throw 'simulated read-back failure' }
    $ok = Test-SameValue $value (Get-Stored)
  } catch {
    Write-Output "apply: reading the value back failed; roll back with the record: $record"
    Out-Result @{ ok = $false; code = 'verify_failed'; record = $record } 44
  }
  Write-Output ("apply: store={0} changed={1} verified={2} roles={3} record={4}" -f $storeKind, $true, $ok, ($rolesSet -join ','), $record)
  Out-Result @{ ok = $ok; mode = 'apply'; changed = $true; verified = $ok; roles = $rolesSet; record = $record } $(if ($ok) { 0 } else { 44 })
} catch {
  # Anything not handled above still ends with a RESULT line.
  Write-Output ('RESULT ' + (ConvertTo-Json @{ ok = $false; code = 'unexpected_error'; reason = $_.Exception.GetType().Name } -Compress))
  exit 47
} finally {
  if ($script:lock) { $script:lock.Dispose(); $script:lock = $null }
}
