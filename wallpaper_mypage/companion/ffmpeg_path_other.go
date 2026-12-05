//go:build !windows

package main

import "os"

// 非 Windows 平台不自动下载 ffmpeg（官方构建只保证 Windows 包），
// 也不去改环境变量，只沿用系统里已有的 ffmpeg。

func EnsureUserPathEntry(dir string) (bool, error) { return false, nil }

func RemoveUserPathEntry(dir string) (bool, error) { return false, nil }

func UserPathHas(dir string) bool { return pathListHas(os.Getenv("PATH"), dir) }
