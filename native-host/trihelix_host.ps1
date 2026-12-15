# TriHelix Translate — Windows Chrome/Edge/Brave Native Messaging Host (com.trihelix.translate)
# Implements Chrome's 4-byte little-endian length-prefixed UTF-8 JSON stdio protocol.
# Zero stdout pollution: all host messages go strictly through OpenStandardOutput().

$ErrorActionPreference = "Stop"
$HostDir = $PSScriptRoot
$RepoRoot = Split-Path -Parent $HostDir
$ConfFile = Join-Path $RepoRoot "recipe.conf"
$PidFile = Join-Path $RepoRoot ".serve.pid"
$LogFile = Join-Path $RepoRoot ".serve.log"
$ErrFile = Join-Path $RepoRoot ".serve.err.log"

$InStream = [System.Console]::OpenStandardInput()
$OutStream = [System.Console]::OpenStandardOutput()
$Utf8 = New-Object System.Text.UTF8Encoding($false)

function Read-ExactBytes([System.IO.Stream]$stream, [int]$count) {
    $buf = New-Object byte[] $count
    $offset = 0
    while ($offset -lt $count) {
        $n = $stream.Read($buf, $offset, $count - $offset)
        if ($n -le 0) { return $null }
        $offset += $n
    }
    return $buf
}

function Read-NativeMessage() {
    $lenBytes = Read-ExactBytes $InStream 4
    if ($null -eq $lenBytes) { return $null }
    $len = [System.BitConverter]::ToInt32($lenBytes, 0)
    if ($len -le 0 -or $len -gt 1048576) { return $null }
    $payloadBytes = Read-ExactBytes $InStream $len
    if ($null -eq $payloadBytes) { return $null }
    $json = $Utf8.GetString($payloadBytes)
    return ($json | ConvertFrom-Json)
}

function Write-NativeMessage($obj) {
    $json = ($obj | ConvertTo-Json -Compress -Depth 6)
    $bytes = $Utf8.GetBytes($json)
    $lenBytes = [System.BitConverter]::GetBytes([int]$bytes.Length)
    $OutStream.Write($lenBytes, 0, 4)
    $OutStream.Write($bytes, 0, $bytes.Length)
    $OutStream.Flush()
}

function Load-RecipeConfig() {
    $cfg = @{}
    if (Test-Path $ConfFile) {
        Get-Content $ConfFile | ForEach-Object {
            $line = $_.Trim()
            if ($line -and -not $line.StartsWith("#")) {
                $idx = $line.IndexOf("=")
                if ($idx -gt 0) {
                    $k = $line.Substring(0, $idx).Trim()
                    $v = $line.Substring($idx + 1).Trim().Trim('"').Trim("'")
                    $cfg[$k] = $v
                }
            }
        }
    }
    return $cfg
}

function Get-CfgVal($cfg, $names, $defaultVal) {
    foreach ($n in $names) {
        if ($cfg.ContainsKey($n) -and $cfg[$n]) { return $cfg[$n] }
        $ev = [System.Environment]::GetEnvironmentVariable($n, "Process")
        if ($ev) { return $ev }
    }
    return $defaultVal
}

function Probe-Health([string]$port) {
    try {
        $resp = Invoke-RestMethod -Uri "http://127.0.0.1:${port}/health" -TimeoutSec 1
        if ($resp -and $resp.engine -eq "trihelix") { return $resp }
    } catch {}
    return $null
}

function Get-TrackedPid() {
    if (Test-Path $PidFile) {
        $raw = (Get-Content $PidFile -ErrorAction SilentlyContinue | Select-Object -First 1)
        if ($raw -and ($raw.Trim() -match '^\d+$')) {
            return [int]$raw.Trim()
        }
    }
    return $null
}

function Stop-TriHelixServer([string]$port) {
    $stopped = $false
    $tracked = Get-TrackedPid
    if ($tracked) {
        try {
            $p = Get-Process -Id $tracked -ErrorAction SilentlyContinue
            if ($p -and $p.ProcessName -like "trihelix*") {
                Stop-Process -Id $tracked -Force -ErrorAction SilentlyContinue
                $stopped = $true
            }
        } catch {}
        Remove-Item -Force $PidFile -ErrorAction SilentlyContinue
    }
    # Also stop any stray trihelix serve-hymt bound to this exact port
    try {
        $procs = Get-CimInstance Win32_Process -Filter "Name = 'trihelix.exe'" -ErrorAction SilentlyContinue
        foreach ($wp in $procs) {
            if ($wp.CommandLine -and ($wp.CommandLine -match 'serve-hymt') -and ($wp.CommandLine -match "\b$([regex]::Escape($port))\b")) {
                Stop-Process -Id $wp.ProcessId -Force -ErrorAction SilentlyContinue
                $stopped = $true
            }
        }
    } catch {}

    # Wait briefly for port to close
    for ($i = 0; $i -lt 20; $i++) {
        if ($null -eq (Probe-Health $port)) { break }
        Start-Sleep -Milliseconds 50
    }
    return @{ ok = $true; running = $false; stopped = $stopped; port = [int]$port }
}

function Start-TriHelixServer($cfg) {
    $hostAddr = Get-CfgVal $cfg @("HOST") "127.0.0.1"
    $port = Get-CfgVal $cfg @("PORT") "8082"

    $existing = Probe-Health $port
    if ($existing) {
        return @{
            ok = $true
            running = $true
            alreadyRunning = $true
            pid = (Get-TrackedPid)
            port = [int]$port
            startedMs = 0
            health = $existing
        }
    }

    $exe = Get-CfgVal $cfg @("TRIHELIX_BIN") ""
    if (-not $exe) {
        foreach ($cand in @(
            (Join-Path $RepoRoot "bin\trihelix.exe"),
            $(if ($env:TRIHELIX_HOME) { Join-Path $env:TRIHELIX_HOME "bin\trihelix.exe" } else { "" })
        )) {
            if ($cand -and (Test-Path $cand)) { $exe = $cand; break }
        }
    }
    if (-not $exe -or -not (Test-Path $exe)) {
        return @{
            ok = $false
            running = $false
            error = "trihelix.exe not found. Run .\start.ps1 once to auto-download TriHelix v1.0.3 and Hy-MT3-1.8B-v2.xdna."
        }
    }

    $modelDir = Get-CfgVal $cfg @("MODEL_DIR") (Join-Path $RepoRoot "models\hy-mt3-1.8b")
    $modelFile = Get-CfgVal $cfg @("HYMT_MODEL") (Join-Path $modelDir "Hy-MT3-1.8B-v2.xdna")
    if (-not (Test-Path $modelFile)) {
        return @{
            ok = $false
            running = $false
            error = "Hy-MT3-1.8B-v2.xdna not found at $modelFile. Run .\start.ps1 once to download weights."
        }
    }

    $hrxDll = Get-CfgVal $cfg @("HRX_DLL") ""
    if (-not $hrxDll) {
        $dllCand = Join-Path (Split-Path $exe -Parent) "hrx.dll"
        if (Test-Path $dllCand) { $hrxDll = $dllCand }
    }
    if ($hrxDll) { $env:HRX_DLL = $hrxDll }

    $env:ZIG_XDNA_CTX = Get-CfgVal $cfg @("CTX", "ZIG_XDNA_CTX") "8192"
    $env:ZIG_XDNA_HYMT_FAST_DECODE = Get-CfgVal $cfg @("FAST_DECODE", "ZIG_XDNA_HYMT_FAST_DECODE") "1"
    $threads = Get-CfgVal $cfg @("THREADS", "ZIG_XDNA_THREADS") ""
    if ($threads) { $env:ZIG_XDNA_THREADS = $threads }

    $backend = Get-CfgVal $cfg @("BACKEND") "auto"
    $npuArg = "cpu"
    if ($backend -ne "cpu") {
        $b4 = Get-CfgVal $cfg @("ZIG_XDNA_UNIV_B4_DIR") (Join-Path $RepoRoot "kernels\build-univ-b4")
        if (Test-Path (Join-Path $b4 "universal_int4_b4.xclbin")) { $npuArg = $b4 }
        $b16 = Get-CfgVal $cfg @("ZIG_XDNA_UNIV_B16_DIR") (Join-Path $RepoRoot "kernels\build-univ-b16")
        if (Test-Path (Join-Path $b16 "universal_int4_b16.xclbin")) { $env:ZIG_XDNA_UNIV_B16_DIR = $b16 }
    }

    $sw = [System.Diagnostics.Stopwatch]::StartNew()

    # Spawn via Win32_Process.Create so trihelix.exe:
    #  1) inherits ZERO stdin/stdout/stderr pipe handles from the Native Messaging host (instant EOF)
    #  2) runs outside Chrome/Brave's Native Messaging Job Object (survives sendNativeMessage exit)
    #  3) starts completely hidden (ShowWindow = 0) with zero console flash
    $launchCmd = Join-Path $RepoRoot ".serve.launch.cmd"
    $lines = @(
        "@echo off",
        "set `"ZIG_XDNA_CTX=$($env:ZIG_XDNA_CTX)`"",
        "set `"ZIG_XDNA_HYMT_FAST_DECODE=$($env:ZIG_XDNA_HYMT_FAST_DECODE)`""
    )
    if ($hrxDll) { $lines += "set `"HRX_DLL=$hrxDll`"" }
    if ($threads) { $lines += "set `"ZIG_XDNA_THREADS=$threads`"" }
    if ($env:ZIG_XDNA_UNIV_B16_DIR) { $lines += "set `"ZIG_XDNA_UNIV_B16_DIR=$($env:ZIG_XDNA_UNIV_B16_DIR)`"" }
    $lines += "`"$exe`" serve-hymt `"$npuArg`" `"$modelFile`" $port $hostAddr > `"$LogFile`" 2> `"$ErrFile`" < NUL"
    $ascii = New-Object System.Text.UTF8Encoding($false)
    [System.IO.File]::WriteAllLines($launchCmd, $lines, $ascii)

    $startup = New-CimInstance -ClassName Win32_ProcessStartup -Property @{ ShowWindow = [uint16]0 } -ClientOnly
    $createRes = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{
        CommandLine = "cmd.exe /d /c `"$launchCmd`""
        CurrentDirectory = $RepoRoot
        ProcessStartupInformation = $startup
    }
    if ($createRes.ReturnValue -ne 0) {
        return @{ ok = $false; running = $false; error = "Win32_Process.Create failed (code $($createRes.ReturnValue))" }
    }

    # Fast 50ms polling so ~0.6s NPU cold load returns immediately
    for ($i = 0; $i -lt 300; $i++) {
        $h = Probe-Health $port
        if ($h) {
            $sw.Stop()
            $realPid = $null
            try {
                $procs = Get-CimInstance Win32_Process -Filter "Name = 'trihelix.exe'" -ErrorAction SilentlyContinue
                foreach ($wp in $procs) {
                    if ($wp.CommandLine -and ($wp.CommandLine -match 'serve-hymt') -and ($wp.CommandLine -match "\b$([regex]::Escape($port))\b")) {
                        $realPid = [int]$wp.ProcessId
                        break
                    }
                }
            } catch {}
            if ($realPid) {
                [System.IO.File]::WriteAllText($PidFile, "$realPid", $ascii)
            }
            return @{
                ok = $true
                running = $true
                alreadyRunning = $false
                pid = $realPid
                port = [int]$port
                startedMs = [int]$sw.ElapsedMilliseconds
                health = $h
            }
        }
        Start-Sleep -Milliseconds 50
    }

    $errTail = ""
    if (Test-Path $ErrFile) { $errTail = ((Get-Content $ErrFile -Tail 6 -ErrorAction SilentlyContinue) -join " ") }
    if (-not $errTail -and (Test-Path $LogFile)) { $errTail = ((Get-Content $LogFile -Tail 6 -ErrorAction SilentlyContinue) -join " ") }
    return @{ ok = $false; running = $false; error = "Timed out waiting for TriHelix /health on port $port. $errTail" }
}

while ($true) {
    $req = $null
    try {
        $req = Read-NativeMessage
    } catch {
        break
    }
    if ($null -eq $req) { break }

    try {
        $cfg = Load-RecipeConfig
        $port = Get-CfgVal $cfg @("PORT") "8082"
        $cmd = ""
        if ($req.cmd) { $cmd = [string]$req.cmd }

        switch ($cmd) {
            "ping" {
                Write-NativeMessage @{ ok = $true; host = "com.trihelix.translate"; platform = "win32"; port = [int]$port }
            }
            "status" {
                $h = Probe-Health $port
                Write-NativeMessage @{
                    ok = $true
                    running = ($null -ne $h)
                    pid = (Get-TrackedPid)
                    port = [int]$port
                    health = $h
                }
            }
            "start" {
                $res = Start-TriHelixServer $cfg
                Write-NativeMessage $res
            }
            "stop" {
                $res = Stop-TriHelixServer $port
                Write-NativeMessage $res
            }
            default {
                Write-NativeMessage @{ ok = $false; error = "Unknown command: $cmd" }
            }
        }
    } catch {
        Write-NativeMessage @{ ok = $false; error = $_.Exception.Message }
    }
}
