package main

import (
	"log"
	"os"
	"path/filepath"
	"strings"
)

// token 文件放在用户配置目录，保证开机自启和手动启动使用同一个 token。
// 之前每次不带 -token 启动都会随机生成，重启后页面里的旧 token 就会 401。
func tokenStorePath() string {
	if dir, err := os.UserConfigDir(); err == nil && strings.TrimSpace(dir) != "" {
		return filepath.Join(dir, "wallpaper_mypage", "companion-token.txt")
	}
	return filepath.Join(os.TempDir(), "wallpaper_mypage-companion-token.txt")
}

func loadStoredToken() string {
	data, err := os.ReadFile(tokenStorePath())
	if err != nil {
		return ""
	}
	return strings.TrimSpace(string(data))
}

func saveStoredToken(token string) {
	token = strings.TrimSpace(token)
	if token == "" {
		return
	}
	path := tokenStorePath()
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		log.Printf("保存 token 失败：%v", err)
		return
	}
	if err := os.WriteFile(path, []byte(token+"\n"), 0o600); err != nil {
		log.Printf("保存 token 失败：%v", err)
	}
}
