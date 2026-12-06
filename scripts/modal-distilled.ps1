# Default action only sets non-secret bindings in this PowerShell process.
# Download and Deploy require an explicit action AND cost approval.
param(
    [ValidateSet('Configure', 'Smoke', 'Download', 'Deploy')]
    [string]$Action = 'Configure',
    [switch]$CostsApproved
)

if ((Get-Location).Path -ne (Split-Path $PSScriptRoot -Parent)) {
    throw 'Run this script from the Omni-Narrative-Engine repository root.'
}
if ($Action -ne 'Configure' -and -not $CostsApproved) {
    throw 'Review docs/INDEPENDENT_MODAL_DISTILLED.md and approve the estimated costs before passing -CostsApproved.'
}
$env:MODAL_PROFILE = 'alishakeel2101'
$env:MODAL_ENVIRONMENT = 'main'
$env:LTX_APP_NAME = 'omni-ltx-distilled'
$env:LTX_HF_SECRET = 'omni-huggingface'
$env:LTX_API_SECRET = 'omni-ltx-api'
$env:LTX_MODELS_VOLUME = 'omni-ltx-models'
$env:LTX_ARTIFACTS_VOLUME = 'omni-ltx-artifacts'
$env:LTX_JOBS_DICT = 'omni-ltx-jobs'
$env:LTX_DISTILLED_ONLY = '1'
$env:LTX_GPU = 'A100-80GB'
$env:LTX_GPU_MEMORY_MB = '98304'
$env:LTX_GPU_TIMEOUT = '1200'
$env:LTX_MAX_VIDEO_FRAMES = '481'

if ($Action -eq 'Smoke') {
    & python -X utf8 -m modal run --profile alishakeel2101 --env main -m workers.video.download_models::smoke
    if ($LASTEXITCODE -ne 0) { throw 'Remote import smoke failed. Do not retry the model download.' }
} elseif ($Action -eq 'Download') {
    & python -X utf8 -m modal run --profile alishakeel2101 --env main -m workers.video.download_models --download
    if ($LASTEXITCODE -ne 0) { throw 'Model download did not complete. Inspect the error; deployment was not started.' }
} elseif ($Action -eq 'Deploy') {
    & python -X utf8 -m modal deploy --profile alishakeel2101 --env main -m workers.video.app
    if ($LASTEXITCODE -ne 0) { throw 'Deployment did not complete. Inspect the error before retrying.' }
} else {
    Write-Output 'Prepared independent Distilled bindings in this process only. No remote action or .env.local change.'
}
