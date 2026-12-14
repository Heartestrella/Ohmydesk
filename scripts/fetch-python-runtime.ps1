# 准备插件 Python 运行时（embeddable Python 3.12 win-x64）。
#
# 用法：
#   pwsh scripts/fetch-python-runtime.ps1                     # 联网下载官方包
#   pwsh scripts/fetch-python-runtime.ps1 -LocalSource <dir>  # 从本机副本复制
#   pwsh scripts/fetch-python-runtime.ps1 -Force              # 覆盖已有运行时
param(
    [string]$LocalSource = "",
    [switch]$Force,
    [string]$Version = "3.12.10"
)

$ErrorActionPreference = "Stop"
$root = Resolve-Path (Join-Path $PSScriptRoot "..")
$target = Join-Path $root "runtime\python"
$sdk = Join-Path $root "runtime\sidecar_rt.py"

if (-not (Test-Path $sdk)) {
    throw "缺少 runtime\sidecar_rt.py，仓库不完整"
}

if ((Test-Path (Join-Path $target "python.exe")) -and -not $Force) {
    # 已有运行时也要保证 SDK 是最新的
    Copy-Item $sdk (Join-Path $target "sidecar_rt.py") -Force
    Write-Host "运行时已存在：$target"
    exit 0
}

if (Test-Path $target) {
    Remove-Item $target -Recurse -Force
}
New-Item -ItemType Directory -Path $target -Force | Out-Null

if ($LocalSource) {
    $source = Resolve-Path $LocalSource
    if (-not (Test-Path (Join-Path $source "python.exe"))) {
        throw "$source 里没有 python.exe，不是 embeddable 发行版"
    }
    Write-Host "从本机副本复制运行时：$source"
    Copy-Item (Join-Path $source "*") $target -Recurse -Force
} else {
    $zip = Join-Path $env:TEMP "python-$Version-embed-amd64.zip"
    $url = "https://www.python.org/ftp/python/$Version/python-$Version-embed-amd64.zip"
    Write-Host "下载 $url"
    $old = $ProgressPreference
    $ProgressPreference = "SilentlyContinue"
    try {
        [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
        Invoke-WebRequest -Uri $url -OutFile $zip -UseBasicParsing
    } finally {
        $ProgressPreference = $old
    }
    Expand-Archive -Path $zip -DestinationPath $target -Force
    Remove-Item $zip -Force -ErrorAction SilentlyContinue
}

Copy-Item $sdk (Join-Path $target "sidecar_rt.py") -Force

# 只保留最小可用集：_pth 里 "." 指向运行时目录，sidecar_rt 才能被 import。
$pth = Get-ChildItem $target -Filter "python*._pth" | Select-Object -First 1
if ($pth) {
    $lines = Get-Content $pth.FullName | Where-Object { $_.Trim() -ne "" -and $_ -notmatch '^\s*#' }
    if ($lines -notcontains ".") {
        Add-Content $pth.FullName "."
    }
}

$exe = Join-Path $target "python.exe"
$size = [math]::Round(((Get-ChildItem $target -Recurse -File | Measure-Object Length -Sum).Sum / 1MB), 1)
& $exe -I -B -c "import sys; print(sys.version.split()[0])"
Write-Host "运行时就绪：$target（$size MB）"