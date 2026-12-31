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

  Encoding: saved as UTF-8 with BOM (EF BB BF) on purpose. Windows PowerShell 5.1
  parses a BOM-less -File script with the OEM code page (936 on this zh-CN host), and
  decoding the UTF-8 Chinese evidence path (TTS_EVIDENCE_DIR) that way pairs the closing
  quote into a double-byte character: the literal runs on and ~59 parse errors follow.
  Keep the BOM; without it the script no longer loads.
#>
[CmdletBinding()]
param(
  [ValidateSet('start', 'stop', 'status', 'run', 'restart', 'watchdog')]
  [string]$Action = 'status',
  [int]$TimeoutSec = 90,
  # watchdog only: $false removes the scheduled task and turns the watchdog off.
  [string]$Enable = 'true',
  # watchdog only: drop the intentional-stop marker (the marker itself never expires).
  [switch]$ClearIntent
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

# --------------------------------------------------------------------------- paths
$AirRoot = 'E:\AI\airi'
$Ws = 'C:\Users\PC\Documents\deepseek-harness\default-workspace'
$StateDir = Join-Path $AirRoot 'tools\.state'
$StateFile = Join-Path $StateDir 'lifecycle.json'
$EnsureReq = Join-Path $StateDir 'ensure.req'
$StopReq = Join-Path $StateDir 'stop.req'
$LogFile = Join-Path $StateDir 'lifecycle.log'
# Watchdog (see Invoke-Watchdog): its own log, its own state, and the one marker that says
# "the user asked for this shutdown" so the watchdog never fights an intentional exit.
$WatchLog = Join-Path $StateDir 'watchdog.log'
$WatchState = Join-Path $StateDir 'watchdog.json'
$WatchDegraded = Join-Path $StateDir 'watchdog.degraded'
$StopIntent = Join-Path $StateDir 'stop.intentional'
$WatchTaskName = 'AIRI lifecycle watchdog'
$Self = $PSCommandPath
if (-not $Self) { $Self = Join-Path $AirRoot 'tools\airi-lifecycle.ps1' }
$JobName = 'AiriLifecycle-' + $env:USERNAME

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

# The watchdog keeps a separate file on purpose: it runs once a minute and would otherwise
# bury the lifecycle log, and when the two disagree the split is itself diagnostic.
function Write-WatchLog {
  param([string]$Message)
  $line = (Get-Date).ToString('yyyy-MM-ddTHH:mm:ss') + '  ' + $Message
  try { Add-Content -Path $WatchLog -Value $line -Encoding UTF8 } catch {}
  Write-Host $line
}

# "The user wanted this." Written BEFORE a graceful stop shoots, so a watchdog tick that
# lands in the middle of the shutdown sees the intent instead of a dead stack.
function Write-IntentionalStop {
  param([string]$Source)
  try {
    $body = @((Get-Date).ToString('o'), ('source=' + $Source + ' pid=' + $PID)) -join "`r`n"
    Set-Content -Path $StopIntent -Value $body -Encoding UTF8
  } catch {}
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
    name = 'wb2api'; port = 7863; health = $null; keep = $true
    file = (Join-Path $Wb2apiDir 'wb2api.exe'); args = @(); cwd = $Wb2apiDir; env = @{}
    note = 'external: DSH/other tools talk to :7863 - adopted, never stopped'
  }
  [pscustomobject]@{
    name = 'oc2api'; port = 7864; health = $null; keep = $false
    file = (Join-Path $Oc2apiDir 'opencode2api.exe'); args = @('-config', 'config.json'); cwd = $Oc2apiDir; env = @{}
    note = 'free-model gateway used by oc-brain'
  }
  [pscustomobject]@{
    name = 'gsv'; port = 9880; health = $null; keep = $false; blocking = $false
    file = $GsPython
    args = @('api_v2.py', '-a', '127.0.0.1', '-p', '9880', '-c', 'GPT_SoVITS/configs/tts_infer.yaml')
    cwd = 'E:\AI\qqtools\GPT-SoVITS'; env = @{}
    note = 'GPT-SoVITS api_v2 (tts_infer.yaml is never modified; async warmup)'
  }
  [pscustomobject]@{
    name = 'brain'; port = 18800; health = '/health'; keep = $false; blocking = $false
    file = $Node; args = @((Join-Path $BrainDir 'oc-brain.mjs')); cwd = $BrainDir
    env = @{ OC_BRAIN_PORT = '18800'; OC_SDK_ENTRY = $EngineEntry }
    note = 'oc-brain daemon (legacy/scheduler; async warmup)'
  }
  [pscustomobject]@{
    name = 'tts'; port = 8931; health = '/health'; keep = $false
    file = $Node; args = @((Join-Path $Ws 'sapi-tts-server.mjs')); cwd = $Ws
    env = @{ PORT = '8931'; DEEPSEEK_TTS_TRIBBIE = '0'; TTS_EVIDENCE_DIR = 'E:\MCP总线共享文件夹\任务-2026-12-06-语音提速'; TTS_PROSODY = '1'; TTS_PROSODY_STREAM = '1'; TTS_PROSODY_N = '3'; TTS_PROSODY_CONCURRENCY = '12' }
    note = 'SAPI TTS bridge'
  }
  [pscustomobject]@{
    name = 'stt'; port = 8932; health = '/health'; keep = $false
    file = $Python; args = @((Join-Path $Ws 'stt-server.py')); cwd = $Ws
    env = @{ STT_PORT = '8932'; AIRI_STT_PORT = '8932' }
    note = 'speech to text'
  }
  [pscustomobject]@{
    name = 'edge'; port = 8933; health = '/health'; keep = $false
    file = $Python; args = @((Join-Path $Ws 'edge-tts-worker.py')); cwd = $Ws
    env = @{ EDGE_WORKER_PORT = '8933' }
    note = 'streaming edge-tts worker'
  }
  [pscustomobject]@{
    name = 'companion'; port = 9223; health = $null; keep = $false; extraPort = 18810
    file = $Electron; args = @('--remote-debugging-port=9223', '.'); cwd = $CompanionDir
    env = @{
      AIRI_QUIT_RECEIPT = (Join-Path $StateDir 'companion-quit.json')
      COMPANION_RENDERER_ROOT = 'E:\AI\airi\apps\stage-tamagotchi\out\bundle\renderer'
      COMPANION_VOICE_LAUNCHER = (Join-Path $Ws 'tools\start-voice-supervisor.ps1')
    }
    note = 'Electron shell; it starts headless-server (:18810) itself'
  }
)

# Reverse order used by stop. 'supervisor' is the legacy detached supervise-airi.mjs:
# it is never started by us again, but it may still be alive from the old entry point
# and it would restart stt/edge behind our back, so it goes first.
$StopOrder = @('supervisor', 'companion', 'tts', 'stt', 'edge', 'brain', 'gsv', 'oc2api')

# Command-line signatures used to find strays that lost their recorded pid.
$Patterns = @{
  supervisor = 'supervise-airi\.mjs'
  companion = 'airi\\apps\\companion'
  headless = 'airi\\apps\\headless-server'
  tts = 'sapi-tts-server\.mjs'
  stt = 'stt-server\.py'
  edge = 'edge-tts-worker\.py'
  brain = 'oc-brain\.mjs'
  gsv = 'api_v2\.py'
  oc2api = 'opencode2api\.exe'
  wb2api = 'wb2api\.exe'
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
$HealthWatch = @('tts', 'stt', 'edge')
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

if (-not ('AiriDesktop' -as [type])) {
  Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;

public static class AiriDesktop
{
    public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

    [DllImport("kernel32.dll")]
    public static extern uint GetCurrentThreadId();

    [DllImport("user32.dll")]
    public static extern IntPtr GetThreadDesktop(uint dwThreadId);

    [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    public static extern bool GetUserObjectInformation(IntPtr hObj, int nIndex, IntPtr pvInfo, int nLength, out int lpnLengthNeeded);

    [DllImport("user32.dll")]
    public static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);

    [DllImport("user32.dll")]
    public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);

    public static string CurrentDesktopName()
    {
        IntPtr buf = Marshal.AllocHGlobal(512);
        try
        {
            int needed = 0;
            IntPtr hDesk = GetThreadDesktop(GetCurrentThreadId());
            if (hDesk != IntPtr.Zero && GetUserObjectInformation(hDesk, 2, buf, 512, out needed))
            {
                return Marshal.PtrToStringUni(buf) ?? string.Empty;
            }
        }
        catch { }
        finally { Marshal.FreeHGlobal(buf); }
        return string.Empty;
    }

    public static bool HasWindowOnCurrentDesktop(uint targetPid)
    {
        bool found = false;
        try
        {
            EnumWindows((h, p) => {
                uint pid = 0;
                GetWindowThreadProcessId(h, out pid);
                if (pid == targetPid) { found = true; return false; }
                return true;
            }, IntPtr.Zero);
        }
        catch { }
        return found;
    }
}
'@
}

function Get-CurrentDesktopName {
  try { return [AiriDesktop]::CurrentDesktopName() } catch { return '' }
}

function Test-ProcessOnCurrentDesktop {
  param([int]$TargetPid)
  if ($TargetPid -le 0) { return $false }
  try { return [AiriDesktop]::HasWindowOnCurrentDesktop([uint32]$TargetPid) } catch { return $true }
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

function Get-PortOwnerStatus {
  param([int]$Port)
  if (-not (Get-Command -Name Get-NetTCPConnection -ErrorAction SilentlyContinue)) {
    return [pscustomobject]@{ known = $false; pid = 0 }
  }
  try {
    $rows = @(Get-NetTCPConnection -LocalPort $Port -ErrorAction Stop)
    $owners = @($rows | Where-Object {
      $stateProperty = $_.PSObject.Properties['State']
      $state = if ($stateProperty) { [string]$stateProperty.Value } else { '' }
      $isListener = ($state -eq 'Listen') -or
        ([string]::IsNullOrWhiteSpace($state) -and $_.RemotePort -eq 0)
      $isListener -and $_.OwningProcess -gt 0
    } | Select-Object -ExpandProperty OwningProcess -Unique)
    if ($owners.Count -gt 1) { return [pscustomobject]@{ known = $false; pid = 0 } }
    if ($owners.Count -eq 1) { return [pscustomobject]@{ known = $true; pid = [int]$owners[0] } }
    return [pscustomobject]@{ known = $true; pid = 0 }
  }
  catch { return [pscustomobject]@{ known = $false; pid = 0 } }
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

function Test-SpecOwner {
  # Falls back to "same port + the script this spec runs" when the command line only carries a
  # RELATIVE script name (python.exe api_v2.py from the project dir has no absolute path, so the
  # whitelist sees nothing). Safe because the port already belongs to this spec.
  param($Spec, [int]$OwnerPid)
  $rec = Get-ProcessRecord -ProcessId $OwnerPid
  if (-not $rec) { return $false }
  if (Test-KillableProcess -Proc $rec) { return $true }
  $bn = @()
  foreach ($a in @($Spec.args)) { if ($a) { $bn += [System.IO.Path]::GetFileName([string]$a) } }
  if ($bn.Count -eq 0) { return $false }
  $cmd = [string]$rec.CommandLine
  foreach ($b in $bn) {
    if ($b -and $cmd -and $cmd.IndexOf($b, [StringComparison]::OrdinalIgnoreCase) -ge 0) { return $true }
  }
  return $false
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
    if ($p -and $p.ProcessName -eq 'powershell' -and $st.keeperStart -and [Math]::Abs(($p.StartTime - [datetime]$st.keeperStart).TotalSeconds) -lt 5) { return [int]$st.keeperPid }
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
    # Electron GUI ('companion') must start with Normal WindowStyle; -WindowStyle Hidden sets STARTUPINFO SW_HIDE
    # which suppresses its initial BrowserWindow show() and hides both the main window and desktop pet on Windows.
    $winStyle = if ($Spec.name -eq 'companion') { 'Normal' } else { 'Hidden' }
    $proc = Start-Process -FilePath $Spec.file -ArgumentList $Spec.args -WorkingDirectory $Spec.cwd `
      -WindowStyle $winStyle -PassThru -RedirectStandardOutput $out -RedirectStandardError $err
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
  # Tracing wrapper: the keeper body is a long while loop, and when the process dies from the
  # outside (Stop-Process, TerminateJobObject, a parent killing the console) nothing inside it
  # gets a chance to run. Keeping the exit on record is what turns a silent disappearance into
  # a dated line, and the 60 s heartbeat in the loop shows how far it got.
  $Script:KeeperExitReason = 'loop ended (stop requested or clean break)'
  try { $rc = Invoke-KeeperBody }
  catch {
    $Script:KeeperExitReason = 'error: ' + $_.Exception.GetType().Name + ': ' + $_.Exception.Message
    throw
  }
  finally { Write-Log ('keeper: exiting (reason=' + $Script:KeeperExitReason + ')') }
  return $rc
}

function Invoke-KeeperBody {
  Write-Log ('keeper: starting pid=' + $PID + ' job=' + $JobName)

  # Single instance. Two keepers would each hold a handle to the job, and
  # JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE only fires when the LAST handle closes - a second
  # keeper silently defeats the whole mechanism (measured 2026-12-06 07:42: seven children
  # survived the keeper's death because another keeper held the job open).
  $Script:KeeperMutex = New-Object System.Threading.Mutex($false, 'Local\AiriLifecycleKeeper')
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

  $keeperDesktop = Get-CurrentDesktopName
  $state = [pscustomobject]@{
    version = 1
    keeperPid = $PID
    keeperStart = (Get-Date).ToString('o')
    desktop = $keeperDesktop
    jobName = $JobName
    status = 'starting'
    error = ''
    degraded = @()
    services = @()
  }
  Save-State $state

  $started = @()
  $asyncPending = @()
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
      Reap-PortTree -Port 18810 -Why 'headless-server orphan from a previous shell'
      # headless-server probes feyagate (:38081) once at boot. Normally it stays alive
      # across restarts, so this check costs <1ms; on a fresh Windows boot, start it now
      # so smart-home MCP tools still mount even though oc-brain warms up asynchronously.
      if (-not (Test-Port -Port 38081)) {
        $feyaLauncher = Join-Path $Ws 'tools\start-feyagate.ps1'
        if (Test-Path -LiteralPath $feyaLauncher) {
          Write-Log 'keeper: feyagate (:38081) not listening - running start-feyagate.ps1 before companion'
          try {
            $psExe = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
            $fp = Start-Process -FilePath $psExe -ArgumentList @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', $feyaLauncher) -WindowStyle Hidden -PassThru
            if (-not $fp.WaitForExit(15000)) { Write-Log 'keeper: WARN start-feyagate.ps1 still running after 15s; continuing' }
            else { Write-Log ('keeper: start-feyagate.ps1 exit=' + $fp.ExitCode + ' port38081=' + (Test-Port -Port 38081)) }
          }
          catch { Write-Log ('keeper: WARN start-feyagate.ps1 failed: ' + $_.Exception.Message) }
        }
      }
    }

    Write-Log ('keeper: starting ' + $spec.name + ' -> ' + $spec.port)
    try { $proc = Start-Spec -Spec $spec }
    catch {
      if ($spec.blocking -eq $false) {
        Write-Log ('keeper: WARN async ' + $spec.name + ' spawn failed: ' + $_.Exception.Message)
        $state.degraded = @((@($state.degraded) + $spec.name) | Where-Object { $_ } | Sort-Object -Unique)
        Save-State $state
        continue
      }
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
    $state.services = $started
    Save-State $state

    if ($spec.blocking -eq $false) {
      Write-Log ('keeper: ' + $spec.name + ' warming up asynchronously (pid ' + $proc.Id + ', inJob=' + $inJob + ')')
      $asyncPending += [pscustomobject]@{
        spec = $spec
        proc = $proc
        startedAt = (Get-Date)
        deadline = (Get-Date).AddSeconds($TimeoutSec)
        timedOut = $false
      }
      continue
    }

    if (-not (Wait-Spec -Spec $spec -TimeoutSec $TimeoutSec)) {
      $failed = $spec.name + ': not ready on port ' + $spec.port + ' within ' + $TimeoutSec + 's'
      break
    }
    Write-Log ('keeper: ' + $spec.name + ' ready (pid ' + $proc.Id + ', inJob=' + $inJob + ')')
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

  $state.status = if (@($state.degraded).Count -gt 0) { 'degraded' } else { 'ready' }
  $state.services = $started
  Save-State $state
  if ($asyncPending.Count -gt 0) {
    Write-Log ('keeper: core services ready (' + $started.Count + '); async warming: ' + (($asyncPending | ForEach-Object { $_.spec.name }) -join ', '))
  }
  else {
    Write-Log ('keeper: all services ready (' + $started.Count + ')')
  }

  $companionCrashed = $false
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
  $lastBeat = Get-Date
  while ($true) {
    Start-Sleep -Seconds 2
    if (((Get-Date) - $lastBeat).TotalSeconds -ge 60) {
      $lastBeat = Get-Date
      $beatStatus = ''
      $beatDegraded = ''
      if ($state) { $beatStatus = $state.status; $beatDegraded = (@($state.degraded) -join ',') }
      Write-Log ('keeper: heartbeat pid=' + $PID + ' status=' + $beatStatus + ' degraded=' + $beatDegraded)
    }
    if (Test-Path $StopReq) {
      Write-Log 'keeper: stop requested'
      break
    }
    if ($asyncPending.Count -gt 0) {
      $stillWarming = @()
      foreach ($item in $asyncPending) {
        $sName = $item.spec.name
        if (Test-SpecReady -Spec $item.spec) {
          $elapsed = [Math]::Round(((Get-Date) - $item.startedAt).TotalSeconds, 1)
          Write-Log ('keeper: ' + $sName + ' ready (pid ' + $item.proc.Id + ', async warmup=' + $elapsed + 's)')
          if (@($state.degraded) -contains $sName) {
            $state.degraded = @(@($state.degraded) | Where-Object { $_ -and $_ -ne $sName })
            if (@($state.degraded).Count -eq 0 -and $state.status -eq 'degraded') { $state.status = 'ready' }
            Save-State $state
          }
          continue
        }
        $exited = $false
        try { $exited = [bool]$item.proc.HasExited } catch { $exited = $false }
        if ($exited) {
          $exitCode = ''
          try { $exitCode = [string]$item.proc.ExitCode } catch {}
          Write-Log ('keeper: WARN async ' + $sName + ' exited early (pid ' + $item.proc.Id + ', code=' + $exitCode + ')')
          $state.degraded = @((@($state.degraded) + $sName) | Where-Object { $_ } | Sort-Object -Unique)
          $state.status = 'degraded'
          Save-State $state
          continue
        }
        if (-not $item.timedOut -and (Get-Date) -ge $item.deadline) {
          $item.timedOut = $true
          Write-Log ('keeper: WARN async ' + $sName + ' still not ready after ' + $TimeoutSec + 's (pid ' + $item.proc.Id + ') - continuing to wait')
          $state.degraded = @((@($state.degraded) + $sName) | Where-Object { $_ } | Sort-Object -Unique)
          $state.status = 'degraded'
          Save-State $state
        }
        $stillWarming += $item
      }
      $asyncPending = @($stillWarming)
      if ($asyncPending.Count -eq 0) {
        Write-Log ('keeper: all async services settled (status=' + $state.status + ')')
      }
    }
    if (Test-Path $EnsureReq) {
      Remove-Item $EnsureReq -Force -ErrorAction SilentlyContinue
      Write-Log 'keeper: ensure requested'
      foreach ($spec in $Services) {
        if (Test-SpecReady -Spec $spec) { continue }
        $warming = $asyncPending | Where-Object { $_.spec.name -eq $spec.name } | Select-Object -First 1
        if ($warming -and -not $warming.timedOut) {
          $wAlive = $false
          try { $wAlive = -not [bool]$warming.proc.HasExited } catch { $wAlive = $false }
          if ($wAlive) {
            Write-Log ('keeper: skip re-ensure ' + $spec.name + ' (still warming up pid ' + $warming.proc.Id + ')')
            continue
          }
        }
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
        if (Test-QuitReceipt $compRec.pid $state.keeperStart) {
          Write-IntentionalStop -Source 'companion will-quit'
        } else {
          $companionCrashed = $true
          Write-Log ('keeper: companion disappeared without a quit receipt pid=' + $compRec.pid)
        }
        break
      }
    }
  }

  # Mark stopping before tearing down companion so a shortcut click that arrives mid-shutdown
  # knows to wait for exit and spawn a fresh keeper instead of writing ensure.req into a dying one.
  $state.status = 'stopping'
  Save-State $state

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
  Reap-PortTree -Port 18810 -Why 'headless-server survived companion will-quit'

  $state.status = if ($companionCrashed) { 'crashed' } else { 'stopped' }
  Save-State $state
  [AiriJob]::CloseHandle($Script:JobHandle) | Out-Null
  $Script:JobHandle = [IntPtr]::Zero
  Write-Log 'keeper: stopped, job handle closed'
  return 0
}

function Invoke-RaiseCompanion {
  if ($env:AIRI_BACKGROUND_RECOVERY -eq '1') { return }
  if (-not (Test-Path -LiteralPath $Electron)) { return }
  if ((Get-PortOwner -Port 9223) -le 0) { return }
  $savedElectron = [Environment]::GetEnvironmentVariable('ELECTRON_RUN_AS_NODE', 'Process')
  [Environment]::SetEnvironmentVariable('ELECTRON_RUN_AS_NODE', $null, 'Process')
  try {
    Write-Log 'start: companion already running - sending single-instance raise signal'
    Start-Process -FilePath $Electron -ArgumentList @('.', '--raise-only') -WorkingDirectory $CompanionDir -WindowStyle Normal | Out-Null
  }
  catch {
    Write-Log ('start: raise companion failed: ' + $_.Exception.Message)
  }
  finally {
    [Environment]::SetEnvironmentVariable('ELECTRON_RUN_AS_NODE', $savedElectron, 'Process')
  }
}

function Show-StartNotification {
  param([string]$Title, [string]$Body)
  if ($env:AIRI_BACKGROUND_RECOVERY -eq '1') { return }
  try {
    [Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null
    [Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime] | Out-Null
    $escTitle = [System.Security.SecurityElement]::Escape($Title)
    $escBody = [System.Security.SecurityElement]::Escape($Body)
    $xmlText = '<toast><visual><binding template="ToastGeneric"><text>' + $escTitle + '</text><text>' + $escBody + '</text></binding></visual></toast>'
    $xml = New-Object Windows.Data.Xml.Dom.XmlDocument
    $xml.LoadXml($xmlText)
    $toast = [Windows.UI.Notifications.ToastNotification]::new($xml)
    $appId = '{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\WindowsPowerShell\v1.0\powershell.exe'
    [Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($appId).Show($toast)
  }
  catch {}
}

function Start-AiriKeeper {
  if ($env:AIRI_BACKGROUND_RECOVERY -eq '1' -and (!(Test-RecoveryLease) -or (Get-KeeperPid) -gt 0)) { throw 'Recovery cancelled' }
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
  return $kp
}

# --------------------------------------------------------------------------- actions
function Invoke-Start {
  param([switch]$Recovery)
  $hadStopMarker = (Test-Path $StopReq) -or (Test-Path $StopIntent)
  if ($Recovery) {
    if (!(Test-RecoveryLease) -or (Get-KeeperPid) -gt 0) { return 0 }
    $env:AIRI_BACKGROUND_RECOVERY = '1'
  } else {
    $env:AIRI_BACKGROUND_RECOVERY = $null
    Remove-Item $StopReq -Force -ErrorAction SilentlyContinue
    Remove-Item $StopIntent -Force -ErrorAction SilentlyContinue
    Set-RecoveryLease
  }
  # The legacy detached supervisor restarts stt/edge on its own 15s tick. It must not
  # be alive while we own those ports, or two owners fight over the same services.
  $stray = @(Get-PidsByPattern -Pattern $Patterns['supervisor'])
  foreach ($tp in $stray) {
    Write-PidAudit -Stage 'start: cleanup' -TargetPid $tp
    Write-Log ('start: stopping legacy detached supervisor pid=' + $tp)
    Stop-Target -TargetPid $tp -GraceSec 3
  }

  $callerDesktop = Get-CurrentDesktopName
  $compSpec = $Services | Where-Object { $_.name -eq 'companion' } | Select-Object -First 1
  $keeperPid = Get-KeeperPid
  if ($Recovery -and $keeperPid -gt 0) { return 0 }
  $companionWasReady = ($compSpec -and (Test-SpecReady -Spec $compSpec))

  # If the user clicked the shortcut while the previous keeper is already shutting down,
  # wait briefly for it to exit cleanly rather than sending ensure.req into a dying keeper.
  if ($keeperPid -gt 0) {
    $stInit = Read-State
    if ($stInit -and $stInit.status -eq 'stopping') {
      Show-StartNotification -Title '大肥鱼正在重新启动' -Body '正在等待上次退出完成，马上打开窗口~'
      Write-Log ('start: keeper pid ' + $keeperPid + ' is stopping - waiting for exit before starting fresh')
      $stopWaitDeadline = (Get-Date).AddSeconds(25)
      while ((Get-Date) -lt $stopWaitDeadline -and (Get-KeeperPid) -gt 0) { Start-Sleep -Milliseconds 300 }
      $keeperPid = Get-KeeperPid
      $companionWasReady = $false
    }
  }

  if ($keeperPid -gt 0 -and $callerDesktop -eq 'Default') {
    $stCheck = Read-State
    $keeperDesktop = if ($stCheck -and $stCheck.desktop) { [string]$stCheck.desktop } else { '' }
    $compOwnerPid = Get-PortOwner -Port 9223
    $trappedOnOtherDesktop = $false
    if ($keeperDesktop -and $keeperDesktop -ne 'Default') {
      $trappedOnOtherDesktop = $true
    }
    elseif (-not $keeperDesktop -and $compOwnerPid -gt 0 -and -not (Test-ProcessOnCurrentDesktop -TargetPid $compOwnerPid)) {
      $trappedOnOtherDesktop = $true
    }
    if ($trappedOnOtherDesktop) {
      Write-Log ('start: running keeper (pid ' + $keeperPid + ', desktop=' + $keeperDesktop + ') is isolated from Default desktop - restarting cleanly on Default')
      [void](Invoke-Stop -Restart $true)
      Start-Sleep -Seconds 1
      $keeperPid = Get-KeeperPid
      $companionWasReady = $false
    }
  }

  if ($keeperPid -le 0) {
    # A dead keeper can leave status=failed behind; a fresh start must not inherit that.
    Remove-Item $StateFile -Force -ErrorAction SilentlyContinue
  }
  $spawnedAt = (Get-Date).AddSeconds(-3)
  # Remember whose keeper is meant to serve this start: if the pid changes while we wait,
  # a stop or another start took over and this wait is pointless (12:11 evidence).
  $expectedKeeperPid = $keeperPid
  $spawnedByUs = $false
  $didRespawnAfterShutdown = $false
  if ($keeperPid -gt 0) {
    Write-Log ('start: keeper already alive (pid ' + $keeperPid + ') - asking it to ensure, not spawning a second one')
    Set-Content -Path $EnsureReq -Value ((Get-Date).ToString('o')) -Encoding UTF8
  }
  else {
    Show-StartNotification -Title '大肥鱼正在启动…' -Body '窗口马上出现，语音引擎会在后台同步加载~'
    $kp = Start-AiriKeeper
    $expectedKeeperPid = $kp.Id
    $spawnedByUs = $true
  }

  $waitServices = @($Services | Where-Object { $_.blocking -ne $false })
  $deadline = (Get-Date).AddSeconds([Math]::Max($TimeoutSec, 30) + 60)
  $pending = @($waitServices)
  while ((Get-Date) -lt $deadline) {
    $pending = @($waitServices | Where-Object { -not (Test-SpecReady -Spec $_) })
    if ($pending.Count -eq 0) { break }
    $nowKeeper = Get-KeeperPid
    if ($expectedKeeperPid -gt 0 -and $nowKeeper -ne $expectedKeeperPid) {
      if ($nowKeeper -gt 0) {
        # Someone else's stop+start won the race while we waited. Their keeper owns the ports
        # now, so adopt it and keep waiting instead of aborting a start that is already happening.
        Write-Log ('start: keeper changed during wait (expected ' + $expectedKeeperPid + ', now ' + $nowKeeper + ') - adopting the running keeper')
        $expectedKeeperPid = $nowKeeper
        $spawnedAt = (Get-Date)
        $spawnedByUs = $false
      }
      else {
        $stNow = Read-State
        $wasShutdown = ($stNow -and ($stNow.status -eq 'stopping' -or $stNow.status -eq 'stopped'))
        if (!$Recovery -and (-not $didRespawnAfterShutdown) -and ((-not $spawnedByUs) -or $wasShutdown -or $hadStopMarker)) {
          Write-Log ('start: previous keeper pid ' + $expectedKeeperPid + ' finished exiting - spawning a fresh keeper')
          Start-Sleep -Milliseconds 500
          Remove-Item $StateFile -Force -ErrorAction SilentlyContinue
          $kp = Start-AiriKeeper
          $expectedKeeperPid = $kp.Id
          $spawnedAt = (Get-Date).AddSeconds(-3)
          $deadline = (Get-Date).AddSeconds([Math]::Max($TimeoutSec, 30) + 60)
          $didRespawnAfterShutdown = $true
          $spawnedByUs = $true
          continue
        }
        Write-Log ('start: keeper pid ' + $expectedKeeperPid + ' disappeared during the wait (no stop record from us) - aborting this start')
        Show-Ledger
        return 1
      }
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

  if ($companionWasReady) {
    $stAfter = Read-State
    $afterDesktop = if ($stAfter -and $stAfter.desktop) { [string]$stAfter.desktop } else { '' }
    if ($callerDesktop -eq 'Default' -or ($afterDesktop -and $afterDesktop -eq $callerDesktop)) {
      Invoke-RaiseCompanion
    }
  }

  $asyncWarming = @($Services | Where-Object { $_.blocking -eq $false -and -not (Test-SpecReady -Spec $_) } | ForEach-Object { $_.name })
  if ($asyncWarming.Count -gt 0) {
    Write-Log ('start: core ports ready (warming in background: ' + ($asyncWarming -join ', ') + ')')
  }
  else {
    Write-Log 'start: all ports ready'
  }
  Show-Ledger
  return 0
}

function Invoke-Stop {
  param([bool]$Restart = $false)
  $st = Read-State
  $keeperPid = Get-KeeperPid
  Write-Log ('stop: keeper pid=' + $keeperPid)
  # Tell the keeper a stop is in progress BEFORE any service dies. Without this the
  # health watch can restart tts/stt/edge between the kill and the keeper shutdown,
  # leaving a fresh listener behind (the job would kill it, but the port check races).
  Set-Content -Path $StopReq -Value ((Get-Date).ToString('o')) -Encoding UTF8
  # And record WHO wanted it down: the watchdog reads this marker and refuses to resurrect
  # a stack the user closed on purpose. A restart is not an exit, so it skips the marker.
  if ($Restart) { Write-Log 'stop: restart requested - no intentional-stop marker' }
  else {
    Write-IntentionalStop -Source '-Action stop'
    Write-Log ('stop: intentional marker written -> ' + $StopIntent)
  }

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
      Reap-PortTree -Port 18810 -Why 'headless-server survived companion will-quit'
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
    if ($p.CommandLine -and (Test-KillableProcess -Proc $p) -and ($p.CommandLine -match 'airi\\apps\\companion' -or $p.CommandLine -match 'airi\\apps\\headless-server' -or $p.CommandLine -match 'sapi-tts-server\.mjs' -or $p.CommandLine -match 'stt-server\.py' -or $p.CommandLine -match 'edge-tts-worker\.py' -or $p.CommandLine -match 'oc-brain\.mjs' -or $p.CommandLine -match 'api_v2\.py' -or $p.CommandLine -match 'opencode2api\.exe')) {
      $left += [pscustomobject]@{ pid = [int]$p.ProcessId; inJob = (Test-InJob -Job $hJob -TargetPid ([int]$p.ProcessId)); cmd = $p.CommandLine }
    }
  }
  if ($hJob -ne [IntPtr]::Zero) { [AiriJob]::CloseHandle($hJob) | Out-Null }

  $survivors = @()
  if ($st -and $st.services) {
    foreach ($s in @($st.services)) {
      if (-not $s.pid) { continue }
      if (-not (Get-Process -Id ([int]$s.pid) -ErrorAction SilentlyContinue)) { continue }
      if ($s.keep) { continue }   # adopted/keep services outlive a stop by design - not survivors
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
  Write-Host ('{0,-10} {1,-6} {2,-8} {3,-8} {4,-9} {5,-7} {6,-10} {7,-6} {8,-7} {9,-12} {10}' -f 'SERVICE', 'PORT', 'PORT_PID', 'RECORDED_PID', 'RECORD_STATUS', 'PPID', 'IN-JOB', 'LISTENING', 'HEALTH', 'OWNER', 'NOTE')
  foreach ($spec in $Services) {
    $rec = $null
    if ($st -and $st.services) { $rec = @($st.services) | Where-Object { $_.name -eq $spec.name } | Select-Object -First 1 }
    $recordedPid = 0
    if ($rec -and $rec.pid) { $recordedPid = [int]$rec.pid }
    $portOwner = Get-PortOwnerStatus -Port $spec.port
    $portPid = 0
    $recordStatus = 'NO_RECORD'
    if ($rec) {
      if ($portOwner.known) {
        $recordProcess = $null
        if ($recordedPid -gt 0) { $recordProcess = Get-ProcessRecord -ProcessId $recordedPid }
        if ($recordedPid -gt 0 -and -not $recordProcess) { $recordStatus = 'STALE' }
        elseif ($portOwner.pid -gt 0 -and $recordedPid -eq $portOwner.pid) {
          if ([string]::IsNullOrWhiteSpace([string]$rec.created) -or [string]::IsNullOrWhiteSpace([string]$rec.exe)) { $recordStatus = 'PID_ONLY' }
          elseif (Test-RecordOwns -Record $rec) { $recordStatus = 'MATCH' }
          else { $recordStatus = 'MISMATCH' }
        }
        elseif ($recordedPid -gt 0) { $recordStatus = 'MISMATCH' }
        else { $recordStatus = 'NO_RECORD' }
      }
      else { $recordStatus = 'UNKNOWN' }
    }
    if ($portOwner.known) { $portPid = [int]$portOwner.pid }
    $pidDisplay = if (-not $portOwner.known) { 'UNKNOWN' } elseif ($portPid -gt 0) { $portPid } else { '-' }
    $recordedDisplay = if ($recordedPid -gt 0) { $recordedPid } else { '-' }

    $ppid = '-'
    if ($portOwner.known -and $portPid -gt 0) {
      $ci = Get-CimInstance Win32_Process -Filter ("ProcessId=" + $portPid) -ErrorAction SilentlyContinue
      if ($ci) { $ppid = [int]$ci.ParentProcessId }
    }
    $inJob = '-'
    if ($portOwner.known -and $portPid -gt 0) {
      $inJob = Test-InJob -Job $hJob -TargetPid $portPid
      if ($rec -and $rec.adopted -and $recordStatus -eq 'MATCH') { $inJob = 'adopted' }
    }
    $listening = Test-Port -Port $spec.port
    $health = '-'
    if ($spec.health) { if (Test-Health -Port $spec.port -Path $spec.health) { $health = 'ok' } else { $health = 'FAIL' } }
    elseif ($listening) { $health = 'tcp' }

    # OWNER answers the question the whitelist asks: would a cleanup kill this pid?
    $owner = '-'
    if ($portOwner.known -and $portPid -gt 0) {
      if ($spec.keep) { $owner = 'keep' }
      else {
        $tp = Get-ProcessRecord -ProcessId $portPid
        if ($tp -and (Test-KillableProcess -Proc $tp)) { $owner = 'killable' } else { $owner = 'UNKNOWN' }
      }
    }

    Write-Host ('{0,-10} {1,-6} {2,-8} {3,-8} {4,-9} {5,-7} {6,-10} {7,-6} {8,-7} {9,-12} {10}' -f $spec.name, $spec.port, $pidDisplay, $recordedDisplay, $recordStatus, $ppid, $inJob, $listening, $health, $owner, $spec.note)
  }
  # 18810 belongs to the companion, not to this ledger, but a stray would still surprise
  # whoever reads status, so show its holder and whether cleanup would touch it.
  if (Test-Port -Port 18810) {
    $headlessOwner = Get-PortOwnerStatus -Port 18810
    $hp = if ($headlessOwner.known -and $headlessOwner.pid -gt 0) { [int]$headlessOwner.pid } else { 'UNKNOWN' }
    $hin = 'UNKNOWN'
    $howner = 'UNKNOWN'
    if ($headlessOwner.known -and $headlessOwner.pid -gt 0) {
      $hin = Test-InJob -Job $hJob -TargetPid $headlessOwner.pid
      $hproc = Get-ProcessRecord -ProcessId $headlessOwner.pid
      if ($hproc -and (Test-KillableProcess -Proc $hproc)) { $howner = 'killable' }
    }
    Write-Host ('{0,-10} {1,-6} {2,-7} {3,-7} {4,-7} {5,-10} {6,-6} {7,-9} {8}' -f 'headless', 18810, $hp, '-', $hin, $true, 'tcp', $howner, 'companion-spawned')
  }
  if ($hJob -ne [IntPtr]::Zero) { [AiriJob]::CloseHandle($hJob) | Out-Null }
  Write-Host ''
}

# --------------------------------------------------------------------------- watchdog
# One pass per invocation: Task Scheduler runs this every minute. The rules, in order:
#   1. an intentional-stop marker means the user closed the stack - never resurrect it
#      (the marker lasts until an explicit start or reset);
#   2. a dead stack is "no keeper AND no owned port". Either one alive means the keeper is
#      still in charge, and a single service dying is the health watch's job, not ours;
#   3. three failed starts in a row -> 10 minutes of silence, recorded in watchdog.degraded.
# schtasks writes its failures to stderr, and this script runs with EAP=Stop, which would turn
# "task not found" into a terminating error. Run it with Continue and hand back only the code.
function Invoke-Schtasks {
  param([string[]]$ArgList)
  $prev = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  try { & schtasks.exe @ArgList > $null 2>&1; return $LASTEXITCODE }
  catch { return 1 }
  finally { $ErrorActionPreference = $prev }
}

# A recovery lease belongs to one desktop session. It does not enable login startup.
function Get-DesktopStamp {
  $sessionId = (Get-Process -Id $PID).SessionId
  $shell = Get-Process -Name explorer -ErrorAction SilentlyContinue | Where-Object { $_.SessionId -eq $sessionId } | Sort-Object StartTime | Select-Object -First 1
  if (!$shell) { return '' }
  return "$sessionId/$($shell.Id)/$($shell.StartTime.ToUniversalTime().Ticks)"
}
function Set-RecoveryLease {
  $stamp = Get-DesktopStamp
  if (!$stamp) { return }
  Set-Content -LiteralPath (Join-Path $StateDir 'desktop.lease') -Value $stamp -Encoding Ascii
}
function Test-RecoveryLease {
  if ((Test-Path $StopIntent) -or (Test-Path $StopReq)) { return $false }
  $file = Join-Path $StateDir 'desktop.lease'
  if (!(Test-Path $file)) { return $false }
  $stamp = Get-DesktopStamp
  return ($stamp -and $stamp -eq (Get-Content -LiteralPath $file -TotalCount 1))
}
function Test-RecoveryBudget {
  $path = Join-Path $StateDir 'recovery-attempts.json'
  $now = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
  $recent = @()
  if (Test-Path $path) {
    $recent = @((Get-Content $path -Raw | ConvertFrom-Json) | Where-Object { [long]$_ -gt $now - 600 })
  }
  if ($recent.Count -ge 3) { return $false }
  ConvertTo-Json -InputObject @($recent + $now) -Compress | Set-Content -LiteralPath $path -Encoding Ascii
  return $true
}
function Watch-KeeperExit {
  param([int]$KeeperId)
  try {
    $proc = Get-Process -Id $KeeperId -ErrorAction Stop
    $null = $proc.Handle
    $created = $proc.StartTime.ToString('o')
    $file = Join-Path $StateDir 'watch-owner.txt'
    if (!(Test-Path $file) -or (Get-Content $file -Raw).Trim() -ne "$KeeperId/$created") {
      $parentId = (Get-CimInstance Win32_Process -Filter "ProcessId=$KeeperId").ParentProcessId
      Write-WatchLog "watching pid=$KeeperId created=$created parent=$parentId session=$($proc.SessionId)"
      Set-Content $file "$KeeperId/$created" -Encoding Ascii
    }
    if ($proc.WaitForExit(55000)) {
      Write-WatchLog ("keeper exited pid=$KeeperId created=$created exit=$($proc.ExitCode) time=$($proc.ExitTime.ToString('o'))")
      return $true
    }
    return $false
  } catch {
    Write-WatchLog ('keeper monitor: ' + $_.Exception.Message)
    return $true
  }
}
function Invoke-SessionWatch {
  if (!(Test-RecoveryLease)) { return 0 }
  $gate = New-Object System.Threading.Mutex($false, 'Local\AiriSessionRecovery')
  $held = $false
  try {
    try { $held = $gate.WaitOne(0) } catch [System.Threading.AbandonedMutexException] { $held = $true }
    if (!$held) { return 0 }
    $keeper = Get-KeeperPid
    if ($keeper -gt 0) {
      if (!(Watch-KeeperExit $keeper)) { return 0 }
      Start-Sleep -Seconds 3
    }
    if (!(Test-RecoveryLease) -or (Get-KeeperPid) -gt 0) { return 0 }
    $ledger = Read-State
    if ($ledger -and $ledger.status -in @('stopping','stopped')) { return 0 }
    return (Invoke-Watchdog -Enable 'true')
  } finally {
    if ($held) { $gate.ReleaseMutex() }
    $gate.Dispose()
  }
}

function Test-QuitReceipt {
  param([int]$CompanionPid, [datetime]$Since)
  try {
    $r = Get-Content (Join-Path $StateDir 'companion-quit.json') -Raw -ErrorAction Stop | ConvertFrom-Json -ErrorAction Stop
    return ([int]$r.pid -eq $CompanionPid -and [DateTimeOffset]::FromUnixTimeMilliseconds([long]$r.at).UtcDateTime -ge $Since.ToUniversalTime())
  } catch { return $false }
}

function Invoke-Watchdog {
  param([string]$Enable = 'true', [switch]$ClearIntent)
  # -File hands $false over as the literal string, so parse it instead of binding [bool].
  $on = @('false', '0', 'no', '$false') -notcontains $Enable.ToLower()
  $task = $WatchTaskName
  $exe = Join-Path $env:WINDIR 'System32\WindowsPowerShell\v1.0\powershell.exe'
  $tr = '"' + $exe + '" -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "' + $Self + '" -Action watchdog'

  $exists = ((Invoke-Schtasks @('/Query', '/TN', $task)) -eq 0)

  if (-not $on) {
    if ($exists) {
      $code = Invoke-Schtasks @('/Delete', '/TN', $task, '/F')
      if ($code -eq 0) { Write-WatchLog 'watchdog disabled: scheduled task removed' }
      else { Write-WatchLog ('watchdog disabled: removing the task failed (schtasks exit ' + $code + ')') }
    }
    else { Write-WatchLog 'watchdog disabled: no scheduled task was registered' }
    Remove-Item $WatchState -Force -ErrorAction SilentlyContinue
    return 0
  }

  if (-not $exists) {
    $code = Invoke-Schtasks @('/Create', '/TN', $task, '/TR', $tr, '/SC', 'MINUTE', '/MO', '1', '/F')
    if ($code -eq 0) { Write-WatchLog ('watchdog: registered scheduled task "' + $task + '" (every 1 minute)') }
    else { Write-WatchLog ('watchdog: registering the task failed (schtasks exit ' + $code + ')') }
  }

  if ($ClearIntent) {
    # Explicit override: with the marker persistent, this and a successful start are the only ways out.
    if (Test-Path $StopIntent) {
      Remove-Item $StopIntent -Force -ErrorAction SilentlyContinue
      Write-WatchLog 'intentional marker cleared by -ClearIntent'
    }
    else { Write-WatchLog '-ClearIntent given but no marker was present' }
  }

  if (Test-Path $StopIntent) {
    $txt = (Get-Content $StopIntent -Raw -ErrorAction SilentlyContinue)
    $first = ''
    if ($txt) { $first = (($txt -split "`r?`n") | Where-Object { $_.Trim() } | Select-Object -First 1) }
    # The marker never expires: someone who closed the stack at lunch is not asking for it back
    # at six. Only a successful start/restart or -ClearIntent removes it, nothing else.
    Write-WatchLog ('skip (intentional stop at ' + $first + ') - marker persists until an explicit start')
    return 0
  }

  $keeper = Get-KeeperPid
  $open = @($Services | Where-Object { -not $_.keep -and (Test-Port -Port $_.port) })
  if ($keeper -eq 0 -and $open.Count -gt 0) {
    # The keeper is gone but some service outlived it: killing the keeper closes the job and
    # normally takes the tree, yet a detached grandchild can survive. Reclaim only when every
    # orphan is whitelist-eligible, so an unknown listener on our port is never killed.
    $foreign = @()
    foreach ($s in $open) {
      $op = Get-PortOwner -Port $s.port
      if (-not (Test-SpecOwner -Spec $s -OwnerPid $op)) { $foreign += ($s.name + ':' + $s.port + ' pid=' + $op) }
    }
    if ($foreign.Count -gt 0) {
      Write-WatchLog ('keeper is gone but port(s) are held outside the whitelist: ' + ($foreign -join ', ') + ' - not starting')
      return 1
    }
    Write-WatchLog ('keeper is gone and ' + $open.Count + ' service listener(s) outlived it (all whitelist-eligible) - starting to reclaim')
  }
  elseif ($keeper -gt 0 -or $open.Count -gt 0) {
    Write-WatchLog ('alive: keeper=' + $keeper + ' open=' + $open.Count + ' - no action')
    return 0
  }

  $fails = 0
  $next = $null
  if (Test-Path $WatchState) {
    try {
      $ws = Get-Content $WatchState -Raw -Encoding UTF8 | ConvertFrom-Json
      if ($ws.failures) { $fails = [int]$ws.failures }
      if ($ws.nextAttempt) { $next = [datetime]$ws.nextAttempt }
    } catch { $fails = 0; $next = $null }
  }
  if ($next -and ((Get-Date) -lt $next)) {
    Write-WatchLog ('backoff until ' + $next.ToString('HH:mm:ss') + ' - no action (failures=' + $fails + ')')
    return 1
  }

  if (!(Test-RecoveryLease) -or (Get-KeeperPid) -gt 0) { return 0 }
  if (!(Test-RecoveryBudget)) { Write-WatchLog 'Recovery capped at three starts in ten minutes'; return 1 }
  Write-WatchLog 'keeper missing, starting in background'
  $rc = 1
  try { $rc = Invoke-Start -Recovery } catch { Write-WatchLog ('start threw: ' + $_.Exception.Message) }
  if ($rc -eq 0) {
    Remove-Item $WatchState -Force -ErrorAction SilentlyContinue
    Remove-Item $WatchDegraded -Force -ErrorAction SilentlyContinue
    Write-WatchLog 'started ok'
    return 0
  }

  $fails++
  if ($fails -ge 3) {
    $next = (Get-Date).AddMinutes(10)
    Set-Content -Path $WatchDegraded -Value ('watchdog: ' + (Get-Date).ToString('o') + ' three consecutive start failures - backing off for 10 minutes') -Encoding UTF8
    Write-WatchLog ('3 consecutive start failures - backing off 10 minutes (watchdog.degraded written)')
  }
  else { Write-WatchLog ('start failed (attempt ' + $fails + ' of 3)') }
  $wsOut = [pscustomobject]@{ failures = $fails; nextAttempt = ($(if ($next) { $next.ToString('o') } else { $null })); updated = (Get-Date).ToString('o') }
  $wsOut | ConvertTo-Json | Set-Content -Path $WatchState -Encoding UTF8
  return 1
}

# --------------------------------------------------------------------------- dispatch
switch ($Action) {
  'run' { exit (Invoke-Keeper) }
  'start' { exit (Invoke-Start) }
  'stop' { exit (Invoke-Stop) }
  'restart' {
    $rc = Invoke-Stop -Restart $true
    Start-Sleep -Seconds 2
    $rc2 = Invoke-Start
    exit ([Math]::Max($rc, $rc2))
  }
  'watchdog' {
    if (!$ClearIntent -and $Enable -in @('true','1','yes','$true')) { exit (Invoke-SessionWatch) }
    exit (Invoke-Watchdog -Enable $Enable -ClearIntent:$ClearIntent) }
  default { Show-Ledger; exit 0 }
}
