[CmdletBinding()]
param([string] $Workspace)

$ErrorActionPreference = 'Stop'
$node = Get-Command node.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
if (-not $node) {
    Add-Type -AssemblyName System.Windows.Forms
    [void] [System.Windows.Forms.MessageBox]::Show('Install Node.js and reopen Reviewer Owl.cmd.', 'reviewer_Owl')
    exit 1
}

if (-not $Workspace) {
    $workspaceFolder = Get-Item -LiteralPath (Get-Location).ProviderPath
    while ($workspaceFolder -and -not (Test-Path -LiteralPath (Join-Path $workspaceFolder.FullName 'AGENTS.md') -PathType Leaf)) {
        $workspaceFolder = $workspaceFolder.Parent
    }
    $Workspace = if ($workspaceFolder) { $workspaceFolder.FullName } else { (Get-Location).ProviderPath }
}

$env:REVIEWER_OWL_WORKSPACE = (Resolve-Path -LiteralPath $Workspace).ProviderPath
$server = Join-Path $PSScriptRoot 'launcher.mjs'
Start-Process -FilePath $node.Source -ArgumentList ('"' + $server + '"') -WorkingDirectory $env:REVIEWER_OWL_WORKSPACE -WindowStyle Hidden
