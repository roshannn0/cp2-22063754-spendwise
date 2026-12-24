[CmdletBinding()]
param(
    [System.Net.IPAddress]$LanIp,
    [switch]$BackendOnly
)

$ErrorActionPreference = 'Stop'

if (-not $LanIp) {
    $adapters = [System.Net.NetworkInformation.NetworkInterface]::GetAllNetworkInterfaces()
    $addresses = @(foreach ($adapter in $adapters) {
        if ($adapter.OperationalStatus -ne 'Up' -or $adapter.NetworkInterfaceType -eq 'Loopback') {
            continue
        }

        $properties = $adapter.GetIPProperties()
        $hasGateway = @($properties.GatewayAddresses | Where-Object {
            $_.Address.AddressFamily -eq 'InterNetwork' -and $_.Address.ToString() -ne '0.0.0.0'
        }).Count -gt 0
        $isWifi = $adapter.NetworkInterfaceType -eq 'Wireless80211'
        if (-not ($isWifi -or $hasGateway)) {
            continue
        }

        foreach ($entry in $properties.UnicastAddresses) {
            $address = $entry.Address.ToString()
            if ($entry.Address.AddressFamily -eq 'InterNetwork' -and
                $address -notmatch '^(169\.254\.|127\.|0\.)') {
                [PSCustomObject]@{
                    Address = $entry.Address
                    Priority = if ($isWifi -and $hasGateway) { 0 } elseif ($isWifi) { 1 } else { 2 }
                }
            }
        }
    })
    if ($addresses.Count -eq 0) {
        throw 'No usable LAN IPv4 address was found. Connect the PC to the same network as the phone and try again.'
    }
    $preferred = $addresses | Sort-Object Priority | Select-Object -First 1
    $equallyPreferred = @($addresses | Where-Object { $_.Priority -eq $preferred.Priority } |
        Select-Object -ExpandProperty Address -Unique)
    if ($equallyPreferred.Count -gt 1) {
        throw "More than one LAN address is active: $($equallyPreferred -join ', '). Rerun with -LanIp and the address on the phone's network."
    }
    $LanIp = $preferred.Address
}
if ($LanIp.AddressFamily -ne 'InterNetwork' -or [System.Net.IPAddress]::IsLoopback($LanIp) -or
    $LanIp.ToString() -match '^(169\.254\.|0\.)') {
    throw 'The launcher needs a LAN IPv4 address from the PC network adapter.'
}
$address = $LanIp.ToString()

$frontend = Join-Path $PSScriptRoot 'frontend'
$expo = Join-Path $frontend 'node_modules/expo/bin/cli'
if (-not $BackendOnly) {
    if (-not (Test-Path -LiteralPath $expo -PathType Leaf)) {
        throw 'Expo is missing. Run npm.cmd ci in the frontend folder, then run this launcher again.'
    }
    $node = (Get-Command node.exe -ErrorAction Stop).Source
}
$docker = (Get-Command docker.exe -ErrorAction Stop).Source
$composeFile = Join-Path $PSScriptRoot 'docker-compose.yml'
$compose = @('compose', '--project-directory', $PSScriptRoot, '-f', $composeFile)
$previous = @{
    SPENDWISE_BACKEND_BIND = $env:SPENDWISE_BACKEND_BIND
    SPENDWISE_POSTGRES_BIND = $env:SPENDWISE_POSTGRES_BIND
    EXPO_PUBLIC_API_URL = $env:EXPO_PUBLIC_API_URL
    REACT_NATIVE_PACKAGER_HOSTNAME = $env:REACT_NATIVE_PACKAGER_HOSTNAME
}

try {
    # Let Docker choose an available port on the LAN.
    $env:SPENDWISE_BACKEND_BIND = "${address}:0"
    $env:SPENDWISE_POSTGRES_BIND = '127.0.0.1:0'
    Write-Host "Spendwise LAN address: $address"
    & $docker @compose up -d --build backend
    if ($LASTEXITCODE -ne 0) {
        throw 'Docker could not start the Spendwise backend. Check the Compose error above.'
    }

    $binding = & $docker @compose port backend 8000
    if ($LASTEXITCODE -ne 0 -or ($binding -join '').Trim() -notmatch ':(\d+)$') {
        throw 'Docker did not report a published port for the Spendwise backend.'
    }
    $backendPort = [int]$Matches[1]
    if ($backendPort -lt 1 -or $backendPort -gt 65535) {
        throw 'Docker did not assign a valid backend port.'
    }
    $apiUrl = "http://${address}:$backendPort/api"
    $healthUrl = "$apiUrl/health"
    $deadline = (Get-Date).AddSeconds(90)
    $healthy = $false

    Write-Host "Waiting for Spendwise at $healthUrl"
    do {
        try {
            $health = Invoke-RestMethod -UseBasicParsing -Uri $healthUrl -TimeoutSec 3
            $healthy = $health.status -eq 'ok' -and $health.service -eq 'predictive-budgeting-api'
        } catch {
            $healthy = $false
        }
        if (-not $healthy) { Start-Sleep -Seconds 2 }
    } until ($healthy -or (Get-Date) -ge $deadline)

    if (-not $healthy) {
        & $docker @compose logs --tail 40 backend
        throw "Spendwise did not pass its health check at $healthUrl."
    }
    Write-Host "Spendwise API ready: $apiUrl"
    if ($BackendOnly) { return }

    # Expo needs the published address so the phone can reach the API.
    $env:EXPO_PUBLIC_API_URL = $apiUrl
    $env:REACT_NATIVE_PACKAGER_HOSTNAME = $address
    Push-Location -LiteralPath $frontend
    try {
        & $node $expo start --lan --port 0 --clear
        if ($LASTEXITCODE -ne 0) {
            throw "Expo exited with code $LASTEXITCODE."
        }
    } finally {
        Pop-Location
    }
} finally {
    foreach ($name in $previous.Keys) {
        [Environment]::SetEnvironmentVariable($name, $previous[$name], 'Process')
    }
}
