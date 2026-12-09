$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [System.Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)

Add-Type -AssemblyName System.Runtime.WindowsRuntime
$ocrType = [Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType=WindowsRuntime]
$decoderType = [Windows.Graphics.Imaging.BitmapDecoder, Windows.Foundation, ContentType=WindowsRuntime]
$bitmapType = [Windows.Graphics.Imaging.SoftwareBitmap, Windows.Foundation, ContentType=WindowsRuntime]
$resultType = [Windows.Media.Ocr.OcrResult, Windows.Foundation, ContentType=WindowsRuntime]
$asTask = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
    $_.Name -eq 'AsTask' -and $_.IsGenericMethodDefinition -and
        $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
} | Select-Object -First 1

function Receive-Result($operation, $resultType) {
    $task = $asTask.MakeGenericMethod($resultType).Invoke($null, @($operation))
    return $task.GetAwaiter().GetResult()
}

$engines = @($ocrType::AvailableRecognizerLanguages | Where-Object {
    $_.LanguageTag -match '^(en|zh)(-|$)'
} | ForEach-Object { $ocrType::TryCreateFromLanguage($_) } | Where-Object { $_ })
$languages = @($engines | ForEach-Object { $_.RecognizerLanguage.LanguageTag })
[Console]::WriteLine((ConvertTo-Json -Compress -InputObject $languages))

while ($null -ne ($encoded = [Console]::ReadLine())) {
    try {
        $bytes = [Convert]::FromBase64String($encoded)
        $memory = [System.IO.MemoryStream]::new($bytes)
        try {
            $stream = [System.IO.WindowsRuntimeStreamExtensions]::AsRandomAccessStream($memory)
            try {
                $decoder = Receive-Result ($decoderType::CreateAsync($stream)) $decoderType
                $bitmap = Receive-Result ($decoder.GetSoftwareBitmapAsync()) $bitmapType
                try {
                    $texts = @($engines | ForEach-Object {
                        (Receive-Result ($_.RecognizeAsync($bitmap)) $resultType).Text
                    })
                    [Console]::WriteLine((ConvertTo-Json -Compress -InputObject $texts))
                } finally { $bitmap.Dispose() }
            } finally { $stream.Dispose() }
        } finally { $memory.Dispose() }
    } catch {
        [Console]::WriteLine('null')
    }
}
