' AIRI lifecycle watchdog - windowless launcher.
' Runs the watchdog scan with no console window at all (window style 0).
Option Explicit
Dim sh, cmd
Set sh = CreateObject("WScript.Shell")
cmd = "powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File ""E:\AI\airi\tools\airi-lifecycle.ps1"" -Action watchdog"
sh.Run cmd, 0, False