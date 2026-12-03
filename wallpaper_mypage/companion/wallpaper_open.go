package main

// 原生 Scene 壁纸不能嵌进 Web 壁纸的 CEF 页面里渲染。
// 这里提供一个明确兜底：让已安装的 Wallpaper Engine 直接打开该 Scene 项目。
// 这会切换当前桌面壁纸，因此只由用户点击「用 WE 打开」触发，不会自动执行。

import (
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
)

func (s *Server) handleWallpaperOpen(w http.ResponseWriter, r *http.Request) {
	if !s.checkToken(r) {
		writeJSON(w, http.StatusUnauthorized, map[string]any{"error": "token required"})
		return
	}
	if r.Method != http.MethodPost {
		w.Header().Set("Allow", "POST")
		writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"error": "POST only"})
		return
	}
	id := strings.TrimSpace(r.URL.Query().Get("id"))
	item := s.wallpaperByID(id)
	if item == nil {
		writeJSON(w, http.StatusNotFound, map[string]any{"error": "壁纸不存在或列表已刷新"})
		return
	}
	if item.Type != "scene" {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "只有 Scene 壁纸需要交给 Wallpaper Engine 打开"})
		return
	}
	project := filepath.Join(item.ProjectDir, "project.json")
	if info, err := os.Stat(project); err != nil || info.IsDir() {
		writeJSON(w, http.StatusNotFound, map[string]any{"error": "Scene 项目的 project.json 不存在"})
		return
	}
	exe := findWallpaperEngineExe(item.ProjectDir)
	if exe == "" {
		writeJSON(w, http.StatusNotFound, map[string]any{"error": "没有找到 wallpaper64.exe，请确认 Wallpaper Engine 已安装"})
		return
	}
	cmd := hideCommand(exec.Command(exe, "-control", "openWallpaper", "-file", project))
	if err := cmd.Start(); err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]any{"error": "启动 Wallpaper Engine 失败：" + err.Error()})
		return
	}
	go func() { _ = cmd.Wait() }()
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "id": id, "engine": exe})
}

// findWallpaperEngineExe 从项目目录向上寻找引擎目录；Workshop 项目则从
// steamapps 目录回到 steamapps/common/wallpaper_engine。只接受真实存在的 exe。
func findWallpaperEngineExe(projectDir string) string {
	names := []string{"wallpaper64.exe", "wallpaper32.exe"}
	isExe := func(path string) bool {
		info, err := os.Stat(path)
		return err == nil && !info.IsDir()
	}
	checkDir := func(dir string) string {
		for _, name := range names {
			path := filepath.Join(dir, name)
			if isExe(path) {
				return path
			}
		}
		return ""
	}

	dir := filepath.Clean(projectDir)
	for {
		if exe := checkDir(dir); exe != "" {
			return exe
		}
		if strings.EqualFold(filepath.Base(dir), "steamapps") {
			if exe := checkDir(filepath.Join(dir, "common", "wallpaper_engine")); exe != "" {
				return exe
			}
		}
		parent := filepath.Dir(dir)
		if parent == dir {
			break
		}
		dir = parent
	}

	// companion 通常就在 Wallpaper Engine 项目内；再从自身路径向上找一遍，
	// 覆盖项目被复制到其他位置、但引擎仍在父目录的情况。
	if exePath, err := os.Executable(); err == nil {
		dir = filepath.Dir(exePath)
		for {
			if exe := checkDir(dir); exe != "" {
				return exe
			}
			parent := filepath.Dir(dir)
			if parent == dir {
				break
			}
			dir = parent
		}
	}
	return ""
}
