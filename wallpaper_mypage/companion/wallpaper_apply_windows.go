//go:build windows

package main

import (
	"context"
	"errors"
	"fmt"
	"os/exec"
	"strings"
	"time"
)

// applyWallpaperPropertiesToEngine 把 companion 的设置作为 Wallpaper Engine
// 运行时属性应用到当前壁纸。它只调用 WE 的 control 接口，不改 project.json，
// 因此不会破坏用户安装目录里的工程文件。
func applyWallpaperPropertiesToEngine(projectDir string, properties map[string]any) (bool, string, error) {
	projectDir = strings.TrimSpace(projectDir)
	if projectDir == "" {
		return false, "", errors.New("壁纸工程目录为空")
	}
	exe := findWallpaperEngineExe(projectDir)
	if exe == "" {
		return false, "", fmt.Errorf("没有找到 wallpaper64.exe / wallpaper32.exe，请确认 Wallpaper Engine 已安装")
	}
	propertiesArg, err := encodeWallpaperProperties(properties)
	if err != nil {
		return false, "", err
	}
	ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
	defer cancel()
	cmd := hideCommand(exec.CommandContext(ctx, exe,
		"-control", "applyProperties",
		"-properties", propertiesArg,
	))
	out, err := cmd.CombinedOutput()
	message := strings.TrimSpace(string(out))
	if ctx.Err() == context.DeadlineExceeded {
		return false, message, errors.New("应用属性超时；请确认 Wallpaper Engine 正在运行")
	}
	if err != nil {
		if message == "" {
			message = err.Error()
		}
		return false, message, fmt.Errorf("Wallpaper Engine 应用属性失败：%s", message)
	}
	return true, message, nil
}
