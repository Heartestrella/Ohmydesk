//go:build !windows

package main

// 非 Windows 平台没有对应的系统 API，返回 unsupported，让前端显示占位符。
func readSystemInfo() (SystemInfo, error) {
	return SystemInfo{Supported: false}, nil
}
