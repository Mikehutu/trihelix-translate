$PidFile = Join-Path $PSScriptRoot ".serve.pid"
if (Test-Path $PidFile) {
    $pidVal = (Get-Content $PidFile -Raw).Trim()
    if ($pidVal) {
        Stop-Process -Id ([int]$pidVal) -Force -ErrorAction SilentlyContinue
        Write-Host "[translate] Stopped TriHelix Translate server (PID $pidVal)."
    }
    Remove-Item -Force -ErrorAction SilentlyContinue $PidFile
} else {
    Write-Host "[translate] No .serve.pid found."
}
