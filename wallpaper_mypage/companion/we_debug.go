package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"time"
)

const defaultWEDebugPort = 17398

// WEDebugState is returned by GET /we/debug and used by the Fyne overview.
// It deliberately contains no process handle: the WE process is launched
// detached and is never owned by companion.
type WEDebugState struct {
	Supported  bool   `json:"supported"`
	Exe        string `json:"exe"`
	ConfigPath string `json:"configPath"`
	Port       int    `json:"port"`
	URL        string `json:"url"`
	Running    bool   `json:"running"`
	Ready      bool   `json:"ready"`
	Message    string `json:"message"`
}

func weDebugPortFromEnv() int {
	raw := strings.TrimSpace(os.Getenv("MYPAGE_WE_DEBUG_PORT"))
	if raw == "" {
		return defaultWEDebugPort
	}
	port, err := strconv.Atoi(raw)
	if err != nil || port < 1024 || port > 65535 {
		return defaultWEDebugPort
	}
	return port
}

func (s *Server) weDebugProjectDir() string {
	if dir := findCompanionProjectDir(); strings.TrimSpace(dir) != "" {
		return dir
	}
	if wd, err := os.Getwd(); err == nil {
		return wd
	}
	return ""
}

func (s *Server) weDebugState(probe bool) WEDebugState {
	state := WEDebugState{
		Supported: runtime.GOOS == "windows",
		Port:      weDebugPortFromEnv(),
	}
	if !state.Supported {
		state.Message = "仅 Windows 支持调试启动"
		return state
	}
	exe := findWallpaperEngineExe(s.weDebugProjectDir())
	if exe == "" {
		state.Message = "未找到 wallpaper64.exe / wallpaper32.exe，请确认 Wallpaper Engine 已安装"
		return state
	}
	state.Exe = exe
	state.ConfigPath = filepath.Join(filepath.Dir(exe), "config.json")
	if port, err := readWEDebugPort(state.ConfigPath); err == nil && port > 0 {
		state.Port = port
	} else if err != nil && !os.IsNotExist(err) {
		state.Message = "读取 Wallpaper Engine 配置失败：" + err.Error()
	}
	state.URL = fmt.Sprintf("http://127.0.0.1:%d/", state.Port)
	state.Running = wallpaperEngineRunning()
	if probe {
		state.Ready = probeWEDebugPort(state.Port, 700*time.Millisecond)
	}
	switch {
	case !state.Supported:
		state.Message = "仅 Windows 支持调试启动"
	case state.Message != "":
		// Keep the concrete read error.
	case state.Ready:
		state.Message = "调试端口已就绪，可在浏览器中查看当前壁纸"
	case state.Running:
		state.Message = "Wallpaper Engine 正在运行，但 CEF 调试端口尚未就绪"
	default:
		state.Message = "Wallpaper Engine 未运行；启动后会写入调试端口并等待就绪"
	}
	return state
}

func (s *Server) handleWEDebug(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		w.Header().Set("Allow", "GET")
		writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"error": "GET only"})
		return
	}
	if !s.checkToken(r) {
		writeJSON(w, http.StatusUnauthorized, map[string]any{"error": "token required"})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "debug": s.weDebugState(true)})
}

func (s *Server) handleWEDebugStart(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		w.Header().Set("Allow", "POST")
		writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"error": "POST only"})
		return
	}
	if !s.checkToken(r) {
		writeJSON(w, http.StatusUnauthorized, map[string]any{"error": "token required"})
		return
	}
	var req struct {
		Port int `json:"port"`
	}
	if r.Body != nil {
		_ = json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(&req)
	}
	state, err := s.startWEDebug(req.Port)
	if err != nil {
		writeJSON(w, http.StatusBadGateway, map[string]any{
			"ok":    false,
			"error": err.Error(),
			"debug": state,
		})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "debug": state})
}

func (s *Server) handleWEDebugOpen(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		w.Header().Set("Allow", "POST")
		writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"error": "POST only"})
		return
	}
	if !s.checkToken(r) {
		writeJSON(w, http.StatusUnauthorized, map[string]any{"error": "token required"})
		return
	}
	state := s.weDebugState(true)
	if !state.Ready {
		writeJSON(w, http.StatusConflict, map[string]any{
			"ok":    false,
			"error": "调试端口尚未就绪；请先以调试模式启动 Wallpaper Engine",
			"debug": state,
		})
		return
	}
	if err := openExternalURL(state.URL); err != nil {
		writeJSON(w, http.StatusBadGateway, map[string]any{"ok": false, "error": err.Error(), "debug": state})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "url": state.URL, "debug": state})
}

// startWEDebug stops WE, writes general.user.cefdevtoolsport to its config,
// and launches WE through a detached platform primitive. It never keeps a
// process handle or a job object tying WE to companion.
func (s *Server) startWEDebug(requestedPort int) (WEDebugState, error) {
	state := s.weDebugState(false)
	if !state.Supported {
		return state, errors.New("当前平台不支持调试启动 Wallpaper Engine")
	}
	if state.Exe == "" {
		return state, errors.New("没有找到 wallpaper64.exe / wallpaper32.exe，请确认 Wallpaper Engine 已安装")
	}
	port := requestedPort
	if port <= 0 {
		if strings.TrimSpace(os.Getenv("MYPAGE_WE_DEBUG_PORT")) != "" {
			port = weDebugPortFromEnv()
		} else {
			port = state.Port
		}
	}
	if port <= 0 {
		port = weDebugPortFromEnv()
	}
	if port < 1024 || port > 65535 {
		return state, fmt.Errorf("调试端口无效：%d", port)
	}
	if state.Running {
		if err := stopWallpaperEngineForDebug(); err != nil {
			return state, err
		}
	}
	if !waitWEDebugPortAvailable(port, 2500*time.Millisecond) {
		if state.Running {
			_ = launchWallpaperEngineDetached(state.Exe)
		}
		return state, fmt.Errorf("调试端口 %d 已被占用，请换一个端口或先关闭占用程序", port)
	}
	changed, _, err := setWEDebugPort(state.ConfigPath, port)
	if err != nil {
		// Don't leave the desktop without WE just because config writing failed.
		if state.Running {
			_ = launchWallpaperEngineDetached(state.Exe)
		}
		return state, fmt.Errorf("写入 Wallpaper Engine 调试端口失败：%w", err)
	}
	if err := launchWallpaperEngineDetached(state.Exe); err != nil {
		return state, fmt.Errorf("启动 Wallpaper Engine 失败：%w", err)
	}
	if err := waitForWEDebugPort(port, 20*time.Second); err != nil {
		state.Port = port
		state.URL = fmt.Sprintf("http://127.0.0.1:%d/", port)
		state.Running = wallpaperEngineRunning()
		state.Ready = false
		state.Message = "Wallpaper Engine 已启动，但调试端口尚未就绪；请稍后点击「刷新」再试"
		if changed {
			state.Message += "（已更新 config.json 的 cefdevtoolsport）"
		}
		return state, err
	}
	state = s.weDebugState(true)
	state.Message = "调试端口已就绪；点击「打开调试页」后在列表中选择 index.html"
	return state, nil
}

func readWEDebugPort(configPath string) (int, error) {
	data, err := os.ReadFile(configPath)
	if err != nil {
		return 0, err
	}
	data = bytes.TrimPrefix(data, []byte{0xEF, 0xBB, 0xBF})
	var root any
	dec := json.NewDecoder(bytes.NewReader(data))
	dec.UseNumber()
	if err := dec.Decode(&root); err != nil {
		return 0, err
	}
	port := 0
	var walk func(any)
	walk = func(value any) {
		switch node := value.(type) {
		case map[string]any:
			if general, ok := node["general"].(map[string]any); ok {
				if user, ok := general["user"].(map[string]any); ok {
					if raw, ok := user["cefdevtoolsport"]; ok && port == 0 {
						port = jsonPort(raw)
					}
				}
			}
			for _, child := range node {
				walk(child)
			}
		case []any:
			for _, child := range node {
				walk(child)
			}
		}
	}
	walk(root)
	if port == 0 {
		return 0, errors.New("config.json 中没有 general.user.cefdevtoolsport")
	}
	return port, nil
}

func setWEDebugPort(configPath string, port int) (bool, string, error) {
	data, err := os.ReadFile(configPath)
	if err != nil {
		return false, "", err
	}
	data = bytes.TrimPrefix(data, []byte{0xEF, 0xBB, 0xBF})
	var root any
	dec := json.NewDecoder(bytes.NewReader(data))
	dec.UseNumber()
	if err := dec.Decode(&root); err != nil {
		return false, "", err
	}
	found := 0
	changed := false
	var walk func(any)
	walk = func(value any) {
		switch node := value.(type) {
		case map[string]any:
			if general, ok := node["general"].(map[string]any); ok {
				if user, ok := general["user"].(map[string]any); ok {
					found++
					old := jsonPort(user["cefdevtoolsport"])
					if old != port {
						user["cefdevtoolsport"] = json.Number(strconv.Itoa(port))
						changed = true
					}
				}
			}
			for _, child := range node {
				walk(child)
			}
		case []any:
			for _, child := range node {
				walk(child)
			}
		}
	}
	walk(root)
	if found == 0 {
		return false, "", errors.New("config.json 中没有 general.user 配置")
	}
	if !changed {
		return false, "", nil
	}
	backupPath := configPath + ".wallpaper_mypage.bak"
	if _, err := os.Stat(backupPath); os.IsNotExist(err) {
		if err := os.WriteFile(backupPath, data, 0o644); err != nil {
			return false, "", fmt.Errorf("备份 config.json 失败：%w", err)
		}
	}
	out, err := json.MarshalIndent(root, "", "  ")
	if err != nil {
		return false, "", err
	}
	out = append(out, '\n')
	tmp := configPath + ".wallpaper_mypage.tmp"
	if err := os.WriteFile(tmp, out, 0o644); err != nil {
		return false, "", err
	}
	if err := os.Rename(tmp, configPath); err != nil {
		// Windows can refuse to replace an existing file while WE is shutting
		// down. The backup above is the safety net for this fallback.
		_ = os.Remove(configPath)
		if renameErr := os.Rename(tmp, configPath); renameErr != nil {
			return false, "", renameErr
		}
	}
	return true, backupPath, nil
}

func jsonPort(value any) int {
	switch v := value.(type) {
	case json.Number:
		n, _ := strconv.Atoi(v.String())
		return n
	case float64:
		return int(v)
	case int:
		return v
	case string:
		n, _ := strconv.Atoi(strings.TrimSpace(v))
		return n
	default:
		return 0
	}
}

func probeWEDebugPort(port int, timeout time.Duration) bool {
	if port <= 0 {
		return false
	}
	client := &http.Client{Timeout: timeout}
	res, err := client.Get(fmt.Sprintf("http://127.0.0.1:%d/json/version", port))
	if err != nil {
		return false
	}
	defer res.Body.Close()
	return res.StatusCode >= 200 && res.StatusCode < 300
}

func waitForWEDebugPort(port int, timeout time.Duration) error {
	deadline := time.Now().Add(timeout)
	for time.Now().Before(deadline) {
		if probeWEDebugPort(port, 600*time.Millisecond) {
			return nil
		}
		time.Sleep(350 * time.Millisecond)
	}
	return fmt.Errorf("等待 CEF 调试端口 %d 超时", port)
}

func weDebugPortAvailable(port int) bool {
	if port < 1024 || port > 65535 {
		return false
	}
	listener, err := net.Listen("tcp", fmt.Sprintf("127.0.0.1:%d", port))
	if err != nil {
		return false
	}
	_ = listener.Close()
	return true
}

func waitWEDebugPortAvailable(port int, timeout time.Duration) bool {
	deadline := time.Now().Add(timeout)
	for {
		if weDebugPortAvailable(port) {
			return true
		}
		if time.Now().After(deadline) {
			return false
		}
		time.Sleep(200 * time.Millisecond)
	}
}
