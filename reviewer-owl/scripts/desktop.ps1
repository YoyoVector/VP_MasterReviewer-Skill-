[CmdletBinding()]
param([Parameter(Mandatory)] [string] $Url, [Parameter(Mandatory)] [string] $Workspace)

$ErrorActionPreference = 'Stop'
$sdk = Join-Path (Split-Path -Parent $PSScriptRoot) 'assets\webview2'
$core = Join-Path $sdk 'Microsoft.Web.WebView2.Core.dll'
$forms = Join-Path $sdk 'Microsoft.Web.WebView2.WinForms.dll'
$architecture = switch ($env:PROCESSOR_ARCHITECTURE) {
    'AMD64' { 'x64' }
    'ARM64' { 'arm64' }
    default { 'x86' }
}
$loader = Join-Path $sdk "$architecture\WebView2Loader.dll"
$profileDirectory = Join-Path $env:LOCALAPPDATA 'Reviewer Owl\WebView2'

Add-Type -AssemblyName System.Windows.Forms,System.Drawing,System.Web.Extensions
[void] [Reflection.Assembly]::LoadFrom($core)
[void] [Reflection.Assembly]::LoadFrom($forms)
Add-Type -Path @((Join-Path $PSScriptRoot 'desktop.cs'), (Join-Path $PSScriptRoot 'raise-picker.cs')) -ReferencedAssemblies @(
    'System.dll', 'System.Core.dll', 'System.Windows.Forms.dll', 'System.Drawing.dll',
    'System.Web.Extensions.dll', $core, $forms
)
[ReviewerOwlDesktop]::Run($Url, $Workspace, $profileDirectory, $loader)
