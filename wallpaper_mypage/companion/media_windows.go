//go:build windows

package main

import (
	"context"
	"fmt"
	"os"
	"os/exec"
	"strings"
	"syscall"
	"time"
)

const (
	vkMediaNextTrack = 0xB0
	vkMediaPrevTrack = 0xB1
	vkMediaStop      = 0xB2
	vkMediaPlayPause = 0xB3
	keyeventfKeyup   = 0x0002
)

var (
	user32DLL      = syscall.NewLazyDLL("user32.dll")
	keybdEventProc = user32DLL.NewProc("keybd_event")
)

// sendMediaAction 通过 Windows 媒体键控制当前拥有 SMTC 会话的播放器。
// 不依赖具体应用，网易云、Spotify、浏览器等只要响应系统媒体键即可。
func sendMediaAction(action string) error {
	var vk uintptr
	switch action {
	case "toggle", "playpause", "play", "pause":
		vk = vkMediaPlayPause
	case "next":
		vk = vkMediaNextTrack
	case "prev", "previous":
		vk = vkMediaPrevTrack
	case "stop":
		vk = vkMediaStop
	default:
		return fmt.Errorf("不支持的媒体操作：%s", action)
	}
	keybdEventProc.Call(vk, 0, 0, 0)
	keybdEventProc.Call(vk, 0, keyeventfKeyup, 0)
	return nil
}

// sendMediaActionForApp 只控制指定 AUMID 的会话，不动系统当前会话。
// 用户把媒体条钉在网易云后，浏览器/游戏启动器仍可能是 current session，
// 媒体键会打到错误的进程，所以按应用精确控制。
func sendMediaActionForApp(action, app string) error {
	script := `$ErrorActionPreference='Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation__1' })[0]
function Await($WinRtTask, $ResultType) {
  $asTask = $asTaskGeneric.MakeGenericMethod($ResultType)
  $netTask = $asTask.Invoke($null, @($WinRtTask))
  $netTask.Wait(-1) | Out-Null
  $netTask.Result
}
[Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager,Windows.Media.Control,ContentType=WindowsRuntime] | Out-Null
$manager = Await ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager]::RequestAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager])
$target = $null
foreach ($item in $manager.GetSessions()) {
  if ([string]$item.SourceAppUserModelId -eq $env:WM_SMTC_APP) { $target = $item; break }
}
if ($null -eq $target) { Write-Error 'media session not found'; exit 3 }
$ok = $false
switch ($env:WM_SMTC_ACTION) {
  'next' { $ok = Await ($target.TrySkipNextAsync()) ([bool]) }
  'prev' { $ok = Await ($target.TrySkipPreviousAsync()) ([bool]) }
  'stop' { $ok = Await ($target.TryStopAsync()) ([bool]) }
  'play' { $ok = Await ($target.TryPlayAsync()) ([bool]) }
  'pause' { $ok = Await ($target.TryPauseAsync()) ([bool]) }
  default { $ok = Await ($target.TryTogglePlayPauseAsync()) ([bool]) }
}
if (-not $ok) { Write-Error 'media action unsupported'; exit 4 }
`
	if err := runMediaPowerShell(script, "WM_SMTC_APP="+app, "WM_SMTC_ACTION="+action); err != nil {
		return fmt.Errorf("当前播放器不支持该操作：%s", err)
	}
	return nil
}

// runMediaPowerShell 执行一段 WinRT 脚本；参数走环境变量，避免把 AUMID
// 拼进脚本文本里做转义。
func runMediaPowerShell(script string, env ...string) error {
	script = strings.ReplaceAll(script, "__1", "`1")
	ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
	defer cancel()
	cmd := hideCommand(exec.CommandContext(ctx, "powershell.exe",
		"-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
		"-Command", script,
	))
	cmd.Env = append(os.Environ(), env...)
	out, err := cmd.CombinedOutput()
	if err != nil {
		msg := strings.TrimSpace(string(out))
		if msg == "" {
			msg = err.Error()
		}
		return fmt.Errorf("%s", msg)
	}
	return nil
}

// seekMedia 通过 SMTC 的 TryChangePlaybackPositionAsync 让当前播放器跳转。
// 不同播放器对该 API 的支持不一致，失败时由调用方提示“当前播放器不支持拖动”。
func seekMedia(seconds float64) error {
	script := fmt.Sprintf(`$ErrorActionPreference='Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation__1' })[0]
function Await($WinRtTask, $ResultType) {
  $asTask = $asTaskGeneric.MakeGenericMethod($ResultType)
  $netTask = $asTask.Invoke($null, @($WinRtTask))
  $netTask.Wait(-1) | Out-Null
  $netTask.Result
}
[Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager,Windows.Media.Control,ContentType=WindowsRuntime] | Out-Null
$manager = Await ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager]::RequestAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager])
$session = $manager.GetCurrentSession()
if ($null -eq $session) { Write-Error 'no media session'; exit 3 }
$ticks = [long](%.3f * 10000000)
$ok = Await ($session.TryChangePlaybackPositionAsync($ticks)) ([bool])
if (-not $ok) { Write-Error 'seek unsupported'; exit 4 }
`, seconds)
	script = strings.ReplaceAll(script, "__1", "`1")
	ctx, cancel := context.WithTimeout(context.Background(), 6*time.Second)
	defer cancel()
	cmd := hideCommand(exec.CommandContext(ctx, "powershell.exe",
		"-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
		"-Command", script,
	))
	out, err := cmd.CombinedOutput()
	if err != nil {
		msg := strings.TrimSpace(string(out))
		if msg == "" {
			msg = err.Error()
		}
		return fmt.Errorf("当前播放器不支持拖动：%s", msg)
	}
	return nil
}

// seekMediaForApp 把跳转请求发给指定 AUMID 的会话，而不是 current session。
func seekMediaForApp(app string, seconds float64) error {
	script := fmt.Sprintf(`$ErrorActionPreference='Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation__1' })[0]
function Await($WinRtTask, $ResultType) {
  $asTask = $asTaskGeneric.MakeGenericMethod($ResultType)
  $netTask = $asTask.Invoke($null, @($WinRtTask))
  $netTask.Wait(-1) | Out-Null
  $netTask.Result
}
[Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager,Windows.Media.Control,ContentType=WindowsRuntime] | Out-Null
$manager = Await ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager]::RequestAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager])
$target = $null
foreach ($item in $manager.GetSessions()) {
  if ([string]$item.SourceAppUserModelId -eq $env:WM_SMTC_APP) { $target = $item; break }
}
if ($null -eq $target) { Write-Error 'media session not found'; exit 3 }
$ticks = [long](%.3f * 10000000)
$ok = Await ($target.TryChangePlaybackPositionAsync($ticks)) ([bool])
if (-not $ok) { Write-Error 'seek unsupported'; exit 4 }
`, seconds)
	if err := runMediaPowerShell(script, "WM_SMTC_APP="+app); err != nil {
		return fmt.Errorf("当前播放器不支持拖动：%s", err)
	}
	return nil
}
