//go:build !windows

package main

// 非 Windows 平台没有桌面 Shell，保持服务可启动即可。
func watchShortcutDirectories(emit func(shortcutChange)) {}
