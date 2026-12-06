//go:build !windows

package main

import "errors"

func wallpaperEngineRunning() bool { return false }

func stopWallpaperEngineForDebug() error {
	return errors.New("当前平台不支持调试启动 Wallpaper Engine")
}

func launchWallpaperEngineDetached(string) error {
	return errors.New("当前平台不支持启动 Wallpaper Engine；调试启动仅在 Windows 可用")
}
