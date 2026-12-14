param(
    [switch]$FrameworkDependent
)

$ErrorActionPreference = "Stop"
$root = Resolve-Path (Join-Path $PSScriptRoot "..")
$project = Join-Path $root "desktop\Mypage.Desktop\Mypage.Desktop.csproj"
$output = Join-Path $root "desktop\publish\win-x64"

$selfContained = if ($FrameworkDependent) { "false" } else { "true" }

# 插件 Python 运行时是构建产物（21 MB），不在 git 里；发布前补一次，缺了就下载。
$runtimeScript = Join-Path $root "scripts\fetch-python-runtime.ps1"
if (Test-Path $runtimeScript) {
    & powershell -NoProfile -ExecutionPolicy Bypass -File $runtimeScript
    if ($LASTEXITCODE -ne 0) { throw "准备 Python 运行时失败" }
}

Write-Host "Publishing Mypage.Desktop (win-x64, self-contained=$selfContained) ..."
dotnet publish $project `
    -c Release `
    -r win-x64 `
    --self-contained $selfContained `
    -p:PublishSingleFile=false `
    -p:DebugType=None `
    -p:DebugSymbols=false `
    -o $output

if ($LASTEXITCODE -ne 0) {
    throw "dotnet publish Mypage.Desktop failed with exit code $LASTEXITCODE"
}

if (-not (Test-Path (Join-Path $output "static\index.html"))) {
    throw "static/index.html was not copied to publish output."
}

if (-not (Test-Path (Join-Path $output "Mypage.Desktop.exe"))) {
    throw "Mypage.Desktop.exe was not published."
}

Write-Host ""
Write-Host "Done: $output"
Write-Host "Run:  $output\Mypage.Desktop.exe"