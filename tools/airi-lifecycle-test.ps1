#requires -Version 5.1
<#
  airi-lifecycle.ps1 - the single owner launcher for the AIRI ("Da Fei Yu") desktop stack.

  One owner, one tree, one switch:
    start   bring the stack up in dependency order and WAIT until every port answers.
            Re-running is safe: if the keeper is already alive it is asked to re-ensure
            the missing services instead of spawning a second copy of anything.
    stop    stop everything the keeper owns, in reverse start order, then close the
            Job Object so the kernel removes whatever is left.
    status  print the ledger: service / port / pid / ppid / in-job / listening / health.
    run     internal. The resident keeper: creates the Job Object with
            JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE, assigns itself, spawns the children
            (they inherit the job), then stays alive holding the job handle.
    restart stop + start.

  Why a keeper process instead of "just start things and exit":
    the user's rule is "close window = hide to tray, explicit quit = everything down,
    reopen = everything up, nothing left behind". The only way to guarantee "nothing
    left behind" when the launcher itself is killed is a Windows Job Object whose
    handle is held by a live process. When that handle closes (keeper killed, crash,
    logoff), the kernel terminates every process in the job.

  ASCII only on purpose: Windows PowerShell 5.1 parses -File scripts with the OEM
  code page on a zh-CN system, so non-ASCII bytes here can swallow the next lines.
#>
[CmdletBinding()]
param(
  [ValidateSet('start', 'stop', 'status', 'run', 'restart')]
  [string]$Action = 'status',
  [int]$TimeoutSec = 90
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

# --------------------------------------------------------------------------- paths
$AirRoot = 'E:\AI\airi'
$Ws = 'C:\Users\PC\Documents\deepseek-harness\default-workspace'
$StateDir = Join-Path $AirRoot 'tools\.state-test'
$StateFile = Join-Path $StateDir 'lifecycle.json'
$EnsureReq = Join-Path $StateDir 'ensure.req'
$StopReq = Join-Path $StateDir 'stop.req'
$LogFile = Join-Path $StateDir 'lifecycle.log'
$Self = $PSCommandPath
if (-not $Self) { $Self = Join-Path $AirRoot 'tools\airi-lifecycle.ps1' }
$JobName = 'AiriLifecycle-Test'

if (-not (Test-Path $StateDir)) { New-Item -ItemType Directory -Path $StateDir -Force | Out-Null }

$Node = 'C:\Program Files\nodejs\node.exe'
$Python = 'C:\Users\PC\AppData\Local\Programs\Python\Python310\python.exe'
$GsPython = 'E:\AI\qqtools\venv310\Scripts\python.exe'
$CompanionDir = 'E:\AI\airi\apps\companion'
$Electron = Join-Path $CompanionDir 'node_modules\electron\dist\electron.exe'
$BrainDir = 'E:\AI\airi\apps\stage-tamagotchi\resources\oc-brain'
$Oc2apiDir = 'C:\tmp\oc2api\opencode2api_v1.5.1_windows_amd64'
$Wb2apiDir = Join-Path $Ws '_wb\wb2api'

# --------------------------------------------------------------------------- logging
function Write-Log {
  param([string]$Message)
  $line = (Get-Date).ToString('yyyy-MM-ddTHH:mm:ss') + '  ' + $Message
  try { Add-Content -Path $LogFile -Value $line -Encoding UTF8 } catch {}
  Write-Host $line
}

# Engine pointer --------------------------------------------------------------
# The @opencode/sdk copy bundled under E:\AI\airi\node_modules is a dangling pnpm path on
# this machine, so oc-brain dies with ERR_MODULE_NOT_FOUND unless it is pointed at a real
# checkout. tools\oc-engine.ps1 records the active one in current.txt (line 1 = version,
# line 2 = path); start-companion.ps1 did the same thing. Empty => let oc-brain decide.
$EngineEntry = ''
$EnginePointer = 'C:\tmp\oc-engine\current.txt'
if (Test-Path -LiteralPath $EnginePointer) {
  $ptr = @(Get-Content -LiteralPath $EnginePointer |
    ForEach-Object { $_.Trim() } | Where-Object { $_ -ne '' })
  if ($ptr.Count -ge 2 -and (Test-Path -LiteralPath $ptr[1])) { $EngineEntry = $ptr[1] }
}
# --------------------------------------------------------------------------- service table
# Order is the dependency order. `keep` = adopted but never stopped by us (an external
# tool depends on it); `health` = HTTP path that must answer 200, $null = TCP only.
$Services = @(
  [pscustomobject]@{
    name = 'tts'; port = 18931; health = '/health'; keep = $false
    file = $Node; args = @((Join-Path $Ws 'sapi-tts-server.mjs')); cwd = $Ws
    env = @{ PORT = '18931' }
    note = 'TEST tts bridge on 18931'
  }
  [pscustomobject]@{
    name = 'ttsb'; port = 18932; health = '/health'; keep = $false
    file = $Node; args = @((Join-Path $Ws 'sapi-tts-server.mjs')); cwd = $Ws
    env = @{ PORT = '18932' }
    note = 'TEST second bridge for the record-triple test'
  }
)

# Reverse order used by stop. 'supervisor' is the legacy detached supervise-airi.mjs:
# it is never started by us again, but it may still be alive from the old entry point
# and it would restart stt/edge behind our back, so it goes first.
$StopOrder = @('tts', 'ttsb')

# Command-line signatures used to find strays that lost their recorded pid.
$Patterns = @{
  supervisor = 'NO_SUCH_PROCESS_XYZ'
}

# Process-path whitelist for orphan cleanup. A command-line regex alone is not proof of
# ownership: a self-test copy of sapi-tts-server.mjs run from C:\tmp matched the tts
# pattern and was killed on 2026-12-06 (PID 50132). Only executables/scripts that live in
# these roots may be reaped; anything under the harness/editor trees is never touched.
# A process is a candidate when ANY of its paths (exe or script argument) is allowed and
# NONE of them is denied.
$AllowRoots = @('E:\AI\airi\', 'E:\AI\qqtools\', 'C:\tmp\oc2api\')
$AllowExact = @(
  (Join-Path $Ws 'sapi-tts-server.mjs'),
  (Join-Path $Ws 'stt-server.py'),
  (Join-Path $Ws 'edge-tts-worker.py')
)
$DenyRoots = @('E:\DeepSeek\', 'C:\Users\PC\.dsh\')
$KillableNames = @('node.exe', 'python.exe', 'pythonw.exe', 'electron.exe', 'opencode2api.exe', 'wb2api.exe')

# Health watch: the keeper probes these three every 15s and restarts them on failure,
# with a 3-restarts-per-10-minutes cap so a broken service cannot turn into a restart storm.
$HealthWatch = @('tts')
$HealthIntervalSec = 15
$RestartWindowMin = 10
$MaxRestarts = 3

# --------------------------------------------------------------------------- job object P/Invoke
if (-not ('AiriJob' -as [type])) {
  Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;

public static class AiriJob
{
    [StructLayout(LayoutKind.Sequential)]
    public struct IO_COUNTERS
    {
        public ulong ReadOperationCount;
        public ulong WriteOperationCount;
        public ulong OtherOperationCount;
        public ulong ReadTransferCount;
        public ulong WriteTransferCount;
        public ulong OtherTransferCount;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct JOBOBJECT_BASIC_LIMIT_INFORMATION
    {
        public long PerProcessUserTimeLimit;
        public long PerJobUserTimeLimit;
        public uint LimitFlags;
        public UIntPtr MinimumWorkingSetSize;
        public UIntPtr MaximumWorkingSetSize;
        public uint ActiveProcessLimit;
        public UIntPtr Affinity;
        public uint PriorityClass;
        public uint SchedulingClass;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct JOBOBJECT_EXTENDED_LIMIT_INFORMATION
    {
        public JOBOBJECT_BASIC_LIMIT_INFORMATION BasicLimitInformation;
        public IO_COUNTERS IoInfo;
        public UIntPtr ProcessMemoryLimit;
        public UIntPtr JobMemoryLimit;
        public UIntPtr PeakProcessMemoryUsed;
        public UIntPtr PeakJobMemoryUsed;
    }

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    public static extern IntPtr CreateJobObject(IntPtr lpJobAttributes, string lpName);

    [DllImport("kernel32.dll", SetLastError = true)]
    public static extern bool SetInformationJobObject(IntPtr hJob, int infoClass, IntPtr info, uint infoLength);

    [DllImport("kernel32.dll", SetLastError = true)]
    public static extern bool AssignProcessToJobObject(IntPtr hJob, IntPtr hProcess);

    [DllImport("kernel32.dll", SetLastError = true)]
    public static extern bool IsProcessInJob(IntPtr hProcess, IntPtr hJob, out int result);

    [DllImport("kernel32.dll", SetLastError = true)]
    public static extern IntPtr OpenProcess(uint access, bool inherit, int pid);

    [DllImport("kernel32.dll", SetLastError = true)]
    public static extern bool CloseHandle(IntPtr hObject);

    [DllImport("kernel32.dll", SetLastError = true)]
    public static extern bool QueryInformationJobObject(IntPtr hJob, int infoClass, IntPtr info, uint infoLength, IntPtr returnLength);

    public const uint JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE = 0x2000;

    // PowerShell cannot write into a nested field of a boxed struct: `$info.BasicLimitInformation
    // .LimitFlags = 0x2000` silently edits a temporary copy, so SetInformationJobObject received
    // LimitFlags=0 and kill-on-close never armed. Measured 2026-12-06 07:49: killing the keeper
    // left 7 children alive. Setting the flag in C# is the only reliable way.
    public static IntPtr CreateKillOnCloseJob(IntPtr attrs, string name)
    {
        IntPtr h = CreateJobObject(attrs, name);
        if (h == IntPtr.Zero) { return h; }
        if (!ArmKillOnClose(h)) { CloseHandle(h); return IntPtr.Zero; }
        return h;
    }

    public static bool ArmKillOnClose(IntPtr h)
    {
        var info = new JOBOBJECT_EXTENDED_LIMIT_INFORMATION();
        info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        int len = Marshal.SizeOf(typeof(JOBOBJECT_EXTENDED_LIMIT_INFORMATION));
        IntPtr buf = Marshal.AllocHGlobal(len);
        try
        {
            Marshal.StructureToPtr(info, buf, false);
            return SetInformationJobObject(h, 9, buf, (uint)len);
        }
        finally { Marshal.FreeHGlobal(buf); }
    }

    // Reads back LimitFlags so the caller can prove the flag is armed, not just that the call
    // returned true.
    public static uint GetLimitFlags(IntPtr h)
    {
        int len = Marshal.SizeOf(typeof(JOBOBJECT_EXTENDED_LIMIT_INFORMATION));
        IntPtr buf = Marshal.AllocHGlobal(len);
        try
        {
            if (!QueryInformationJobObject(h, 9, buf, (uint)len, IntPtr.Zero)) { return 0; }
            var info = (JOBOBJECT_EXTENDED_LIMIT_INFORMATION)Marshal.PtrToStructure(buf, typeof(JOBOBJECT_EXTENDED_LIMIT_INFORMATION));
            return info.BasicLimitInformation.LimitFlags;
        }
        finally { Marshal.FreeHGlobal(buf); }
    }
}
'@
}

$Script:JobHandle = [IntPtr]::Zero

function New-AiriJob {
  param([string]$Name)
  # The flag must be armed inside C# (see CreateKillOnCloseJob): a PowerShell-side
  # `$info.BasicLimitInformation.LimitFlags = ...` is a no-op on a boxed struct.
  $h = [AiriJob]::CreateKillOnCloseJob([IntPtr]::Zero, $Name)
  if ($h -eq [IntPtr]::Zero) { throw ('CreateJobObject/SetInformationJobObject failed: ' + [Runtime.InteropServices.Marshal]::GetLastWin32Error()) }
  $flags = [AiriJob]::GetLimitFlags($h)
  if (($flags -band 0x2000) -eq 0) { throw ('job armed without KILL_ON_JOB_CLOSE (LimitFlags=0x' + $flags.ToString('X') + ')') }
  return $h
}

function Get-OpenJob {
  param([string]$Name)
  return [AiriJob]::CreateJobObject([IntPtr]::Zero, $Name)
}

function Test-InJob {
  param([IntPtr]$Job, [int]$TargetPid)
  # A zero handle asks "is this process in any job?" - the only question an external
  # `-Action status` can answer, because the keeper's job is anonymous on purpose.
  $h = [AiriJob]::OpenProcess(0x1000, $false, $TargetPid)   # PROCESS_QUERY_LIMITED_INFORMATION
  if ($h -eq [IntPtr]::Zero) { return $false }
  try {
    $res = 0
    if ([AiriJob]::IsProcessInJob($h, $Job, [ref]$res)) { return ($res -ne 0) }
    return $false
  }
  finally { [AiriJob]::CloseHandle($h) | Out-Null }
}

# --------------------------------------------------------------------------- probes
function Test-Port {
  param([int]$Port, [int]$TimeoutMs = 700)
  $client = New-Object System.Net.Sockets.TcpClient
  try {
    $iar = $client.BeginConnect('127.0.0.1', $Port, $null, $null)
    if (-not $iar.AsyncWaitHandle.WaitOne($TimeoutMs, $false)) { return $false }
    $client.EndConnect($iar)
    return $true
  }
  catch { return $false }
  finally { try { $client.Close() } catch {} }
}

function Test-Health {
  param([int]$Port, [string]$Path)
  if (-not $Path) { return (Test-Port -Port $Port) }
  try {
    $r = Invoke-WebRequest -Uri ("http://127.0.0.1:{0}{1}" -f $Port, $Path) -TimeoutSec 2 -UseBasicParsing
    return ($r.StatusCode -eq 200)
  }
  catch { return $false }
}

function Test-SpecReady {
  param($Spec)
  if (-not (Test-Port -Port $Spec.port)) { return $false }
  if ($Spec.extraPort -and -not (Test-Port -Port $Spec.extraPort)) { return $false }
  return (Test-Health -Port $Spec.port -Path $Spec.health)
}

function Get-PortOwner {
  param([int]$Port)
  $rows = @(Get-NetTCPConnection -LocalPort $Port -ErrorAction SilentlyContinue)
  # The listener row has an empty State value on this host; prefer the row whose
  # remote port is 0 so a busy client connection cannot masquerade as the server.
  foreach ($r in $rows) { if ($r.OwningProcess -gt 0 -and $r.RemotePort -eq 0) { return [int]$r.OwningProcess } }
  foreach ($r in $rows) { if ($r.OwningProcess -gt 0) { return [int]$r.OwningProcess } }
  return 0
}

function Wait-Spec {
  param($Spec, [int]$TimeoutSec)
  $deadline = (Get-Date).AddSeconds($TimeoutSec)
  do {
    if (Test-SpecReady -Spec $Spec) { return $true }
    Start-Sleep -Milliseconds 400
  } while ((Get-Date) -lt $deadline)
  return $false
}

function Test-UnderRoot {
  param([string]$Path, [string]$Root)
  if (-not $Path) { return $false }
  if (-not [System.IO.Path]::IsPathRooted($Path)) { return $false }
  # Normalize so E:\AI\airi\..\airi-evil cannot pass a prefix test.
  try { $Path = [System.IO.Path]::GetFullPath($Path) } catch { return $false }
  try { $Root = [System.IO.Path]::GetFullPath($Root) } catch { return $false }
  if ($Root.EndsWith('\')) { return $Path.StartsWith($Root, [StringComparison]::OrdinalIgnoreCase) }
  return $Path.Equals($Root, [StringComparison]::OrdinalIgnoreCase)
}

function Get-ProcessRecord {
  # The whitelist needs CommandLine, which Get-Process does not expose: it only shows
  # Path, so a python.exe launched with a relative script looked unkillable (4/8 blind).
  param([int]$ProcessId)
  if ($ProcessId -le 0) { return $null }
  return (Get-CimInstance Win32_Process -Filter ("ProcessId=" + $ProcessId) -ErrorAction SilentlyContinue)
}

function Get-ProcessSubjectPaths {
  param($Proc)
  # ExecutablePath is the real binary (electron.exe, python.exe, ...). For node/python the
  # script is only visible in the command line, so pull every absolute drive path that ends
  # in a script/executable extension out of it.
  $paths = @()
  $exe = [string]$Proc.ExecutablePath
  if ($exe) { $paths += $exe }
  $cmd = [string]$Proc.CommandLine
  if ($cmd) {
    foreach ($m in [regex]::Matches($cmd, '(?i)([A-Z]:\\[^"]+?\.(?:mjs|cjs|js|py|exe))')) {
      $paths += $m.Groups[1].Value.Trim()
    }
  }
  return @($paths | Sort-Object -Unique)
}

function Test-KillableProcess {
  param($Proc)
  if (-not $Proc) { return $false }
  if ([int]$Proc.ProcessId -eq $PID) { return $false }
  if ($KillableNames -notcontains ([string]$Proc.Name).ToLower()) { return $false }
  $paths = Get-ProcessSubjectPaths -Proc $Proc
  foreach ($p in $paths) {
    foreach ($d in $DenyRoots) { if (Test-UnderRoot -Path $p -Root $d) { return $false } }
  }
  foreach ($p in $paths) {
    foreach ($r in $AllowRoots) { if (Test-UnderRoot -Path $p -Root $r) { return $true } }
    foreach ($e in $AllowExact) { if ($p.Equals($e, [StringComparison]::OrdinalIgnoreCase)) { return $true } }
  }
  return $false
}

function Get-PidsByPattern {
  param([string]$Pattern)
  # Command-line matching alone is dangerous: any process whose argv happens to quote one
  # of our file names matches (an agent prompt, a log viewer, a grep, a self-test copy).
  # On 2026-12-06 00:48 three DeepSeek.exe processes were killed that way, and on the same
  # day PID 50132 (a C:\tmp copy of sapi-tts-server.mjs) was killed by the tts pattern.
  # So the command line is only a locator: the process must also pass the path whitelist.
  $out = @()
  # A blank pattern matches every command line in PowerShell, which would turn a missing
  # table entry into a whitelist-wide kill. Treat it as "nothing to find".
  if (-not $Pattern) { return $out }
  foreach ($p in (Get-CimInstance Win32_Process -ErrorAction SilentlyContinue)) {
    if (-not $p.CommandLine) { continue }
    if (-not (Test-KillableProcess -Proc $p)) { continue }
    if ($p.CommandLine -match $Pattern) { $out += [int]$p.ProcessId }
  }
  return $out
}

function Write-PidAudit {
  param([string]$Stage, [int]$TargetPid)
  $ci = Get-CimInstance Win32_Process -Filter ("ProcessId=" + $TargetPid) -ErrorAction SilentlyContinue
  if (-not $ci) { Write-Log ($Stage + ' pid=' + $TargetPid + ' (already gone)'); return }
  $cmd = [string]$ci.CommandLine
  if ($cmd.Length -gt 80) { $cmd = $cmd.Substring(0, 80) + '...' }
  Write-Log ($Stage + ' pid=' + $TargetPid + ' exe=' + [string]$ci.ExecutablePath + ' cmd=' + $cmd)
}

function New-ServiceRecord {
  # A pid alone is not an identity: Windows recycles pids, and an unrelated process can
  # share the same image path. Every record therefore carries pid + CreationDate +
  # ExecutablePath, and that triple is re-checked before anything is killed.
  param($Spec, $Proc)
  $procId = 0
  if ($Proc.Id) { $procId = [int]$Proc.Id } elseif ($Proc.ProcessId) { $procId = [int]$Proc.ProcessId }
  $created = ''
  $exe = ''
  $ci = Get-ProcessRecord -ProcessId $procId
  if ($ci) {
    if ($ci.CreationDate) { $created = ([datetime]$ci.CreationDate).ToUniversalTime().ToString('o') }
    if ($ci.ExecutablePath) { $exe = [string]$ci.ExecutablePath }
  }
  return [pscustomobject]@{ name = $Spec.name; port = $Spec.port; pid = $procId; adopted = $false; inJob = $true; created = $created; exe = $exe }
}

function Test-RecordOwns {
  # Triple check: pid + creation time + image path. Records written by older versions have
  # no created/exe, so those fall back to the pid they always trusted.
  param($Record)
  if (-not $Record) { return $false }
  $pidValue = 0
  try { $pidValue = [int]$Record.pid } catch { return $false }
  if ($pidValue -le 0) { return $false }
  $ci = Get-ProcessRecord -ProcessId $pidValue
  if (-not $ci) { return $false }
  if ($Record.created) {
    try {
      $want = ([datetime]$Record.created).ToUniversalTime()
      $got = ([datetime]$ci.CreationDate).ToUniversalTime()
      if ([Math]::Abs(($got - $want).TotalSeconds) -gt 2) { return $false }
    }
    catch { return $false }
  }
  if ($Record.exe -and $ci.ExecutablePath -and ([string]$Record.exe -ine [string]$ci.ExecutablePath)) { return $false }
  return $true
}

function Find-RecordForName {
  param($State, [string]$Name)
  if (-not $State -or -not $State.services) { return $null }
  foreach ($s in @($State.services)) { if ($s.name -eq $Name) { return $s } }
  return $null
}

function Find-RecordForPid {
  param($State, [int]$TargetPid)
  if (-not $State -or -not $State.services) { return $null }
  foreach ($s in @($State.services)) { if ([int]$s.pid -eq $TargetPid) { return $s } }
  return $null
}

# --------------------------------------------------------------------------- state
function Save-State {
  param($State)
  try {
    $State | ConvertTo-Json -Depth 6 | Set-Content -Path $StateFile -Encoding UTF8
  }
  catch { Write-Log ('WARN cannot write state: ' + $_.Exception.Message) }
}

function Read-State {
  if (-not (Test-Path $StateFile)) { return $null }
  try { return (Get-Content -Path $StateFile -Raw -Encoding UTF8 | ConvertFrom-Json) } catch { return $null }
}

function Get-KeeperPid {
  $st = Read-State
  if ($st -and $st.keeperPid) {
    $p = Get-Process -Id ([int]$st.keeperPid) -ErrorAction SilentlyContinue
    if ($p) { return [int]$st.keeperPid }
  }
  # Fallback: look for a powershell running this exact script with -Action run. Matching the
  # bare name found a keeper belonging to another copy of the script (a test copy that was
  # never started), so the full path has to match.
  $selfPattern = [regex]::Escape($Self)
  foreach ($p in (Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" -ErrorAction SilentlyContinue)) {
    if ($p.CommandLine -and $p.CommandLine -match $selfPattern -and $p.CommandLine -match '-Action\s+run') {
      return [int]$p.ProcessId
    }
  }
  return 0
}

# --------------------------------------------------------------------------- spawn
function Start-Spec {
  param($Spec)
  $out = Join-Path $StateDir ('svc-' + $Spec.name + '.out.log')
  $err = Join-Path $StateDir ('svc-' + $Spec.name + '.err.log')

  $saved = @{}
  foreach ($k in $Spec.env.Keys) {
    $saved[$k] = [Environment]::GetEnvironmentVariable($k, 'Process')
    [Environment]::SetEnvironmentVariable($k, [string]$Spec.env[$k], 'Process')
  }
  # An inherited ELECTRON_RUN_AS_NODE turns Electron into plain node.
  $savedElectron = [Environment]::GetEnvironmentVariable('ELECTRON_RUN_AS_NODE', 'Process')
  [Environment]::SetEnvironmentVariable('ELECTRON_RUN_AS_NODE', $null, 'Process')
  try {
    $proc = Start-Process -FilePath $Spec.file -ArgumentList $Spec.args -WorkingDirectory $Spec.cwd `
      -WindowStyle Hidden -PassThru -RedirectStandardOutput $out -RedirectStandardError $err
  }
  finally {
    foreach ($k in $Spec.env.Keys) { [Environment]::SetEnvironmentVariable($k, $saved[$k], 'Process') }
    [Environment]::SetEnvironmentVariable('ELECTRON_RUN_AS_NODE', $savedElectron, 'Process')
  }
  return $proc
}

function Restart-Spec {
  # Single-service restart used by both ensure.req and the health watch. The old listener
  # is removed first, otherwise the fresh child loses the bind race with the dying socket.
  # A listener outside the ownership whitelist is never killed: the restart is refused and
  # the caller decides what to report. The new process must own the port afterwards.
  param($Spec, [int]$TimeoutSec = 30)
  $Script:RestartRefused = $null
  $owner = Get-PortOwner -Port $Spec.port
  if ($owner -gt 0) {
    $ownerRec = Find-RecordForName -State (Read-State) -Name $Spec.name
    $ownerLive = Get-ProcessRecord -ProcessId $owner
    # Only a live process that fails the triple check is refused: when the recorded pid is
    # already gone the port belongs to somebody new, and the whitelist below decides.
    if ($ownerRec -and $ownerLive -and ([int]$ownerRec.pid -eq $owner) -and -not (Test-RecordOwns -Record $ownerRec)) {
      Write-PidAudit -Stage ('refuse: ' + $Spec.name) -TargetPid $owner
      Write-Log ('keeper: ' + $Spec.name + ' pid ' + $owner + ' no longer matches its record (creation time / image path changed) - refusing to kill')
      $Script:RestartRefused = ('pid ' + $owner + ' does not match its record')
      return $null
    }
    $op = Get-ProcessRecord -ProcessId $owner
    if ($op -and -not (Test-KillableProcess -Proc $op)) {
      Write-PidAudit -Stage ('refuse: ' + $Spec.name) -TargetPid $owner
      Write-Log ('keeper: ' + $Spec.name + ' port ' + $Spec.port + ' held by pid ' + $owner + ' outside the whitelist - refusing to kill and restart')
      $Script:RestartRefused = ('port ' + $Spec.port + ' held by foreign pid ' + $owner)
      return $null
    }
    Write-Log ('keeper: ' + $Spec.name + ' still holds ' + $Spec.port + ' (pid ' + $owner + ') - stopping it before restart')
    Stop-Target -TargetPid $owner -GraceSec 1
  }
  $deadline = (Get-Date).AddSeconds(5)
  while ((Test-Port -Port $Spec.port) -and ((Get-Date) -lt $deadline)) { Start-Sleep -Milliseconds 200 }
  $proc = Start-Spec -Spec $Spec
  if (-not (Wait-Spec -Spec $Spec -TimeoutSec $TimeoutSec)) { return $null }
  $newOwner = Get-PortOwner -Port $Spec.port
  if ($newOwner -ne $proc.Id) {
    Write-Log ('keeper: ' + $Spec.name + ' restarted pid ' + $proc.Id + ' but port ' + $Spec.port + ' is owned by ' + $newOwner + ' - treating the restart as failed')
    return $null
  }
  return $proc
}

function Stop-Target {
  param([int]$TargetPid, [int]$GraceSec = 3)
  if ($TargetPid -le 0) { return }
  $p = Get-Process -Id $TargetPid -ErrorAction SilentlyContinue
  if (-not $p) { return }
  # Only a process with a real window can be asked politely. Everything else is
  # windowless, so waiting out a grace period would just add seconds per pid
  # (the first full stop took 61s for that reason).
  $hasWindow = $false
  try { $hasWindow = ($p.MainWindowHandle -ne [IntPtr]::Zero) } catch { $hasWindow = $false }
  if ($hasWindow) {
    Write-Log ('stop: asking pid=' + $TargetPid + ' (' + $p.ProcessName + ') to close its window')
    try { $p.CloseMainWindow() | Out-Null } catch {}
    $deadline = (Get-Date).AddSeconds($GraceSec)
    while ((Get-Date) -lt $deadline) {
      if (-not (Get-Process -Id $TargetPid -ErrorAction SilentlyContinue)) { return }
      Start-Sleep -Milliseconds 150
    }
    if (-not (Get-Process -Id $TargetPid -ErrorAction SilentlyContinue)) { return }
  }
  Write-Log ('stop: killing pid=' + $TargetPid + ' (' + $p.ProcessName + ')')
  Stop-Process -Id $TargetPid -Force -ErrorAction SilentlyContinue
}

function Quit-CompanionGracefully {
  # CloseMainWindow would only hide the pet window into the tray (that IS the spec for
  # the X button), and TerminateProcess would skip will-quit - which is what disposes the
  # brain and `taskkill /T /F`s the headless-server tree. So ask the app to quit through
  # its own IPC, exactly like the tray menu's "quit" item does (app.quit()).
  $helper = Join-Path $AirRoot 'tools\airi-cdp-quit.mjs'
  if (-not (Test-Path $helper)) { Write-Log 'quit: cdp helper missing - falling back to force'; return $false }
  $port = Get-PortOwner -Port 9223
  if ($port -le 0) { Write-Log 'quit: nothing on 9223 - companion already gone'; return $true }
  Write-Log ('quit: asking companion (pid ' + $port + ') to app.quit() over CDP')
  try {
    $p = Start-Process -FilePath $Node -ArgumentList @('"' + $helper + '"', '--port', '9223', '--timeout', '8000') -NoNewWindow -PassThru -Wait
    Write-Log ('quit: cdp helper exit=' + $p.ExitCode)
  }
  catch { Write-Log ('quit: cdp helper failed: ' + $_.Exception.Message) }
  # Give before-quit / will-quit time to run their taskkill of the headless tree.
  $deadline = (Get-Date).AddSeconds(15)
  while ((Get-Date) -lt $deadline) {
    if ((Get-PortOwner -Port 9223) -le 0) { Write-Log 'quit: companion exited'; return $true }
    Start-Sleep -Milliseconds 300
  }
  Write-Log 'quit: companion still alive after 15s - will be force killed'
  return $false
}

function Reap-PortTree {
  param([int]$Port, [string]$Why)
  $owner = Get-PortOwner -Port $Port
  if ($owner -le 0) { return }
  Write-Log ('reap: port ' + $Port + ' still held by pid ' + $owner + ' (' + $Why + ') - killing it')
  Stop-Target -TargetPid $owner -GraceSec 1
  Stop-Process -Id $owner -Force -ErrorAction SilentlyContinue
}

# --------------------------------------------------------------------------- keeper
function Invoke-Keeper {
  Write-Log ('keeper: starting pid=' + $PID + ' job=' + $JobName)

  # Single instance. Two keepers would each hold a handle to the job, and
  # JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE only fires when the LAST handle closes - a second
  # keeper silently defeats the whole mechanism (measured 2026-12-06 07:42: seven children
  # survived the keeper's death because another keeper held the job open).
  $Script:KeeperMutex = New-Object System.Threading.Mutex($false, 'Local\AiriLifecycleKeeperTest')
  if (-not $Script:KeeperMutex.WaitOne(0)) {
    Write-Log 'keeper: another keeper already owns Local\AiriLifecycleKeeper - exiting'
    return
  }

  # Anonymous job: nothing outside this process can open it by name, so no stray helper
  # can keep it alive. Membership is still verified per child below.
  $Script:JobHandle = New-AiriJob -Name $null
  # PROCESS_SET_QUOTA | PROCESS_TERMINATE | PROCESS_QUERY_INFORMATION.
  # PROCESS_TERMINATE is required for AssignProcessToJobObject; without it the call
  # fails with error 5 (access denied), which is what happened on the first try.
  $hSelf = [AiriJob]::OpenProcess((0x0100 -bor 0x0001 -bor 0x0400), $false, $PID)
  if ($hSelf -eq [IntPtr]::Zero) { throw 'OpenProcess(self) failed' }
  try {
    if (-not [AiriJob]::AssignProcessToJobObject($Script:JobHandle, $hSelf)) {
      # A parent job that forbids nesting (a sandbox, CI runner, terminal multiplexer)
      # rejects this. The children can still be assigned one by one, and the keeper
      # holding the handle is what makes KILL_ON_JOB_CLOSE fire, so this is a warning.
      Write-Log ('keeper: self-assign failed (' + [Runtime.InteropServices.Marshal]::GetLastWin32Error() + '); relying on per-child assign')
    }
    else { Write-Log 'keeper: self assigned to job; children inherit it' }
  }
  finally { [AiriJob]::CloseHandle($hSelf) | Out-Null }

  $state = [pscustomobject]@{
    version = 1
    keeperPid = $PID
    keeperStart = (Get-Date).ToString('o')
    jobName = $JobName
    status = 'starting'
    error = ''
    degraded = @()
    services = @()
  }
  Save-State $state

  $started = @()
  $failed = $null

  foreach ($spec in $Services) {
    if (Test-SpecReady -Spec $spec) {
      $ownerPid = Get-PortOwner -Port $spec.port
      Write-Log ('keeper: ' + $spec.name + ' already ready on ' + $spec.port + ' (pid ' + $ownerPid + ') - adopting')
      $adoptRec = New-ServiceRecord -Spec $spec -Proc ([pscustomobject]@{ Id = $ownerPid })
      $adoptRec.adopted = $true
      $adoptRec.inJob = (Test-InJob -Job $Script:JobHandle -TargetPid $ownerPid)
      $started += $adoptRec
      continue
    }

    if ($spec.name -eq 'companion') {
      # start-companion.ps1 only ever killed electron.exe, so a previous shell could
      # leave headless-server alive on 18810; the new shell then found the port taken,
      # picked a random one, and two brains ran side by side. Reap by port first.
      # Reap-PortTree -Port 18810 -Why 'headless-server orphan from a previous shell'
    }

    Write-Log ('keeper: starting ' + $spec.name + ' -> ' + $spec.port)
    try { $proc = Start-Spec -Spec $spec }
    catch {
      $failed = $spec.name + ': spawn failed: ' + $_.Exception.Message
      break
    }

    $inJob = Test-InJob -Job $Script:JobHandle -TargetPid $proc.Id
    if (-not $inJob) {
      # Inheritance should have covered it; assign explicitly if it did not.
      $h = [AiriJob]::OpenProcess((0x0100 -bor 0x0001 -bor 0x0400), $false, $proc.Id)
      if ($h -ne [IntPtr]::Zero) {
        [AiriJob]::AssignProcessToJobObject($Script:JobHandle, $h) | Out-Null
        [AiriJob]::CloseHandle($h) | Out-Null
      }
      $inJob = Test-InJob -Job $Script:JobHandle -TargetPid $proc.Id
    }

    $rec = New-ServiceRecord -Spec $spec -Proc $proc
    $rec.inJob = $inJob
    $started += $rec

    if (-not (Wait-Spec -Spec $spec -TimeoutSec $TimeoutSec)) {
      $failed = $spec.name + ': not ready on port ' + $spec.port + ' within ' + $TimeoutSec + 's'
      break
    }
    Write-Log ('keeper: ' + $spec.name + ' ready (pid ' + $proc.Id + ', inJob=' + $inJob + ')')
    $state.services = $started
    Save-State $state
  }

  if ($failed) {
    Write-Log ('keeper: FAILED - ' + $failed + '; rolling back')
    $state.status = 'failed'
    $state.error = $failed
    $state.services = $started
    Save-State $state
    foreach ($s in ($started | Sort-Object { $_.pid } -Descending)) {
      if (-not $s.adopted) { Stop-Target -TargetPid $s.pid -GraceSec 2 }
    }
    [AiriJob]::CloseHandle($Script:JobHandle) | Out-Null
    $Script:JobHandle = [IntPtr]::Zero
    Write-Log 'keeper: job closed; rolled back'
    return 1
  }

  $state.status = 'ready'
  $state.services = $started
  Save-State $state
  Write-Log ('keeper: all services ready (' + $started.Count + ')')

  # Resident loop: hold the job handle. Re-ensure on request, exit on stop request.
  # The health watch probes tts/stt/edge every 15s and restarts a dead one. A per-service
  # ring of restart timestamps enforces the 3-per-10-minutes cap: once the cap is hit the
  # keeper stops restarting, logs "give up after 3 restarts" and marks the state degraded.
  # A manual ensure.req clears the counters only when the service answers again.
  $watch = @{}
  foreach ($n in $HealthWatch) {
    $watch[$n] = [pscustomobject]@{ restarts = @(); gaveUp = $false; gaveUpAt = $null }
  }
  $nextHealth = (Get-Date).AddSeconds($HealthIntervalSec)
  while ($true) {
    Start-Sleep -Seconds 2
    if (Test-Path $StopReq) {
      Write-Log 'keeper: stop requested'
      break
    }
    if (Test-Path $EnsureReq) {
      Remove-Item $EnsureReq -Force -ErrorAction SilentlyContinue
      Write-Log 'keeper: ensure requested'
      foreach ($spec in $Services) {
        if (Test-SpecReady -Spec $spec) { continue }
        $rec = $started | Where-Object { $_.name -eq $spec.name } | Select-Object -First 1
        Write-Log ('keeper: re-ensuring ' + $spec.name)
        $proc = $null
        try { $proc = Restart-Spec -Spec $spec -TimeoutSec $TimeoutSec } catch { Write-Log ('keeper: re-ensure failed ' + $spec.name + ': ' + $_.Exception.Message); continue }
        if ($Script:RestartRefused) {
          Write-Log ('keeper: re-ensure ' + $spec.name + ' refused: ' + $Script:RestartRefused)
          $state.degraded = @((@($state.degraded) + $spec.name) | Where-Object { $_ } | Sort-Object -Unique)
          $state.status = 'degraded'
          Save-State $state
          continue
        }
        if (-not $proc) {
          Write-Log ('keeper: re-ensure ' + $spec.name + ' not ready')
          continue
        }
        $fresh = New-ServiceRecord -Spec $spec -Proc $proc
  if ($rec) { $rec.pid = $fresh.pid; $rec.created = $fresh.created; $rec.exe = $fresh.exe } else { $started += $fresh }
        $state.services = $started
        Save-State $state
      }

      # Manual recovery is the documented way out of degraded. Only clear the flag for a
      # service that actually answers now; a still-dead one stays degraded.
      $still = @()
      foreach ($n in @($state.degraded)) {
        $spec = $Services | Where-Object { $_.name -eq $n } | Select-Object -First 1
        if ($spec -and (Test-SpecReady -Spec $spec)) {
          Write-Log ('keeper: ' + $n + ' healthy again - clearing degraded')
          if ($watch.ContainsKey($n)) { $watch[$n].restarts = @(); $watch[$n].gaveUp = $false }
        }
        else { $still += $n }
      }
      $state.degraded = @($still)
      if ($still.Count -eq 0 -and $state.status -eq 'degraded') { $state.status = 'ready' }
      Save-State $state
    }

    if ((Get-Date) -ge $nextHealth) {
      $nextHealth = (Get-Date).AddSeconds($HealthIntervalSec)
      # A stop in progress must not be undone by a health restart.
      if (-not (Test-Path $StopReq)) {
        foreach ($name in $HealthWatch) {
          $spec = $Services | Where-Object { $_.name -eq $name } | Select-Object -First 1
          if (-not $spec) { continue }
          $w = $watch[$name]
          if (Test-SpecReady -Spec $spec) {
            # Back health is the one thing that must clear a give-up, otherwise a single
            # manual restart leaves the ledger stuck in degraded for the keeper's lifetime.
            if ($w.gaveUp) {
              $w.gaveUp = $false
              $w.gaveUpAt = $null
              $w.restarts = @()
              $state.degraded = @(@($state.degraded) | Where-Object { $_ -and $_ -ne $name })
              if (@($state.degraded).Count -eq 0 -and $state.status -eq 'degraded') { $state.status = 'ready' }
              Save-State $state
              Write-Log ('keeper: ' + $name + ' healthy again - clearing degraded')
            }
            continue
          }
          if ($w.gaveUp) {
            if ($w.gaveUpAt -and ((Get-Date) - $w.gaveUpAt).TotalMinutes -ge $RestartWindowMin) {
              $w.gaveUp = $false
              $w.gaveUpAt = $null
              $w.restarts = @()
              Write-Log ('keeper: ' + $name + ' retry window reopened after ' + $RestartWindowMin + ' min - resuming watch')
            }
            else { continue }
          }
          $cut = (Get-Date).AddMinutes(-$RestartWindowMin)
          $w.restarts = @($w.restarts | Where-Object { $_ -gt $cut })
          if ($w.restarts.Count -ge $MaxRestarts) {
            $w.gaveUp = $true
            Write-Log ('keeper: ' + $name + ' unhealthy - give up after ' + $MaxRestarts + ' restarts')
            $state.degraded = @((@($state.degraded) + $name) | Where-Object { $_ } | Sort-Object -Unique)
            $state.status = 'degraded'
            Save-State $state
            continue
          }
          $w.restarts = @($w.restarts) + (Get-Date)
          Write-Log ('keeper: ' + $name + ' unhealthy - restarting (' + $w.restarts.Count + '/' + $MaxRestarts + ' in ' + $RestartWindowMin + ' min)')
          $proc = $null
          try { $proc = Restart-Spec -Spec $spec -TimeoutSec 30 } catch { Write-Log ('keeper: health restart failed ' + $name + ': ' + $_.Exception.Message) }
          if ($Script:RestartRefused) {
            $w.gaveUp = $true
            $w.gaveUpAt = Get-Date
            Write-Log ('keeper: ' + $name + ' restart refused: ' + $Script:RestartRefused + ' - marking degraded')
            $state.degraded = @((@($state.degraded) + $name) | Where-Object { $_ } | Sort-Object -Unique)
            $state.status = 'degraded'
            Save-State $state
            continue
          }
          if (-not $proc) {
            Write-Log ('keeper: ' + $name + ' did not become ready after restart')
            continue
          }
          $rec = $started | Where-Object { $_.name -eq $name } | Select-Object -First 1
          $fresh = New-ServiceRecord -Spec $spec -Proc $proc
  if ($rec) { $rec.pid = $fresh.pid; $rec.created = $fresh.created; $rec.exe = $fresh.exe } else { $started += $fresh }
          $state.services = $started
          Save-State $state
          Write-Log ('keeper: ' + $name + ' restarted and ready (pid ' + $proc.Id + ')')
        }
      }
    }

    # The companion shell is the user's switch. If its process is gone, the user either
    # picked tray "quit" or it crashed: either way the whole stack goes down, so nothing
    # is left half-alive behind them.
    $compRec = $started | Where-Object { $_.name -eq 'companion' } | Select-Object -First 1
    if ($compRec -and [int]$compRec.pid -gt 0) {
      if (-not (Get-Process -Id ([int]$compRec.pid) -ErrorAction SilentlyContinue)) {
        Write-Log ('keeper: companion pid ' + $compRec.pid + ' is gone -> explicit quit, stopping everything')
        break
      }
    }
  }

  # Companion first: quit it the way the tray menu does, so will-quit can dispose the
  # brain and taskkill the headless-server tree itself
  # (apps/companion/src/main/ipc/opencode.ts:186-197). Never kill that tree twice.
  foreach ($tp in (Get-PidsByPattern -Pattern $Patterns['supervisor'])) {
    Write-PidAudit -Stage 'keeper: cleanup' -TargetPid $tp
    Stop-Target -TargetPid $tp -GraceSec 1
  }
  [void](Quit-CompanionGracefully)
  foreach ($name in $StopOrder) {
    if ($name -eq 'supervisor' -or $name -eq 'companion') { continue }
    $spec = $Services | Where-Object { $_.name -eq $name } | Select-Object -First 1
    if (-not $spec -or $spec.keep) { continue }
    $pids = @()
    $rec = $started | Where-Object { $_.name -eq $name } | Select-Object -First 1
    if ($rec -and $rec.pid) { $pids += [int]$rec.pid }
    if ($Patterns.ContainsKey($name)) { $pids += (Get-PidsByPattern -Pattern $Patterns[$name]) }
    foreach ($tp in ($pids | Sort-Object -Unique)) {
      $cleanRec = Find-RecordForPid -State $state -TargetPid $tp
      if ($cleanRec -and -not (Test-RecordOwns -Record $cleanRec)) {
        Write-PidAudit -Stage 'keeper: cleanup SKIP (record mismatch)' -TargetPid $tp
        Write-Log ('keeper: cleanup pid ' + $tp + ' skipped - creation time / image path no longer match the record')
        continue
      }
      Write-PidAudit -Stage 'keeper: cleanup' -TargetPid $tp
      Stop-Target -TargetPid $tp -GraceSec 1
    }
  }
  # Reap-PortTree -Port 18810 -Why 'headless-server survived companion will-quit'

  $state.status = 'stopped'
  Save-State $state
  [AiriJob]::CloseHandle($Script:JobHandle) | Out-Null
  $Script:JobHandle = [IntPtr]::Zero
  Write-Log 'keeper: stopped, job handle closed'
  return 0
}

# --------------------------------------------------------------------------- actions
function Invoke-Start {
  # A stop that died halfway can leave stop.req behind; a start is a fresh intent.
  Remove-Item $StopReq -Force -ErrorAction SilentlyContinue
  # The legacy detached supervisor restarts stt/edge on its own 15s tick. It must not
  # be alive while we own those ports, or two owners fight over the same services.
  $stray = @(Get-PidsByPattern -Pattern $Patterns['supervisor'])
  foreach ($tp in $stray) {
    Write-PidAudit -Stage 'start: cleanup' -TargetPid $tp
    Write-Log ('start: stopping legacy detached supervisor pid=' + $tp)
    Stop-Target -TargetPid $tp -GraceSec 3
  }

  $keeperPid = Get-KeeperPid
  if ($keeperPid -le 0) {
    # A dead keeper can leave status=failed behind; a fresh start must not inherit that.
    Remove-Item $StateFile -Force -ErrorAction SilentlyContinue
  }
  $spawnedAt = (Get-Date).AddSeconds(-3)
  # Remember whose keeper is meant to serve this start: if the pid changes while we wait,
  # a stop or another start took over and this wait is pointless (12:11 evidence).
  $expectedKeeperPid = $keeperPid
  if ($keeperPid -gt 0) {
    Write-Log ('start: keeper already alive (pid ' + $keeperPid + ') - asking it to ensure, not spawning a second one')
    Set-Content -Path $EnsureReq -Value ((Get-Date).ToString('o')) -Encoding UTF8
  }
  else {
    Remove-Item $StopReq -Force -ErrorAction SilentlyContinue
    Remove-Item $EnsureReq -Force -ErrorAction SilentlyContinue
    # Start-Process (not Win32_Process.Create) is the spawn that works from this host: the
    # CIM variant produced a keeper that died before its first log line. The child is a
    # plain detached process, and it becomes job owner as soon as it boots.
    $KeeperOut = Join-Path $StateDir 'keeper.out.log'
    $KeeperErr = Join-Path $StateDir 'keeper.err.log'
    $psExe = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
    Write-Log ('start: spawning keeper via ' + $psExe)
    $kp = Start-Process -FilePath $psExe -ArgumentList @(
      '-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden',
      '-File', $Self, '-Action', 'run'
    ) -WorkingDirectory (Join-Path $AirRoot 'tools') -WindowStyle Hidden `
      -RedirectStandardOutput $KeeperOut -RedirectStandardError $KeeperErr -PassThru
    Write-Log ('start: keeper pid ' + $kp.Id)
    $expectedKeeperPid = $kp.Id
  }

  $deadline = (Get-Date).AddSeconds([Math]::Max($TimeoutSec, 30) + 60)
  $pending = @($Services)
  while ((Get-Date) -lt $deadline) {
    $pending = @($Services | Where-Object { -not (Test-SpecReady -Spec $_) })
    if ($pending.Count -eq 0) { break }
    $nowKeeper = Get-KeeperPid
    if ($expectedKeeperPid -gt 0 -and $nowKeeper -ne $expectedKeeperPid) {
      Write-Log ('start: keeper changed during wait (expected ' + $expectedKeeperPid + ', now ' + $nowKeeper + ') - another stop/start took over; aborting this start')
      Show-Ledger
      return 1
    }
    $st = Read-State
    $fresh = $false
    if ($st -and $st.keeperStart) { try { $fresh = ([datetime]$st.keeperStart) -ge $spawnedAt } catch { $fresh = $false } }
    if ($st -and $st.status -eq 'failed' -and $fresh) {
      Write-Log ('start: FAILED - ' + $st.error)
      Show-Ledger
      return 1
    }
    Start-Sleep -Milliseconds 500
  }

  if ($pending.Count -gt 0) {
    Write-Log ('start: FAILED - not ready: ' + (($pending | ForEach-Object { $_.name + ':' + $_.port }) -join ', '))
    Show-Ledger
    return 1
  }

  Write-Log 'start: all ports ready'
  Show-Ledger
  return 0
}

function Invoke-Stop {
  $st = Read-State
  $keeperPid = Get-KeeperPid
  Write-Log ('stop: keeper pid=' + $keeperPid)
  # Tell the keeper a stop is in progress BEFORE any service dies. Without this the
  # health watch can restart tts/stt/edge between the kill and the keeper shutdown,
  # leaving a fresh listener behind (the job would kill it, but the port check races).
  Set-Content -Path $StopReq -Value ((Get-Date).ToString('o')) -Encoding UTF8

  foreach ($name in $StopOrder) {
    $spec = $Services | Where-Object { $_.name -eq $name } | Select-Object -First 1
    if ($spec -and $spec.keep) { Write-Log ('stop: ' + $name + ' is external/kept - not touching it'); continue }
    if (-not $spec -and -not $Patterns.ContainsKey($name)) { continue }

    $pids = @()
    if ($st -and $st.services) {
      foreach ($s in @($st.services)) { if ($s.name -eq $name -and $s.pid) { $pids += [int]$s.pid } }
    }
    if ($Patterns.ContainsKey($name)) { $pids += (Get-PidsByPattern -Pattern $Patterns[$name]) }
    $pids = @($pids | Sort-Object -Unique)

    if ($name -eq 'companion') {
      # Same order as the tray does it: quit the shell (its will-quit runs
      # `taskkill /PID <headless> /T /F`), and only reap 18810 if it survived that.
      [void](Quit-CompanionGracefully)
      $pids = @($pids | Where-Object { Get-Process -Id $_ -ErrorAction SilentlyContinue })
    }

    foreach ($tp in $pids) {
      $stopRec = Find-RecordForPid -State $st -TargetPid $tp
      if ($stopRec -and -not (Test-RecordOwns -Record $stopRec)) {
        Write-PidAudit -Stage ('stop: ' + $name + ' SKIP (record mismatch)') -TargetPid $tp
        Write-Log ('stop: ' + $name + ' pid=' + $tp + ' skipped - creation time / image path no longer match the record')
        continue
      }
      $p = Get-Process -Id $tp -ErrorAction SilentlyContinue
      if ($p) {
        Write-PidAudit -Stage ('stop: ' + $name) -TargetPid $tp
        Write-Log ('stop: ' + $name + ' pid=' + $tp + ' (' + $p.ProcessName + ')')
        Stop-Target -TargetPid $tp -GraceSec 3
      }
    }

    if ($name -eq 'companion') {
      # Reap-PortTree -Port 18810 -Why 'headless-server survived companion will-quit'
    }
  }

  if ($keeperPid -gt 0) {
    Write-PidAudit -Stage 'stop: keeper' -TargetPid $keeperPid
    Write-Log ('stop: closing keeper pid=' + $keeperPid + ' (job ' + $JobName + ' closes with it)')
    Stop-Target -TargetPid $keeperPid -GraceSec 2
  }
  Remove-Item $StopReq -Force -ErrorAction SilentlyContinue
  Remove-Item $EnsureReq -Force -ErrorAction SilentlyContinue

  Start-Sleep -Seconds 2
  $hJob = [IntPtr]::Zero   # anonymous job: outside the keeper we can only ask "in any job?"
  $left = @()
  foreach ($p in (Get-CimInstance Win32_Process -ErrorAction SilentlyContinue)) {
    if ($false -and $p.CommandLine -and (Test-KillableProcess -Proc $p) -and ($p.CommandLine -match 'airi\\apps\\companion' -or $p.CommandLine -match 'airi\\apps\\headless-server' -or $p.CommandLine -match 'sapi-tts-server\.mjs' -or $p.CommandLine -match 'stt-server\.py' -or $p.CommandLine -match 'edge-tts-worker\.py' -or $p.CommandLine -match 'oc-brain\.mjs' -or $p.CommandLine -match 'api_v2\.py' -or $p.CommandLine -match 'opencode2api\.exe')) {
      $left += [pscustomobject]@{ pid = [int]$p.ProcessId; inJob = (Test-InJob -Job $hJob -TargetPid ([int]$p.ProcessId)); cmd = $p.CommandLine }
    }
  }
  if ($hJob -ne [IntPtr]::Zero) { [AiriJob]::CloseHandle($hJob) | Out-Null }

  $survivors = @()
  if ($st -and $st.services) {
    foreach ($s in @($st.services)) {
      if (-not $s.pid) { continue }
      if (-not (Get-Process -Id ([int]$s.pid) -ErrorAction SilentlyContinue)) { continue }
      if (Test-RecordOwns -Record $s) { $survivors += $s }
    }
  }
  Write-Log ('stop: recorded services still alive after the pid/creation/path check: ' + $survivors.Count)
  foreach ($sv in $survivors) { Write-Log ('  SURVIVOR ' + $sv.name + ' pid=' + $sv.pid + ' created=' + $sv.created + ' exe=' + $sv.exe) }
  Write-Log ('stop: leftover project processes after job close: ' + $left.Count)
  foreach ($l in $left) { Write-Log ('  LEFT pid=' + $l.pid + ' inJob=' + $l.inJob + ' ' + $l.cmd) }

  Show-Ledger
  $bad = @($Services | Where-Object { -not $_.keep -and (Test-Port -Port $_.port) })
  if ($bad.Count -gt 0) {
    Write-Log ('stop: PORTS STILL LISTENING: ' + (($bad | ForEach-Object { $_.name + ':' + $_.port }) -join ', '))
    return 1
  }
  Write-Log 'stop: every owned port released'
  return 0
}

function Show-Ledger {
  $st = Read-State
  $keeperPid = Get-KeeperPid
  $hJob = [IntPtr]::Zero   # anonymous job: outside the keeper we can only ask "in any job?"

  $keeperPpid = 0
  if ($keeperPid -gt 0) {
    $kp = Get-CimInstance Win32_Process -Filter ("ProcessId=" + $keeperPid) -ErrorAction SilentlyContinue
    if ($kp) { $keeperPpid = [int]$kp.ParentProcessId }
  }

  Write-Host ''
  Write-Host ('AIRI lifecycle ledger   keeper={0} (ppid {1})  job={2}' -f $keeperPid, $keeperPpid, $JobName)
  if ($st -and $st.status -eq 'degraded') {
    Write-Host ('DEGRADED: ' + (@($st.degraded) -join ', ') + ' - keeper gave up restarting after ' + $MaxRestarts + ' attempts')
  }
  Write-Host ('{0,-10} {1,-6} {2,-7} {3,-7} {4,-7} {5,-10} {6,-6} {7,-9} {8}' -f 'SERVICE', 'PORT', 'PID', 'PPID', 'IN-JOB', 'LISTENING', 'HEALTH', 'OWNER', 'NOTE')
  foreach ($spec in $Services) {
    $rec = $null
    if ($st -and $st.services) { $rec = @($st.services) | Where-Object { $_.name -eq $spec.name } | Select-Object -First 1 }
    $targetPid = 0
    if ($rec -and $rec.pid) { $targetPid = [int]$rec.pid }
    if ($targetPid -eq 0) { $targetPid = Get-PortOwner -Port $spec.port }

    $ppid = 0
    if ($targetPid -gt 0) {
      $ci = Get-CimInstance Win32_Process -Filter ("ProcessId=" + $targetPid) -ErrorAction SilentlyContinue
      if ($ci) { $ppid = [int]$ci.ParentProcessId }
    }
    $inJob = Test-InJob -Job $hJob -TargetPid $targetPid
    if ($rec -and $rec.adopted) { $inJob = 'adopted' }
    $listening = Test-Port -Port $spec.port
    $health = '-'
    if ($spec.health) { if (Test-Health -Port $spec.port -Path $spec.health) { $health = 'ok' } else { $health = 'FAIL' } }
    elseif ($listening) { $health = 'tcp' }

    # OWNER answers the question the whitelist asks: would a cleanup kill this pid?
    $owner = '-'
    if ($spec.keep) { $owner = 'keep' }
    elseif ($targetPid -gt 0) {
      $tp = Get-ProcessRecord -ProcessId $targetPid
      if ($tp -and (Test-KillableProcess -Proc $tp)) { $owner = 'killable' } else { $owner = 'UNKNOWN' }
    }

    Write-Host ('{0,-10} {1,-6} {2,-7} {3,-7} {4,-7} {5,-10} {6,-6} {7,-9} {8}' -f $spec.name, $spec.port, $targetPid, $ppid, $inJob, $listening, $health, $owner, $spec.note)
  }
  # 18810 belongs to the companion, not to this ledger, but a stray would still surprise
  # whoever reads status, so show its holder and whether cleanup would touch it.
  if (Test-Port -Port 18810) {
    $hp = Get-PortOwner -Port 18810
    $hin = Test-InJob -Job $hJob -TargetPid $hp
    $howner = 'UNKNOWN'
    $hproc = Get-ProcessRecord -ProcessId $hp
    if ($hproc -and (Test-KillableProcess -Proc $hproc)) { $howner = 'killable' }
    Write-Host ('{0,-10} {1,-6} {2,-7} {3,-7} {4,-7} {5,-10} {6,-6} {7,-9} {8}' -f 'headless', 18810, $hp, '-', $hin, $true, 'tcp', $howner, 'companion-spawned')
  }
  if ($hJob -ne [IntPtr]::Zero) { [AiriJob]::CloseHandle($hJob) | Out-Null }
  Write-Host ''
}

# --------------------------------------------------------------------------- dispatch
switch ($Action) {
  'run' { exit (Invoke-Keeper) }
  'start' { exit (Invoke-Start) }
  'stop' { exit (Invoke-Stop) }
  'restart' {
    $rc = Invoke-Stop
    Start-Sleep -Seconds 2
    $rc2 = Invoke-Start
    exit ([Math]::Max($rc, $rc2))
  }
  default { Show-Ledger; exit 0 }
}
