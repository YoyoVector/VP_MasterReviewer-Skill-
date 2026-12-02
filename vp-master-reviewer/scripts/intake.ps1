[CmdletBinding()]
param(
    [Parameter(Mandatory)]
    [string] $OutputPath
)

$ErrorActionPreference = 'Stop'

function Resolve-ReviewFiles {
    param([string[]] $Lines, [string] $Role)
    $seen = [System.Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
    foreach ($line in $Lines) {
        $candidate = $line.Trim().Trim('"').Trim()
        if (-not $candidate) { continue }
        if ($candidate -match '^(?:\\\\|[a-z][a-z0-9+.-]*://)') {
            throw "$Role 請使用本機檔案路徑。"
        }
        $file = Get-Item -LiteralPath $candidate -ErrorAction SilentlyContinue
        if ($null -eq $file -or $file -isnot [System.IO.FileInfo]) {
            throw "$Role 找不到檔案 $candidate"
        }
        if ($seen.Add($file.FullName)) { $file.FullName }
    }
}

function Save-ReviewRequest {
    param(
        [string] $Path,
        [string[]] $Targets,
        [string[]] $References,
        [ValidateSet('vscode', 'deepseek')][string] $Engine
    )
    if ($Targets.Count -eq 0) { throw '請加入至少一份要 comment 的文件。' }
    foreach ($file in $References) {
        if ($Targets -contains $file) { throw "同一檔案請只放在一欄。$file" }
    }
    $request = @{ targets = @($Targets); references = @($References); engine = $Engine } | ConvertTo-Json
    $temporary = Join-Path ([IO.Path]::GetDirectoryName($Path)) ('.vp-review-' + [guid]::NewGuid().ToString('N') + '.tmp')
    try {
        [IO.File]::WriteAllText($temporary, $request, [Text.UTF8Encoding]::new($false))
        [IO.File]::Move($temporary, $Path)
    } finally {
        if ([IO.File]::Exists($temporary)) { [IO.File]::Delete($temporary) }
    }
}

function Add-ReviewPaths {
    param([System.Windows.Forms.TextBox] $Box, [string[]] $Paths)
    $lines = @($Box.Lines | Where-Object { $_.Trim() }) + $Paths
    $Box.Lines = $lines
}

function New-ReviewPanel {
    param([string] $Title)
    $group = [System.Windows.Forms.GroupBox]::new()
    $group.Text = $Title
    $group.Dock = 'Fill'
    $group.Padding = '12,10,12,12'

    $layout = [System.Windows.Forms.TableLayoutPanel]::new()
    $layout.Dock = 'Fill'
    $layout.RowCount = 2
    $layout.ColumnCount = 1
    [void] $layout.RowStyles.Add([System.Windows.Forms.RowStyle]::new('Percent', 100))
    [void] $layout.RowStyles.Add([System.Windows.Forms.RowStyle]::new('AutoSize'))
    $group.Controls.Add($layout)

    $box = [System.Windows.Forms.TextBox]::new()
    $box.Name = if ($Title -eq '參考文件') { 'referencePaths' } else { 'targetPaths' }
    $box.AccessibleName = $Title
    $box.Multiline = $true
    $box.ScrollBars = 'Vertical'
    $box.Dock = 'Fill'
    $box.Margin = '0,10,0,8'
    $layout.Controls.Add($box, 0, 0)

    $browse = [System.Windows.Forms.Button]::new()
    $browse.Text = '選擇檔案'
    $browse.AutoSize = $true
    $browse.Anchor = 'Left'
    $browse.Tag = $box
    $browse.Add_Click({
        param($sender, $eventArgs)
        $dialog = [System.Windows.Forms.OpenFileDialog]::new()
        $dialog.Title = $sender.Tag.AccessibleName
        $dialog.Multiselect = $true
        try {
            if ($dialog.ShowDialog($sender.FindForm()) -eq 'OK') {
                Add-ReviewPaths $sender.Tag $dialog.FileNames
            }
        } finally { $dialog.Dispose() }
    })
    $layout.Controls.Add($browse, 0, 1)

    foreach ($surface in @($group, $box, $layout)) {
        $surface.AllowDrop = $true
        $surface.Tag = $box
        $surface.Add_DragEnter({
            param($sender, $eventArgs)
            if ($eventArgs.Data.GetDataPresent([System.Windows.Forms.DataFormats]::FileDrop)) {
                $eventArgs.Effect = [System.Windows.Forms.DragDropEffects]::Copy
            }
        })
        $surface.Add_DragDrop({
            param($sender, $eventArgs)
            if ($eventArgs.Data.GetDataPresent([System.Windows.Forms.DataFormats]::FileDrop)) {
                Add-ReviewPaths $sender.Tag $eventArgs.Data.GetData([System.Windows.Forms.DataFormats]::FileDrop)
            }
        })
    }
    @{ Group = $group; Box = $box }
}

if ([Threading.Thread]::CurrentThread.GetApartmentState() -ne 'STA') {
    throw '請用 powershell.exe -STA 啟動選檔視窗。'
}
if ($OutputPath -match '^(?:\\\\|[a-z][a-z0-9+.-]*://)') {
    throw '審查清單須使用本機路徑。'
}
$output = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($OutputPath)
if ([IO.Path]::GetExtension($output) -ne '.json' -or -not [IO.Directory]::Exists([IO.Path]::GetDirectoryName($output))) {
    throw '請指定現有本機資料夾內的 JSON 清單路徑。'
}
if ([IO.File]::Exists($output)) { throw '請使用新的審查清單路徑。' }

Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
[System.Windows.Forms.Application]::EnableVisualStyles()

$form = [System.Windows.Forms.Form]::new()
$form.Text = 'VP Master Reviewer'
$form.StartPosition = 'CenterScreen'
$form.MinimumSize = [System.Drawing.Size]::new(660, 370)
$form.ClientSize = [System.Drawing.Size]::new(820, 420)
$form.AutoScaleMode = 'Dpi'
$form.Font = [System.Drawing.Font]::new('Microsoft JhengHei UI', 10)

$grid = [System.Windows.Forms.TableLayoutPanel]::new()
$grid.Dock = 'Fill'
$grid.Padding = '16,12,16,12'
$grid.ColumnCount = 2
$grid.RowCount = 5
foreach ($size in @(50, 50)) { [void] $grid.ColumnStyles.Add([System.Windows.Forms.ColumnStyle]::new('Percent', $size)) }
foreach ($mode in @('AutoSize', 'AutoSize', 'Percent', 'AutoSize', 'AutoSize')) {
    [void] $grid.RowStyles.Add([System.Windows.Forms.RowStyle]::new($mode, 100))
}
$form.Controls.Add($grid)

$instructions = [System.Windows.Forms.Label]::new()
$instructions.Text = '將檔案拖入對應的欄位，或貼上路徑，每行一個。檔案由目前的 VS Code 對話在本機讀取。'
$instructions.AutoSize = $true
$instructions.Margin = '0,0,0,10'
$grid.Controls.Add($instructions, 0, 0)
$grid.SetColumnSpan($instructions, 2)

$modeRow = [System.Windows.Forms.FlowLayoutPanel]::new()
$modeRow.AutoSize = $true
$modeRow.Dock = 'Fill'
$modeLabel = [System.Windows.Forms.Label]::new()
$modeLabel.Text = '分析方式'
$modeLabel.AutoSize = $true
$modeLabel.Anchor = 'Left'
$modeRow.Controls.Add($modeLabel)
$engine = [System.Windows.Forms.ComboBox]::new()
$engine.Name = 'analysisEngine'
$engine.AccessibleName = '分析方式'
$engine.DropDownStyle = 'DropDownList'
$engine.Width = 300
$engine.Items.AddRange(@('VS Code（Codex / Claude Code）', 'DeepSeek API（預覽並確認摘錄）'))
$engine.SelectedIndex = 0
$modeRow.Controls.Add($engine)
$grid.Controls.Add($modeRow, 0, 1)
$grid.SetColumnSpan($modeRow, 2)

$target = New-ReviewPanel '要 comment 的文件'
$reference = New-ReviewPanel '參考文件'
$grid.Controls.Add($target.Group, 0, 2)
$grid.Controls.Add($reference.Group, 1, 2)

$status = [System.Windows.Forms.Label]::new()
$status.AutoEllipsis = $true
$status.Dock = 'Fill'
$status.Height = 24
$status.ForeColor = [System.Drawing.Color]::Firebrick
$grid.Controls.Add($status, 0, 3)
$grid.SetColumnSpan($status, 2)

$buttons = [System.Windows.Forms.FlowLayoutPanel]::new()
$buttons.Dock = 'Fill'
$buttons.AutoSize = $true
$buttons.FlowDirection = 'RightToLeft'
$grid.Controls.Add($buttons, 0, 4)
$grid.SetColumnSpan($buttons, 2)

$start = [System.Windows.Forms.Button]::new()
$start.Name = 'startReview'
$start.Text = '開始審查'
$start.AutoSize = $true
$start.Add_Click({
    try {
        $targets = @(Resolve-ReviewFiles $target.Box.Lines '要 comment 的文件')
        $references = @(Resolve-ReviewFiles $reference.Box.Lines '參考文件')
        $selectedEngine = @('vscode', 'deepseek')[$engine.SelectedIndex]
        Save-ReviewRequest $output $targets $references $selectedEngine
        $form.DialogResult = 'OK'
    } catch {
        $status.Text = $_.Exception.Message
    }
})
$buttons.Controls.Add($start)

$cancel = [System.Windows.Forms.Button]::new()
$cancel.Text = '取消'
$cancel.AutoSize = $true
$cancel.DialogResult = 'Cancel'
$buttons.Controls.Add($cancel)
$form.CancelButton = $cancel
$form.Add_Shown({ [void] $form.Activate(); [void] $target.Box.Focus() })

try {
    if ($form.ShowDialog() -eq 'OK') {
        Write-Output 'Review request saved locally.'
    } else {
        Write-Output 'Review request cancelled.'
    }
} finally {
    $form.Dispose()
}
