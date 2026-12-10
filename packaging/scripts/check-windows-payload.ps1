param([Parameter(Mandatory)][string]$AppDirectory)
$ErrorActionPreference='Stop'
$root=(Resolve-Path $AppDirectory).Path
$exe=Join-Path $root 'yijing-divination-desktop.exe'
$node=Join-Path $root 'resources/runtime/node.exe'
if(Get-Process -Name 'yijing-divination-desktop' -ErrorAction SilentlyContinue){throw 'An existing desktop instance is running; refusing to disturb it.'}
$run=New-Item -ItemType Directory -Path (Join-Path ([System.IO.Path]::GetTempPath()) ('yijing-smoke-'+[guid]::NewGuid()))
$env:YIJING_DB_PATH=Join-Path $run.FullName 'smoke.db'
$env:WEBVIEW2_USER_DATA_FOLDER=Join-Path $run.FullName 'webview'
$p=Start-Process -FilePath $exe -WorkingDirectory $root -PassThru
try {
  $limit=(Get-Date).AddSeconds(55)
  do {
    Start-Sleep -Milliseconds 750
    $p.Refresh()
    if($p.HasExited){throw "Desktop exited: $($p.ExitCode)"}
    $child=Get-CimInstance Win32_Process -Filter "ParentProcessId=$($p.Id) AND Name='node.exe'" | Where-Object ExecutablePath -eq $node | Select-Object -First 1
    if($child){
      $port=Get-NetTCPConnection -State Listen -OwningProcess $child.ProcessId -ErrorAction SilentlyContinue | Where-Object LocalAddress -eq '127.0.0.1' | Select-Object -First 1 -ExpandProperty LocalPort
    }
  } until (($port -and $p.MainWindowHandle -ne 0) -or (Get-Date) -gt $limit)
  if(!$port -or !$p.MainWindowHandle){throw 'No verified bundled sidecar listener or desktop window'}
  $health=Invoke-RestMethod "http://127.0.0.1:$port/api/health" -TimeoutSec 5
  $ready=Invoke-RestMethod "http://127.0.0.1:$port/api/ready" -TimeoutSec 5
  if(!$ready.ready -or !$health.ok -or $health.runtimeMode -ne 'desktop' -or !(Test-Path $env:YIJING_DB_PATH)){throw 'Desktop readiness or isolated DB missing'}
  Write-Output "PASS: package payload starts a native window; bundled Node serves localhost:$port; runtimeMode=desktop ready=true isolated SQLite exists"
} finally {
  if(!$p.HasExited){Stop-Process -Id $p.Id; $p.WaitForExit(5000) | Out-Null}
  if($child){Start-Sleep -Seconds 2; if(Get-Process -Id $child.ProcessId -ErrorAction SilentlyContinue){throw 'Sidecar did not exit after host process closed'}}
}
