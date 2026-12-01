//go:build windows

package main

import (
	"fmt"
	"syscall"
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
