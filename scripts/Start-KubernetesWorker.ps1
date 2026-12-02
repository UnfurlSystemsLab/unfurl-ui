<# Factory: installs a dedicated Kubernetes executor for explicit tenant/namespace scopes; never creates application resources. #>
param(
    [Parameter(Mandatory=$true)][string]$CredentialDirectory,
    [Parameter(Mandatory=$true)][string]$ScopesJson,
    [Parameter(Mandatory=$true)][string]$ExecutionNetwork,
    [switch]$SkipImageBuild
)
$ErrorActionPreference = 'Stop'
$uiRoot = Split-Path -Parent $PSScriptRoot
$settingsRoot = Join-Path $uiRoot '.startup'
$composeSettings = Join-Path $settingsRoot 'deployment-worker.json'
if (!(Test-Path -LiteralPath $composeSettings)) { throw 'Install the base execution boundary with Start-DeploymentWorker.ps1 first.' }
$scopes = $ScopesJson | ConvertFrom-Json
if (@($scopes.PSObject.Properties).Count -eq 0) { throw 'Explicit tenant namespace scopes are required.' }
foreach ($property in $scopes.PSObject.Properties) {
    if ($property.Name -notmatch '^[a-zA-Z0-9_-]+$' -or @($property.Value).Count -eq 0 -or
            ($property.Value | Where-Object { $_ -notmatch '^[a-z0-9][a-z0-9-]{0,62}$' })) { throw 'Invalid tenant namespace scope.' }
}
$resolved = (Resolve-Path -LiteralPath $CredentialDirectory).Path
if (!(Test-Path -LiteralPath $resolved -PathType Container) -or $ExecutionNetwork -notmatch '^[a-zA-Z0-9_.-]+$') { throw 'Credential directory and network are required.' }
& docker network inspect $ExecutionNetwork *> $null
if ($LASTEXITCODE -ne 0) { throw 'The selected execution network does not exist.' }
if (!$SkipImageBuild) {
    $previous = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    & docker build -f (Join-Path (Split-Path -Parent $uiRoot) 'unfurl-fabric/Dockerfile.kubernetes-worker') -t unfurl-kubernetes-worker:local (Join-Path (Split-Path -Parent $uiRoot) 'unfurl-fabric') 2>&1 | ForEach-Object { Write-Host "$_" }
    $buildExit = $LASTEXITCODE
    $ErrorActionPreference = $previous
    if ($buildExit -ne 0) { throw 'Kubernetes worker image build failed.' }
}
$record = @{ credentialDirectory = $resolved; scopes = $scopes; executionNetwork = $ExecutionNetwork; workerImage = 'unfurl-kubernetes-worker:local' }
$recordFile = Join-Path $settingsRoot 'kubernetes-worker.json'
[System.IO.File]::WriteAllText($recordFile, ($record | ConvertTo-Json -Depth 6), [System.Text.UTF8Encoding]::new($false))
$baseSettings = Get-Content -LiteralPath $composeSettings -Raw | ConvertFrom-Json
# Reuse the existing startup composition root so registrations and both executors survive subsequent starts.
& (Join-Path $PSScriptRoot 'Start-DeploymentWorker.ps1') -Tenants @($baseSettings.tenants) -SkipImageBuild
