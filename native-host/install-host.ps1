# Register the TriHelix Translate Native Messaging Host (com.trihelix.translate) for Brave, Chrome, and Edge.
# Allows the browser popup to Start/Stop TriHelix in 0.55s and auto-sleep on idle (no admin rights required).
# Usage: .\native-host\install-host.ps1 [-ExtensionId <32-char-id>]

param(
    [string]$ExtensionId = ""
)

$ErrorActionPreference = "Stop"
$HostDir = $PSScriptRoot
$RepoRoot = Split-Path -Parent $HostDir
$HostCmd = Join-Path $HostDir "trihelix_host.cmd"
$ManifestPath = Join-Path $HostDir "com.trihelix.translate.json"
$HostName = "com.trihelix.translate"

function Find-InstalledExtensionIds() {
    $found = @()
    $userDataDirs = @(
        (Join-Path $env:LOCALAPPDATA "BraveSoftware\Brave-Browser\User Data"),
        (Join-Path $env:LOCALAPPDATA "Google\Chrome\User Data"),
        (Join-Path $env:LOCALAPPDATA "Microsoft\Edge\User Data")
    )
    foreach ($ud in $userDataDirs) {
        if (-not (Test-Path $ud)) { continue }
        $profiles = Get-ChildItem -Path $ud -Directory -ErrorAction SilentlyContinue | Where-Object {
            $_.Name -eq "Default" -or $_.Name -like "Profile *"
        }
        foreach ($prof in $profiles) {
            foreach ($prefName in @("Secure Preferences", "Preferences")) {
                $pf = Join-Path $prof.FullName $prefName
                if (-not (Test-Path $pf)) { continue }
                try {
                    $json = Get-Content -Path $pf -Raw -Encoding UTF8 | ConvertFrom-Json
                    $exts = $json.extensions.settings
                    if (-not $exts) { continue }
                    foreach ($prop in $exts.PSObject.Properties) {
                        $id = $prop.Name
                        $val = $prop.Value
                        $p = ""
                        if ($val.path) { $p = [string]$val.path }
                        $nm = ""
                        if ($val.manifest -and $val.manifest.name) { $nm = [string]$val.manifest.name }
                        if (($p -like "*trihelix-translate*extension*") -or ($nm -like "TriHelix Translate*")) {
                            if ($found -notcontains $id) { $found += $id }
                        }
                    }
                } catch {}
            }
        }
    }
    return $found
}

$ids = @()
if ($ExtensionId) {
    $ids += $ExtensionId.Trim().ToLower()
} else {
    $detected = Find-InstalledExtensionIds
    if ($detected.Count -gt 0) {
        Write-Host "[trihelix-host] Auto-detected TriHelix Translate extension ID(s): $($detected -join ', ')"
        $ids = $detected
    } else {
        Write-Host "Could not auto-detect the extension ID from Brave/Chrome/Edge profiles."
        Write-Host "1. Open brave://extensions (or chrome://extensions) with Developer mode ON."
        Write-Host "2. Copy the 32-letter ID under 'TriHelix Translate'."
        $inputId = Read-Host "Paste Extension ID"
        if (-not $inputId -or $inputId.Trim().Length -lt 16) {
            Write-Error "Invalid Extension ID."
            exit 1
        }
        $ids += $inputId.Trim().ToLower()
    }
}

$origins = @()
foreach ($id in $ids) {
    $origins += "chrome-extension://$id/"
}

$manifestObj = [ordered]@{
    name = $HostName
    description = "TriHelix Translate local XDNA 2 NPU on-demand wake/sleep controller"
    path = $HostCmd
    type = "stdio"
    allowed_origins = $origins
}

$utf8NoBom = New-Object System.Text.UTF8Encoding($false)
[System.IO.File]::WriteAllText($ManifestPath, ($manifestObj | ConvertTo-Json -Depth 4), $utf8NoBom)

$regRoots = @(
    "HKCU:\Software\BraveSoftware\Brave-Browser\NativeMessagingHosts\$HostName",
    "HKCU:\Software\Google\Chrome\NativeMessagingHosts\$HostName",
    "HKCU:\Software\Microsoft\Edge\NativeMessagingHosts\$HostName"
)

foreach ($rk in $regRoots) {
    New-Item -Path $rk -Force | Out-Null
    Set-ItemProperty -Path $rk -Name "(default)" -Value $ManifestPath
}

Write-Host "[trihelix-host] Registered $HostName -> $ManifestPath"
Write-Host "[trihelix-host] Allowed origins: $($origins -join ', ')"
Write-Host "[trihelix-host] Done! Click the reload icon on brave://extensions to activate Start/Stop + Auto-Wake."
