# digital-twin-mvp autostart manager (Windows, per-user, no admin required)
# Usage:
#   powershell -ExecutionPolicy Bypass -File scripts/autostart.ps1 install | uninstall | status | test
# Preference: per-user Scheduled Task (At log on). If registration is denied,
# fall back to a hidden VBS launcher in the user's Startup folder.
param([string]$Action = "status")

$Root = Split-Path -Parent $PSScriptRoot
$TaskName = "DigitalTwinMVP-Services"
$StartupDir = Join-Path $env:APPDATA "Microsoft\Windows\Start Menu\Programs\Startup"
$VbsPath = Join-Path $StartupDir "DigitalTwinMVP.vbs"
$PsExe = "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe"
$ArgsLine = "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$Root\scripts\services.ps1`" start"

function Get-TaskInfo {
  try { return Get-ScheduledTask -TaskName $TaskName -ErrorAction Stop } catch { return $null }
}

function Install-All {
  $ok = $false
  try {
    $action = New-ScheduledTaskAction -Execute $PsExe -Argument $ArgsLine -WorkingDirectory $Root
    $trigger = New-ScheduledTaskTrigger -AtLogOn -User "$env:USERDOMAIN\$env:USERNAME"
    $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
      -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1)
    Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Settings $settings `
      -Description "Start digital-twin-mvp viewer and MQTT simulator at logon" -Force | Out-Null
    $ok = $true
    Write-Host "[autostart] scheduled task created: $TaskName"
  } catch {
    Write-Host "[autostart] scheduled task not permitted ($($_.Exception.Message)); using Startup folder instead"
  }
  if (-not $ok) {
    New-Item -ItemType Directory -Force -Path $StartupDir | Out-Null
    $vbs = @"
Set sh = CreateObject("WScript.Shell")
sh.Run "$PsExe $ArgsLine", 0, False
"@
    [System.IO.File]::WriteAllText($VbsPath, $vbs, [System.Text.Encoding]::ASCII)
    Write-Host "[autostart] Startup launcher written: $VbsPath"
  }
}

function Uninstall-All {
  if (Get-TaskInfo) {
    Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
    Write-Host "[autostart] scheduled task removed: $TaskName"
  } else {
    Write-Host "[autostart] no scheduled task"
  }
  if (Test-Path $VbsPath) {
    Remove-Item $VbsPath -Force
    Write-Host "[autostart] Startup launcher removed: $VbsPath"
  } else {
    Write-Host "[autostart] no Startup launcher"
  }
}

function Show-Status {
  if (Get-TaskInfo) {
    $info = Get-ScheduledTaskInfo -TaskName $TaskName
    Write-Host "[autostart] scheduled task present: $TaskName (lastRun=$($info.LastRunTime), lastResult=$($info.LastTaskResult))"
  } elseif (Test-Path $VbsPath) {
    Write-Host "[autostart] Startup launcher present: $VbsPath"
  } else {
    Write-Host "[autostart] not configured"
  }
}

function Invoke-Test {
  if (Get-TaskInfo) {
    Start-ScheduledTask -TaskName $TaskName
    Write-Host "[autostart] triggered scheduled task: $TaskName"
  } elseif (Test-Path $VbsPath) {
    Start-Process -FilePath "wscript.exe" -ArgumentList "`"$VbsPath`"" -WindowStyle Hidden
    Write-Host "[autostart] triggered Startup launcher: $VbsPath"
  } else {
    Write-Host "[autostart] not configured; run 'install' first"
    exit 1
  }
}

switch ($Action) {
  "install"   { Install-All }
  "uninstall" { Uninstall-All }
  "test"      { Invoke-Test }
  default     { Show-Status }
}
