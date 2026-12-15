# Start the local Hy-MT3-1.8B XDNA 2 NPU translation server (TriHelix v1.0.3 · port 8082).
# Zero-config: auto-downloads TriHelix v1.0.3 + kernels and Hy-MT3-1.8B-v2.xdna (1.45 GB) on first run.
# Usage: .\start.ps1 [-Foreground]

param([switch]$Foreground)

$ErrorActionPreference = "Stop"
$RepoRoot = $PSScriptRoot
$ConfFile = Join-Path $RepoRoot "recipe.conf"
$LogFile = Join-Path $RepoRoot ".serve.log"
$ErrFile = Join-Path $RepoRoot ".serve.err.log"
$PidFile = Join-Path $RepoRoot ".serve.pid"

if (Test-Path $ConfFile) {
    Get-Content $ConfFile | ForEach-Object {
        $line = $_.Trim()
        if ($line -and -not $line.StartsWith("#")) {
            $idx = $line.IndexOf("=")
            if ($idx -gt 0) {
                $k = $line.Substring(0, $idx).Trim()
                $v = $line.Substring($idx + 1).Trim().Trim('"').Trim("'")
                if (-not [System.Environment]::GetEnvironmentVariable($k, "Process")) {
                    [System.Environment]::SetEnvironmentVariable($k, $v, "Process")
                }
            }
        }
    }
}

function Get-Cfg($names, $default) {
    foreach ($n in $names) {
        $v = [System.Environment]::GetEnvironmentVariable($n, "Process")
        if ($v) { return $v }
    }
    return $default
}

$HostAddr = Get-Cfg @("HOST") "127.0.0.1"
$Port = Get-Cfg @("PORT") "8082"
$TriHelixVersion = Get-Cfg @("TRIHELIX_VERSION") "v1.0.3"
$ModelDir = Get-Cfg @("MODEL_DIR") (Join-Path $RepoRoot "models\hy-mt3-1.8b")
$HfXdnaRepo = Get-Cfg @("HF_XDNA_REPO") "hutubros-lab/Hy-MT3-1.8B-XDNA2"
$HfXdnaFile = Get-Cfg @("HF_XDNA_FILE") "Hy-MT3-1.8B-v2.xdna"
$AutoDownload = Get-Cfg @("AUTO_DOWNLOAD") "1"
$Backend = Get-Cfg @("BACKEND") "auto"

$env:ZIG_XDNA_CTX = Get-Cfg @("CTX", "ZIG_XDNA_CTX") "8192"
$env:ZIG_XDNA_HYMT_FAST_DECODE = Get-Cfg @("FAST_DECODE", "ZIG_XDNA_HYMT_FAST_DECODE") "1"

try {
    $resp = Invoke-RestMethod -Uri "http://127.0.0.1:${Port}/health" -TimeoutSec 1
    if ($resp.engine -eq "trihelix") {
        Write-Host "[translate] Already running at http://127.0.0.1:${Port}/v1 -> $($resp | ConvertTo-Json -Compress)"
        exit 0
    }
} catch {}

# 1. Locate or auto-download TriHelix v1.0.3 bundle
$Exe = Get-Cfg @("TRIHELIX_BIN") ""
if (-not $Exe) {
    foreach ($cand in @(
        (Join-Path $RepoRoot "bin\trihelix.exe"),
        $(if ($env:TRIHELIX_HOME) { Join-Path $env:TRIHELIX_HOME "bin\trihelix.exe" } else { "" })
    )) {
        if ($cand -and (Test-Path $cand)) { $Exe = $cand; break }
    }
}
if (-not $Exe -and $AutoDownload -eq "1") {
    $bundleUrl = "https://github.com/Mikehutu/trihelix/releases/download/${TriHelixVersion}/trihelix-win-x64.zip"
    $tmpZip = Join-Path $RepoRoot ".trihelix-win-x64.zip"
    Write-Host "[translate] Downloading TriHelix ${TriHelixVersion} (Windows x64 + XDNA 2 kernels)..."
    & curl.exe -fL --progress-bar "$bundleUrl" -o "$tmpZip"
    if ($LASTEXITCODE -ne 0) { throw "Failed to download TriHelix bundle (exit $LASTEXITCODE)" }
    Expand-Archive -Path $tmpZip -DestinationPath $RepoRoot -Force
    Remove-Item -Force $tmpZip -ErrorAction SilentlyContinue
    $Exe = Join-Path $RepoRoot "bin\trihelix.exe"
}
if (-not $Exe -or -not (Test-Path $Exe)) {
    Write-Error "TriHelix binary not found. Set TRIHELIX_BIN or AUTO_DOWNLOAD=1."
    exit 1
}

if (-not $env:HRX_DLL) {
    $dllCand = Join-Path (Split-Path $Exe -Parent) "hrx.dll"
    if (Test-Path $dllCand) { $env:HRX_DLL = $dllCand }
}

# 2. Pick NPU kernels vs CPU backend
$NpuArg = "cpu"
if ($Backend -ne "cpu") {
    $b4 = Get-Cfg @("ZIG_XDNA_UNIV_B4_DIR") (Join-Path $RepoRoot "kernels\build-univ-b4")
    if (Test-Path (Join-Path $b4 "universal_int4_b4.xclbin")) { $NpuArg = $b4 }
    $b16 = Get-Cfg @("ZIG_XDNA_UNIV_B16_DIR") (Join-Path $RepoRoot "kernels\build-univ-b16")
    if (Test-Path (Join-Path $b16 "universal_int4_b16.xclbin")) { $env:ZIG_XDNA_UNIV_B16_DIR = $b16 }
}

# 3. Locate or auto-download Hy-MT3-1.8B-v2.xdna (or auto-forge if HYMT_GGUF is set)
$ModelFile = Get-Cfg @("HYMT_MODEL") (Join-Path $ModelDir $HfXdnaFile)
if (-not (Test-Path $ModelFile)) {
    $GgufFile = Get-Cfg @("HYMT_GGUF") ""
    $ForgeExe = Join-Path (Split-Path $Exe -Parent) "trihelix-forge.exe"
    if ($GgufFile -and (Test-Path $GgufFile) -and (Test-Path $ForgeExe)) {
        New-Item -ItemType Directory -Force -Path (Split-Path $ModelFile -Parent) | Out-Null
        Write-Host "[translate] Auto-forging $ModelFile from $GgufFile (~30s)..."
        & $ForgeExe quantize $GgufFile $ModelFile
    } elseif ($AutoDownload -eq "1") {
        New-Item -ItemType Directory -Force -Path (Split-Path $ModelFile -Parent) | Out-Null
        $url = "https://huggingface.co/${HfXdnaRepo}/resolve/main/${HfXdnaFile}"
        Write-Host "[translate] Downloading $HfXdnaFile (1.45 GB) from $HfXdnaRepo..."
        & curl.exe -fL -C - --progress-bar "$url" -o "$ModelFile.part"
        if ($LASTEXITCODE -ne 0) { throw "Model download failed with exit $LASTEXITCODE" }
        Move-Item -Force "$ModelFile.part" "$ModelFile"
    } else {
        Write-Error "Missing $ModelFile. Set AUTO_DOWNLOAD=1 or HYMT_MODEL."
        exit 1
    }
}

if ($Foreground) {
    & $Exe serve-hymt $NpuArg $ModelFile $Port $HostAddr
    exit $LASTEXITCODE
}

Write-Host "[translate] Starting Hy-MT3-1.8B on http://${HostAddr}:${Port}/v1 (backend=$NpuArg)..."
$proc = Start-Process -FilePath $Exe `
    -ArgumentList "serve-hymt", "`"$NpuArg`"", "`"$ModelFile`"", $Port, $HostAddr `
    -WindowStyle Hidden `
    -PassThru `
    -RedirectStandardOutput $LogFile `
    -RedirectStandardError $ErrFile
$proc.Id | Out-File -FilePath $PidFile -Encoding ascii

for ($i = 0; $i -lt 30; $i++) {
    try {
        $resp = Invoke-RestMethod -Uri "http://127.0.0.1:${Port}/health" -TimeoutSec 1
        Write-Host "[translate] READY at http://127.0.0.1:${Port}/v1 -> $($resp | ConvertTo-Json -Compress)"
        Write-Host "[translate] Stop anytime with: .\stop.ps1"
        exit 0
    } catch {
        Start-Sleep -Seconds 1
    }
}
Write-Error "[translate] Timed out waiting for /health on port $Port. Check $LogFile"
exit 1
