[CmdletBinding()]
param(
    [Parameter(Mandatory)] [ValidateSet('ide', 'browse', 'open')] [string] $Action,
    [string] $Value
)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)

if ($Action -eq 'ide') {
    $sessionId = (Get-Process -Id $PID).SessionId
    $editions = @(
        @{ Name = 'Code'; Command = 'code.cmd'; Folder = 'Microsoft VS Code'; Exe = 'Code.exe' },
        @{ Name = 'Code - Insiders'; Command = 'code-insiders.cmd'; Folder = 'Microsoft VS Code Insiders'; Exe = 'Code - Insiders.exe' }
    )
    $running = @()
    $installed = @()
    foreach ($edition in $editions) {
        $processes = @(Get-Process -Name $edition.Name -ErrorAction SilentlyContinue | Where-Object { $_.SessionId -eq $sessionId })
        $running += @($processes | ForEach-Object { $_.Path } | Where-Object { $_ } | Select-Object -Unique)
        $command = Get-Command $edition.Command -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
        if ($command) { $installed += Join-Path (Split-Path -Parent (Split-Path -Parent $command.Source)) $edition.Exe }
        $installed += Join-Path $env:LOCALAPPDATA ('Programs\' + $edition.Folder + '\' + $edition.Exe)
        $installed += Join-Path $env:ProgramFiles ($edition.Folder + '\' + $edition.Exe)
    }
    $present = @($installed | Where-Object { Test-Path -LiteralPath $_ -PathType Leaf } | Select-Object -Unique)
    @{ installed = [bool]($present.Count -or $running.Count); running = @($running | Select-Object -Unique); paths = $present } | ConvertTo-Json -Compress
    exit
}

if ($Action -eq 'open') {
    Start-Process -FilePath $Value
    exit
}

Add-Type -AssemblyName System.Windows.Forms
Add-Type -Path (Join-Path $PSScriptRoot 'raise-picker.cs')
[System.Windows.Forms.Application]::EnableVisualStyles()
$owner = [System.Windows.Forms.Form]::new()
$owner.TopMost = $true
$owner.ShowInTaskbar = $false
$owner.Opacity = 0
$dialog = [System.Windows.Forms.OpenFileDialog]::new()
$dialog.Title = $Value
$dialog.Multiselect = $true
$dialog.CheckFileExists = $true
$raisePicker = $null
try {
    $owner.Show()
    $owner.Activate()
    $raisePicker = [ReviewerOwlPicker]::new($dialog.Title)
    $paths = if ($dialog.ShowDialog($owner) -eq 'OK') { $dialog.FileNames }
    ConvertTo-Json -InputObject @($paths | Where-Object { $_ }) -Compress
} finally {
    if ($raisePicker) { $raisePicker.Dispose() }
    $dialog.Dispose()
    $owner.Dispose()
}
