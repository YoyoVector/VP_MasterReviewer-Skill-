[CmdletBinding()]
param(
    [Parameter(Mandatory)] [ValidateSet('select', 'open')] [string] $Action,
    [string] $Value
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
if ($Action -eq 'open') {
    Start-Process -FilePath $Value
    exit
}

Add-Type -AssemblyName System.Windows.Forms
[System.Windows.Forms.Application]::EnableVisualStyles()
$owner = [System.Windows.Forms.Form]::new()
$owner.TopMost = $true
$owner.ShowInTaskbar = $false
$owner.Opacity = 0
$picker = [System.Windows.Forms.OpenFileDialog]::new()
$picker.Title = $Value
$picker.Filter = 'PDF (*.pdf)|*.pdf'
$picker.Multiselect = $true
$picker.CheckFileExists = $true
$picker.CheckPathExists = $true
try {
    $owner.Show()
    $owner.Activate()
    $paths = if ($picker.ShowDialog($owner) -eq 'OK') { $picker.FileNames }
    ConvertTo-Json -InputObject @($paths | Where-Object { $_ }) -Compress
} finally {
    $picker.Dispose()
    $owner.Dispose()
}
