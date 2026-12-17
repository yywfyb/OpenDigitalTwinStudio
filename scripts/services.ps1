# digital-twin-mvp local services manager (Windows)
# Usage:
#   powershell -ExecutionPolicy Bypass -File scripts/services.ps1 start | stop | status
param([string]$Action = "status")

$Root = Split-Path -Parent $PSScriptRoot
$Logs = Join-Path $Root "logs"
New-Item -ItemType Directory -Force -Path $Logs | Out-Null

function Start-Svc($Name, $Script) {
  $pidFile = Join-Path $Logs "$Name.pid"
  if (Test-Path $pidFile) {
    $old = Get-Content $pidFile -ErrorAction SilentlyContinue
    if ($old -and (Get-Process -Id $old -ErrorAction SilentlyContinue)) {
      Write-Host "[$Name] already running (PID $old)"
      return
    }
  }
  $p = Start-Process -FilePath "node" -ArgumentList $Script -WorkingDirectory $Root -WindowStyle Hidden -PassThru `
    -RedirectStandardOutput (Join-Path $Logs "$Name.out.log") `
    -RedirectStandardError (Join-Path $Logs "$Name.err.log")
  $p.Id | Out-File -Encoding ascii $pidFile
  Write-Host "[$Name] started (PID $($p.Id))"
}

function Stop-Svc($Name) {
  $pidFile = Join-Path $Logs "$Name.pid"
  if (Test-Path $pidFile) {
    $procId = Get-Content $pidFile
    if ($procId -and (Get-Process -Id $procId -ErrorAction SilentlyContinue)) {
      Stop-Process -Id $procId -Force
      Write-Host "[$Name] stopped (PID $procId)"
    } else {
      Write-Host "[$Name] not running"
    }
    Remove-Item $pidFile -Force -ErrorAction SilentlyContinue
  } else {
    Write-Host "[$Name] not running"
  }
}

switch ($Action) {
  "start" {
    Start-Svc "viewer" "scripts/serve-viewer.mjs"
    Start-Svc "simulator" "simulator/simulate.js"
  }
  "stop" {
    Stop-Svc "viewer"
    Stop-Svc "simulator"
  }
  "restart" {
    Stop-Svc "viewer"
    Stop-Svc "simulator"
    Start-Sleep -Seconds 1
    Start-Svc "viewer" "scripts/serve-viewer.mjs"
    Start-Svc "simulator" "simulator/simulate.js"
  }
  default {
    foreach ($n in @("viewer", "simulator")) {
      $pidFile = Join-Path $Logs "$n.pid"
      if (Test-Path $pidFile) {
        $procId = Get-Content $pidFile
        if ($procId -and (Get-Process -Id $procId -ErrorAction SilentlyContinue)) {
          Write-Host "[$n] running (PID $procId)"
        } else {
          Write-Host "[$n] not running"
        }
      } else {
        Write-Host "[$n] not running"
      }
    }
  }
}
