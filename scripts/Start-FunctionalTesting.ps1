<# Factory: installs explicitly scoped service routes on an existing execution worker; never runs tests or changes application contracts. #>
param(
    [Parameter(Mandatory=$true)][ValidateSet('local-docker','local-kubernetes')][string]$WorkerId,
    [Parameter(Mandatory=$true)][string]$BindingsFile,
    [Parameter(Mandatory=$true)][string]$CredentialDirectory
)
$ErrorActionPreference = 'Stop'
$uiRoot = Split-Path -Parent $PSScriptRoot
$settingsRoot = Join-Path $uiRoot '.startup'
$baseFile = Join-Path $settingsRoot 'deployment-worker.json'
if (!(Test-Path -LiteralPath $baseFile)) { throw 'Install the execution worker boundary first.' }
if ($WorkerId -eq 'local-kubernetes' -and !(Test-Path -LiteralPath (Join-Path $settingsRoot 'kubernetes-worker.json'))) {
    throw 'Install the Kubernetes worker before binding test routes to it.'
}
$file = (Resolve-Path -LiteralPath $BindingsFile).Path
if ((Get-Item -LiteralPath $file).Length -gt 65536) { throw 'Functional service bindings must be at most 64 KiB.' }
$bindings = Get-Content -LiteralPath $file -Raw | ConvertFrom-Json
if (@($bindings.PSObject.Properties).Count -eq 0) { throw 'Provide explicit tenant/environment/service bindings.' }
$credentials = (Resolve-Path -LiteralPath $CredentialDirectory).Path
if (!(Test-Path -LiteralPath $credentials -PathType Container)) { throw 'Credential directory must already exist.' }
foreach ($tenant in $bindings.PSObject.Properties) {
    if ($tenant.Name -notmatch '^[a-zA-Z0-9_-]+$') { throw 'Invalid test tenant scope.' }
    foreach ($environment in $tenant.Value.PSObject.Properties) {
        if (!$environment.Name -or @($environment.Value.PSObject.Properties).Count -eq 0) { throw 'Explicit environment service routes are required.' }
        foreach ($service in $environment.Value.PSObject.Properties) {
            $endpoint = $service.Value
            $uri = [Uri]$endpoint.origin
            if (!$uri.IsAbsoluteUri -or $uri.Scheme -notin @('http','https') -or $uri.UserInfo -or $uri.Query -or $uri.Fragment -or $uri.AbsolutePath -ne '/') {
                throw 'Each test service needs an exact HTTP(S) origin without path, query or credentials.'
            }
            if ($endpoint.PSObject.Properties.Name | Where-Object { $_ -notin @('origin','bearerTokenFile') }) { throw 'Only origin and bearerTokenFile references are accepted.' }
            if ($endpoint.bearerTokenFile -and $endpoint.bearerTokenFile -notmatch '^/opt/unfurl/worker/credentials/test-principals/[a-zA-Z0-9_.-]+$') {
                throw 'Test bearer tokens must reference a file within the dedicated test-principals directory.'
            }
        }
    }
}
$overrideFile = Join-Path $settingsRoot 'functional-tests.compose.json'
$serviceName = if ($WorkerId -eq 'local-docker') { 'unfurl-deployment-worker' } else { 'unfurl-kubernetes-worker' }
$services = @{}
if (Test-Path -LiteralPath $overrideFile) {
    $previous = Get-Content -LiteralPath $overrideFile -Raw | ConvertFrom-Json
    foreach ($property in $previous.services.PSObject.Properties) { $services[$property.Name] = $property.Value }
}
$services[$serviceName] = @{
    environment = @{ UNFURL_WORKER_FUNCTIONAL_ENDPOINTS = ($bindings | ConvertTo-Json -Depth 12 -Compress) }
    networks = @('unfurl-functional-execution')
    volumes = @(@{ type='bind'; source=$credentials; target='/opt/unfurl/worker/credentials/test-principals'; read_only=$true })
}
$override = @{ services=$services; networks=@{ 'unfurl-functional-execution'=@{} } }
[IO.File]::WriteAllText($overrideFile, ($override | ConvertTo-Json -Depth 20), [Text.UTF8Encoding]::new($false))
$baseSettings = Get-Content -LiteralPath $baseFile -Raw | ConvertFrom-Json
& (Join-Path $PSScriptRoot 'Start-DeploymentWorker.ps1') -Tenants @($baseSettings.tenants) -SkipImageBuild
Write-Host 'Functional test routes installed. Select a fresh successful deployment and author HTTP assertions in Studio.'
