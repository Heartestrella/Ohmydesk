//go:build windows

package main

import (
	"strings"
	"testing"
)

// 用不存在的 AUMID 跑一遍 WinRT 脚本：能走到 session not found 就说明
// PowerShell 解析、类型加载和会话枚举都正常，且不会真的控制到播放器。
func TestSendMediaActionForMissingApp(t *testing.T) {
	if testing.Short() {
		t.Skip("spawns powershell")
	}
	err := sendMediaActionForApp("toggle", "__mypage_missing_app__")
	if err == nil {
		t.Fatal("expected an error for a missing media session")
	}
	if !strings.Contains(err.Error(), "media session not found") {
		t.Fatalf("unexpected error: %v", err)
	}
}
