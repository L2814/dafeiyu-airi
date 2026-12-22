param(
  [Parameter(Mandatory = $true)]
  [string]$PayloadPath
)

$ErrorActionPreference = 'Stop'
$utf8 = New-Object System.Text.UTF8Encoding($false)
[Console]::OutputEncoding = $utf8
$OutputEncoding = $utf8

if (-not (Test-Path -LiteralPath $PayloadPath)) {
  Write-Output (@{ ok = $false; error = "Payload not found: $PayloadPath" } | ConvertTo-Json -Compress)
  exit 1
}

$payload = Get-Content -LiteralPath $PayloadPath -Raw -Encoding UTF8 | ConvertFrom-Json
$file = [string]$payload.filePath
if (-not $file -or -not (Test-Path -LiteralPath $file)) {
  Write-Output (@{ ok = $false; error = "Executable not found: $file" } | ConvertTo-Json -Compress)
  exit 2
}

$sp = @{
  FilePath = $file
  PassThru = $true
}

$argList = @($payload.arguments | Where-Object { $null -ne $_ -and [string]$_ -ne '' } | ForEach-Object {
  $s = [string]$_
  if ($s -match '[\s"]') { '"' + ($s -replace '"', '\"') + '"' } else { $s }
})
if ($argList.Count -gt 0) {
  $sp['ArgumentList'] = $argList
}
if ($payload.workingDirectory -and (Test-Path -LiteralPath ([string]$payload.workingDirectory))) {
  $sp['WorkingDirectory'] = [string]$payload.workingDirectory
}
if ($payload.windowStyle) {
  $sp['WindowStyle'] = [string]$payload.windowStyle
}
if ($payload.runAs) {
  $me = [Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()
  if (-not $me.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    $sp['Verb'] = 'RunAs'
  }
}

try {
  $proc = Start-Process @sp
  $pidVal = if ($proc) { $proc.Id } else { $null }
  Write-Output (@{ ok = $true; pid = $pidVal; filePath = $file } | ConvertTo-Json -Compress)
  exit 0
} catch [System.ComponentModel.Win32Exception] {
  $code = $_.Exception.NativeErrorCode
  $msg = $_.Exception.Message
  Write-Output (@{ ok = $false; win32Error = $code; uacCancelled = ($code -eq 1223); error = $msg } | ConvertTo-Json -Compress)
  exit 1
} catch {
  Write-Output (@{ ok = $false; error = $_.Exception.Message } | ConvertTo-Json -Compress)
  exit 1
}
