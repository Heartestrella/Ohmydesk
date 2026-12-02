package main

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"unicode/utf16"
)

const autostartFileName = "wallpaper_mypage-companion.vbs"

func startupDir() (string, error) {
	appdata := strings.TrimSpace(os.Getenv("APPDATA"))
	if appdata == "" {
		return "", errors.New("APPDATA 未设置，无法定位当前用户启动目录")
	}
	return filepath.Join(appdata, "Microsoft", "Windows", "Start Menu", "Programs", "Startup"), nil
}

func autostartPath() string {
	dir, err := startupDir()
	if err != nil {
		return ""
	}
	return filepath.Join(dir, autostartFileName)
}

// isWallpaperEngineInstall 只对 Wallpaper Engine 工程内的 exe 自动注册自启。
// 从源码目录或临时目录运行的调试 exe 不写入启动项，避免重启后拉起旧版本。
func isWallpaperEngineInstall(exePath string) bool {
	exePath = strings.TrimSpace(exePath)
	if exePath == "" {
		return false
	}
	lower := strings.ToLower(exePath)
	if !strings.Contains(lower, "wallpaper_engine") && !strings.Contains(lower, "wallpaper engine") {
		return false
	}
	dir := filepath.Dir(exePath)
	for _, projectFile := range []string{
		filepath.Join(dir, "project.json"),
		filepath.Join(filepath.Dir(dir), "project.json"),
	} {
		if st, err := os.Stat(projectFile); err == nil && !st.IsDir() {
			return true
		}
	}
	return false
}

func installAutostart(exePath, token string) error {
	exePath = strings.TrimSpace(exePath)
	if exePath == "" {
		return errors.New("exe 路径为空")
	}
	dir, err := startupDir()
	if err != nil {
		return err
	}
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return err
	}
	script := buildAutostartVBS(exePath, token)
	// Windows Script Host 对 UTF-16LE BOM 的兼容性最好，能处理中文路径。
	if err := os.WriteFile(filepath.Join(dir, autostartFileName), encodeUTF16LE(script), 0o644); err != nil {
		return err
	}
	return nil
}

func removeAutostart() error {
	path := autostartPath()
	if path == "" {
		return errors.New("APPDATA 未设置，无法定位当前用户启动目录")
	}
	if err := os.Remove(path); err != nil && !os.IsNotExist(err) {
		return err
	}
	return nil
}

func buildAutostartVBS(exePath, token string) string {
	exe := strings.ReplaceAll(exePath, `"`, `""`)
	tok := strings.ReplaceAll(strings.TrimSpace(token), `"`, `""`)
	workDir := strings.ReplaceAll(filepath.Dir(exePath), `"`, `""`)
	lines := []string{
		`Set sh = CreateObject("WScript.Shell")`,
		`sh.CurrentDirectory = "` + workDir + `"`,
		`cmd = Chr(34) & "` + exe + `" & Chr(34) & " -token " & Chr(34) & "` + tok + `" & Chr(34) & " -minimized"`,
		`sh.Run cmd, 0, False`,
	}
	return strings.Join(lines, "\r\n") + "\r\n"
}

func encodeUTF16LE(s string) []byte {
	units := utf16.Encode([]rune(s))
	out := make([]byte, 0, 2+len(units)*2)
	out = append(out, 0xFF, 0xFE)
	for _, u := range units {
		out = append(out, byte(u), byte(u>>8))
	}
	return out
}
