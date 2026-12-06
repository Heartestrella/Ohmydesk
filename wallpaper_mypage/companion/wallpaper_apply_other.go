//go:build !windows

package main

// 非 Windows 环境只用于 Fyne 预览和单元测试；这里不连接 Wallpaper Engine。
func applyWallpaperPropertiesToEngine(projectDir string, properties map[string]any) (bool, string, error) {
	return false, "当前平台不连接 Wallpaper Engine；设置已保存到 companion", nil
}
