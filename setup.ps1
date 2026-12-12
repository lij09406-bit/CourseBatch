$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath $PSScriptRoot
$env:UV_CACHE_DIR = Join-Path $PSScriptRoot '.uv-cache'
$env:UV_PYTHON_INSTALL_DIR = Join-Path $PSScriptRoot '.python'
$env:HF_HOME = Join-Path $PSScriptRoot '.hf-cache'
uv venv --python 3.12 --allow-existing .venv
if ($LASTEXITCODE) { exit $LASTEXITCODE }
$py = Join-Path $PSScriptRoot '.venv\Scripts\python.exe'
uv pip install --python $py torch torchaudio --index-url https://download.pytorch.org/whl/cu128
if ($LASTEXITCODE) { exit $LASTEXITCODE }
uv pip install --python $py qwen-asr av
if ($LASTEXITCODE) { exit $LASTEXITCODE }
& $py notes.py --warmup
exit $LASTEXITCODE

