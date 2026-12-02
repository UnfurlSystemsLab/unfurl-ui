<# Adapter: loads only explicit non-secret installation metadata; no kubeconfig contents or tokens are logged. #>
param([Parameter(Mandatory=$true)][string]$SettingsFile)
$ErrorActionPreference = 'Stop'
$settings = Get-Content -LiteralPath $SettingsFile -Raw | ConvertFrom-Json
if (!$settings.credentialDirectory -or !(Test-Path -LiteralPath $settings.credentialDirectory -PathType Container) -or
        !$settings.executionNetwork -or !$settings.scopes -or !$settings.workerImage) {
    throw 'Installed Kubernetes worker settings are invalid; re-run Start-KubernetesWorker.ps1.'
}
$env:UNFURL_KUBERNETES_CREDENTIAL_DIRECTORY = $settings.credentialDirectory
$env:UNFURL_KUBERNETES_EXECUTION_NETWORK = $settings.executionNetwork
$env:UNFURL_KUBERNETES_WORKER_IMAGE = $settings.workerImage
$env:UNFURL_KUBERNETES_WORKER_TENANTS = @($settings.scopes.PSObject.Properties.Name) -join ','
$env:UNFURL_KUBERNETES_WORKER_SCOPES = $settings.scopes | ConvertTo-Json -Depth 5 -Compress
