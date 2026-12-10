param(
    [switch]$FrameworkDependent
)

$ErrorActionPreference = "Stop"
$root = Resolve-Path (Join-Path $PSScriptRoot "..")
$project = Join-Path $root "desktop\Mypage.Desktop\Mypage.Desktop.csproj"
$settingsProject = Join-Path $root "desktop\Ohmydesk.Settings\Ohmydesk.Settings.csproj"
$output = Join-Path $root "desktop\publish\win-x64"
$settingsOutput = Join-Path $output "settings"

$selfContained = if ($FrameworkDependent) { "false" } else { "true" }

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

# WinUI 3 不再依赖 Visual Studio Build Tools 的 MSBuild。Microsoft.Windows.SDK.BuildTools.MSIX
# 包自带 MrtCore.PriGen.targets，dotnet publish 就能生成带 PRI 资源的设置程序。
# 设置程序单独放在 settings 子目录：WinUI 自包含发布时 WebView2 初始化会报
# 0x8007007F，框架依赖发布放进独立目录则正常，同时也能和 WPF 宿主的
# coreclr/hostfxr 分开，避免两套运行时互相干扰。
Write-Host "Publishing Ohmydesk.Settings (WinUI 3, win-x64, framework-dependent) ..."
dotnet publish $settingsProject `
    -c Release `
    -r win-x64 `
    --self-contained false `
    -p:WindowsAppSDKSelfContained=true `
    -p:PublishSingleFile=false `
    -p:DebugType=None `
    -p:DebugSymbols=false `
    -o $settingsOutput

if ($LASTEXITCODE -ne 0) {
    throw "dotnet publish Ohmydesk.Settings failed with exit code $LASTEXITCODE"
}

if (-not (Test-Path (Join-Path $output "static\index.html"))) {
    throw "static/index.html was not copied to publish output."
}

if (-not (Test-Path (Join-Path $settingsOutput "Ohmydesk.Settings.exe"))) {
    throw "Ohmydesk.Settings.exe was not published."
}

Write-Host ""
Write-Host "Done: $output"
Write-Host "Run:  $output\Mypage.Desktop.exe"
