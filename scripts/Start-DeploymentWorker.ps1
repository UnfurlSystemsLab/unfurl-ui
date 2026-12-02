<#
.SYNOPSIS
Starts the dedicated local Docker executor for an existing Studio stack; does not deploy an assembly.
.DESCRIPTION
Adapter: reuses the existing Studio state volume, preserves Java settings without printing them,
and enables the isolated authenticated worker override. Build the current Fabric server/image first.
#>
param(
    [Parameter(Mandatory=$true)][string[]]$Tenants,
    [switch]$SkipImageBuild
)
$ErrorActionPreference = 'Stop'
# Runner: Docker progress uses stderr even on success; native exit status is the authoritative result.
function Invoke-WorkerDocker {
    param([Parameter(Mandatory=$true)][string[]]$Arguments)
    $previous = $ErrorActionPreference
    try {
        $ErrorActionPreference = 'Continue'
        & docker @Arguments 2>&1 | ForEach-Object { Write-Host "$_" }
        $code = $LASTEXITCODE
    } finally { $ErrorActionPreference = $previous }
    if ($code -ne 0) { throw "Worker Docker command failed with exit code $code" }
}
$uiRoot = Split-Path -Parent $PSScriptRoot
$fabricRoot = Join-Path (Split-Path -Parent $uiRoot) 'unfurl-fabric'
if ($Tenants.Count -eq 0 -or ($Tenants | Where-Object { $_ -notmatch '^[a-zA-Z0-9_-]+$' })) {
    throw 'Provide an explicit list of valid tenant IDs.'
}
# Guard: reads only the existing container configuration; values remain local and are never logged.
$configuration = docker inspect unfurl-fabric-studio | ConvertFrom-Json
if ($LASTEXITCODE -ne 0 -or !$configuration) { throw 'Start Studio through Startup.ps1 before enabling the worker.' }
$mount = $configuration[0].Mounts | Where-Object { $_.Destination -eq '/opt/unfurl/fabric/state' -and $_.Type -eq 'volume' }
if (!$mount -or !$mount.Name) { throw 'The existing Studio state must use a named volume.' }
$javaOption = $configuration[0].Config.Env | Where-Object { $_.StartsWith('JAVA_OPTS=') } | Select-Object -First 1
if ($javaOption) { $env:UNFURL_FABRIC_JAVA_OPTS = $javaOption.Substring(10) }
$env:UNFURL_FABRIC_IMAGE = 'unfurl-fabric-studio:local'
$env:UNFURL_WORKER_VOLUME = $mount.Name
$env:UNFURL_WORKER_TENANTS = $Tenants -join ','
if (!$SkipImageBuild) {
    Invoke-WorkerDocker -Arguments @('build', '-f', (Join-Path $fabricRoot 'Dockerfile.worker'), '-t', 'unfurl-deployment-worker:local', $fabricRoot)
}
$composeArguments = @('compose', '-f', 'docker-compose.dependencies.yml', '-f', 'docker-compose.worker.yml')
$services = @('unfurl-fabric', 'unfurl-deployment-worker')
$kubernetesSettings = Join-Path $uiRoot '.startup/kubernetes-worker.json'
if (Test-Path -LiteralPath $kubernetesSettings) {
    & (Join-Path $PSScriptRoot 'Import-KubernetesWorkerSettings.ps1') -SettingsFile $kubernetesSettings
    $composeArguments += @('-f', 'docker-compose.kubernetes-worker.yml')
    $services += 'unfurl-kubernetes-worker'
}
# Adapter: opt-in functional execution networking and public route bindings survive ordinary worker restarts.
$functionalCompose = Join-Path $uiRoot '.startup/functional-tests.compose.json'
if (Test-Path -LiteralPath $functionalCompose) { $composeArguments += @('-f', $functionalCompose) }
Push-Location $uiRoot
try {
    Invoke-WorkerDocker -Arguments ($composeArguments + @('up', '-d', '--wait', '--wait-timeout', '100', '--pull', 'never') + $services)
} finally { Pop-Location }
# Repository: persist explicit non-secret platform installation settings so normal startup keeps the worker binding.
$startupRoot = Join-Path $uiRoot '.startup'
New-Item -ItemType Directory -Path $startupRoot -Force | Out-Null
$settings = @{ tenants = @($Tenants); volume = $env:UNFURL_WORKER_VOLUME; studioImage = $env:UNFURL_FABRIC_IMAGE;
    workerImage = $(if ($env:UNFURL_WORKER_IMAGE) { $env:UNFURL_WORKER_IMAGE } else { 'unfurl-deployment-worker:local' }) }
[System.IO.File]::WriteAllText((Join-Path $startupRoot 'deployment-worker.json'), ($settings | ConvertTo-Json -Depth 4), [System.Text.UTF8Encoding]::new($false))
Write-Host 'Worker started. In Manage environments, set executionWorker to local-docker, save, and refresh the emit plan.'
