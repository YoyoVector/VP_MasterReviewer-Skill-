[CmdletBinding()]
param(
    [string] $OutputDirectory,
    [switch] $NoZip,
    [switch] $Offline
)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression.FileSystem
$portableRoot = $PSScriptRoot
$legacyRoot = Join-Path (Split-Path -Parent $portableRoot) 'reviewer-owl'
$cache = Join-Path $portableRoot '.cache'
$lockFile = Join-Path $portableRoot 'runtime-lock.json'
$runtimeLock = Get-Content -LiteralPath $lockFile -Encoding UTF8 -Raw | ConvertFrom-Json
if (!$OutputDirectory) { $OutputDirectory = Join-Path $portableRoot 'dist\Reviewer Owl Portable' }
$destination = [IO.Path]::GetFullPath($OutputDirectory)
$zipPath = "$destination-win-x64.zip"
if ((Test-Path -LiteralPath $destination) -or (!$NoZip -and (Test-Path -LiteralPath $zipPath))) {
    throw "Output already exists. Choose a fresh -OutputDirectory. $destination"
}
New-Item -ItemType Directory -Path $cache -Force | Out-Null

function Get-VerifiedArtifact($artifact) {
    $file = Join-Path $cache $artifact.file
    if (!(Test-Path -LiteralPath $file -PathType Leaf)) {
        if ($Offline) { throw "Set up the artifact cache before building offline. Missing $($artifact.file)." }
        $temporary = "$file.$([guid]::NewGuid()).partial"
        try {
            & curl.exe --fail --silent --show-error --location --retry 2 --max-time 600 --output $temporary $artifact.url
            if ($LASTEXITCODE -ne 0) { throw "Could not download $($artifact.file)." }
            if ((Get-FileHash -LiteralPath $temporary -Algorithm SHA256).Hash -ne $artifact.sha256) {
                throw "SHA-256 verification failed for $($artifact.file)."
            }
            Move-Item -LiteralPath $temporary -Destination $file
        } finally {
            if (Test-Path -LiteralPath $temporary -PathType Leaf) { Remove-Item -LiteralPath $temporary }
        }
    }
    if ((Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash -ne $artifact.sha256) {
        throw "SHA-256 verification failed for cached $($artifact.file)."
    }
    return $file
}

$nodeZip = Get-VerifiedArtifact $runtimeLock.node
$pythonZip = Get-VerifiedArtifact $runtimeLock.python
$codexZip = Get-VerifiedArtifact $runtimeLock.codex
$codexLicense = Get-VerifiedArtifact $runtimeLock.codexLicense
$wheels = @($runtimeLock.wheels | ForEach-Object { Get-VerifiedArtifact $_ })
$stage = "$destination.$([guid]::NewGuid().ToString('N')).building"
New-Item -ItemType Directory -Path $stage -Force | Out-Null
try {
    $runtime = Join-Path $stage 'runtime'
    $nodeRoot = Join-Path $runtime 'node'
    $pythonRoot = Join-Path $runtime 'python'
    $codexRoot = Join-Path $runtime 'codex'
    New-Item -ItemType Directory -Path @($nodeRoot, $pythonRoot, $codexRoot) -Force | Out-Null

    $nodeArchive = [IO.Compression.ZipFile]::OpenRead($nodeZip)
    try {
        foreach ($name in @('node.exe', 'LICENSE')) {
            $entry = $nodeArchive.Entries | Where-Object FullName -match "^[^/]+/$([regex]::Escape($name))$" | Select-Object -First 1
            if (!$entry) { throw "Node archive is missing $name." }
            [IO.Compression.ZipFileExtensions]::ExtractToFile($entry, (Join-Path $nodeRoot $name))
        }
    } finally { $nodeArchive.Dispose() }
    [IO.Compression.ZipFile]::ExtractToDirectory($pythonZip, $pythonRoot)
    foreach ($wheel in $wheels) { [IO.Compression.ZipFile]::ExtractToDirectory($wheel, $pythonRoot) }
    [IO.Compression.ZipFile]::ExtractToDirectory($codexZip, $codexRoot)
    $codexCommand = Get-ChildItem -LiteralPath $codexRoot -Filter 'codex-x86_64-pc-windows-msvc.exe' -File
    if (!$codexCommand) { throw 'Standalone Codex executable is missing from the official archive.' }
    Rename-Item -LiteralPath $codexCommand.FullName -NewName 'codex.exe'
    Copy-Item -LiteralPath $codexLicense -Destination (Join-Path $codexRoot 'LICENSE')

    $payload = Join-Path $stage 'payload'
    $assets = @(
        'scripts/review.py', 'scripts/privacy_ocr.ps1', 'scripts/demo_review.py', 'scripts/deepseek_scan.py', 'scripts/codex-keep-alive.mjs',
        'assets/report.html', 'assets/report-annotations.js', 'assets/report-comment-names.js', 'assets/logo.png',
        'assets/pdf-lib/pdf-lib.min.js', 'assets/pdf-lib/LICENSE.md'
    )
    foreach ($name in $assets) {
        $target = Join-Path $payload $name
        New-Item -ItemType Directory -Path (Split-Path -Parent $target) -Force | Out-Null
        Copy-Item -LiteralPath (Join-Path $legacyRoot $name) -Destination $target
    }
    $sourceTarget = Join-Path $stage 'src'
    New-Item -ItemType Directory -Path $sourceTarget | Out-Null
    $sourceFiles = @('agent.mjs', 'app.css', 'app.js', 'auth.mjs', 'evidence.mjs', 'index.html', 'local-pdf.py',
        'report.mjs', 'runtime.mjs', 'server.mjs', 'windows.ps1')
    foreach ($name in $sourceFiles) {
        Copy-Item -LiteralPath (Join-Path $portableRoot "src/$name") -Destination $sourceTarget
    }
    foreach ($name in @('Start Reviewer Owl.cmd', 'README.md', 'DESIGN.md', 'runtime-lock.json', 'THIRD-PARTY.md')) {
        Copy-Item -LiteralPath (Join-Path $portableRoot $name) -Destination $stage
    }
    $copied = foreach ($name in $assets) {
        [ordered]@{ file = $name; sha256 = (Get-FileHash -LiteralPath (Join-Path $payload $name) -Algorithm SHA256).Hash.ToLowerInvariant() }
    }
    $copied | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $stage 'payload-hashes.json') -Encoding UTF8

    Move-Item -LiteralPath $stage -Destination $destination
    if (!$NoZip) { [IO.Compression.ZipFile]::CreateFromDirectory($destination, $zipPath, 'Optimal', $true) }
    Write-Output "Portable folder: $destination"
    if (!$NoZip) { Write-Output "Distributable ZIP: $zipPath" }
} catch {
    if (Test-Path -LiteralPath $stage) { Write-Warning "Incomplete build retained for inspection: $stage" }
    throw
}
