$ErrorActionPreference = 'SilentlyContinue'
$samples = (Get-Counter '\Network Interface(*)\Bytes Received/sec' -MaxSamples 2).CounterSamples
$samples | Where-Object { $_.CookedValue -gt 50000 } | Sort-Object CookedValue -Descending |
  Select-Object -First 6 InstanceName, @{n='RecvMBps';e={[math]::Round($_.CookedValue/1MB,2)}} |
  Format-Table -AutoSize
