param([string]$Inbox = (Join-Path $env:USERPROFILE 'Downloads\course-batch-inbox'),
      [string]$Runtime = $PSScriptRoot)
$py = Join-Path $Runtime '.venv\Scripts\python.exe'
if (!(Test-Path -LiteralPath $py)) { throw 'Run setup.ps1 first.' }
$env:HF_HOME = Join-Path $Runtime '.hf-cache'
$env:HF_HUB_OFFLINE = '1'
$env:TRANSFORMERS_OFFLINE = '1'
$failed = @{}
Write-Host "Watching $Inbox"
while ($true) {
    if (Test-Path -LiteralPath $Inbox) {
        Get-ChildItem -LiteralPath $Inbox -Filter 'course-*.json' -File |
            Where-Object { $_.Name -match '^course-\d+\.json$' } |
            ForEach-Object {
                $path = $_.FullName
                $output = [IO.Path]::ChangeExtension($path, '.notes.md')
                $approved = Join-Path $PSScriptRoot ('Approved-Notes\' + $_.BaseName + '.md')
                if (!(Test-Path -LiteralPath $output) -and !(Test-Path -LiteralPath $approved) -and !$failed.ContainsKey($path)) {
                    Write-Host "Processing $path"
                    & $py -B (Join-Path $PSScriptRoot 'notes.py') $path --budget-seconds 600
                    if ($LASTEXITCODE) {
                        $failed[$path] = $true
                        Write-Warning "Processing failed. Restart this watcher to retry: $path"
                    } else {
                        Write-Host "Done: $output"
                    }
                }
            }
    }
    Start-Sleep -Seconds 3
}

