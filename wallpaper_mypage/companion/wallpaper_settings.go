package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

// WallpaperSettings 是 companion 提供的一组基础壁纸属性。
//
// 这些字段和 project.json / Wallpaper Engine 的 general.properties 使用同一
// 套名称。companion 保存自己的副本，再通过 wallpaper*.exe -control
// applyProperties 应用到当前壁纸；不会改写用户安装目录里的 project.json。
type WallpaperSettings struct {
	Theme                string  `json:"theme"`
	ShowClock            bool    `json:"showclock"`
	ShowWidgets          bool    `json:"showwidgets"`
	ShowStatus           bool    `json:"showstatus"`
	AccentColor          string  `json:"accentcolor"` // Wallpaper Engine 的 "r g b"（0..1）
	CardOpacity          float64 `json:"cardopacity"`
	Visualizer           bool    `json:"visualizer"`
	NowPlaying           bool    `json:"nowplaying"`
	LyricsIndependent    bool    `json:"lyricsindependent"`
	LyricsAmbient        bool    `json:"lyricsambient"`
	LyricsAmbientSeconds int     `json:"lyricsambientseconds"`
	Shortcuts            bool    `json:"shortcuts"`
	ShortcutLimit        int     `json:"shortcutlimit"`
	BackgroundType       string  `json:"backgroundtype"`
	BackgroundURL        string  `json:"backgroundurl"`
	BackgroundOpacity    float64 `json:"backgroundopacity"`
	BackgroundBlur       float64 `json:"backgroundblur"`
	BackgroundDim        float64 `json:"backgrounddim"`
	UpdatedAt            string  `json:"updatedAt,omitempty"`
}

func defaultWallpaperSettings() WallpaperSettings {
	return WallpaperSettings{
		Theme:                "dark",
		ShowClock:            true,
		ShowWidgets:          true,
		ShowStatus:           true,
		AccentColor:          "0.96 0.96 0.96",
		CardOpacity:          0.78,
		Visualizer:           true,
		NowPlaying:           true,
		LyricsIndependent:    true,
		LyricsAmbient:        true,
		LyricsAmbientSeconds: 10,
		Shortcuts:            true,
		ShortcutLimit:        12,
		BackgroundType:       "theme",
		BackgroundOpacity:    0.72,
		BackgroundBlur:       0,
		BackgroundDim:        0.28,
	}
}

func wallpaperSettingsPath() string {
	return filepath.Join(AppDataDir(), "wallpaper-settings.json")
}

// findCompanionProjectDir 找到当前壁纸工程根目录：优先环境变量，其次从
// companion exe / 当前目录向上找带 project.json 的 Mypage 工程。
func findCompanionProjectDir() string {
	if dir := strings.TrimSpace(os.Getenv("MYPAGE_PROJECT_DIR")); dir != "" {
		if isCompanionProject(dir) {
			return filepath.Clean(dir)
		}
	}
	for _, dir := range projectDirCandidates() {
		if isCompanionProject(dir) {
			return dir
		}
	}
	return ""
}

func projectDirCandidates() []string {
	dirs := []string{}
	seen := map[string]bool{}
	addAncestors := func(dir string) {
		dir = strings.TrimSpace(dir)
		if dir == "" {
			return
		}
		if abs, err := filepath.Abs(dir); err == nil {
			dir = abs
		}
		dir = filepath.Clean(dir)
		for i := 0; i < 5; i++ {
			if !seen[dir] {
				seen[dir] = true
				dirs = append(dirs, dir)
			}
			parent := filepath.Dir(dir)
			if parent == dir {
				break
			}
			dir = parent
		}
	}
	if exe, err := os.Executable(); err == nil {
		addAncestors(filepath.Dir(exe))
	}
	if cwd, err := os.Getwd(); err == nil {
		addAncestors(cwd)
	}
	return dirs
}

func isCompanionProject(dir string) bool {
	raw, err := os.ReadFile(filepath.Join(dir, "project.json"))
	if err != nil {
		return false
	}
	var doc struct {
		Title string `json:"title"`
		File  string `json:"file"`
	}
	if err := json.Unmarshal(raw, &doc); err != nil {
		return false
	}
	title := strings.ToLower(strings.TrimSpace(doc.Title))
	if strings.Contains(title, "mypage") {
		return true
	}
	// 允许用户改名，但工程里必须有 companion 和 index.html。
	if strings.TrimSpace(doc.File) == "index.html" {
		if info, err := os.Stat(filepath.Join(dir, "companion")); err == nil && info.IsDir() {
			return true
		}
	}
	return false
}

func (s *Server) wallpaperSettings() WallpaperSettings {
	settings := defaultWallpaperSettings()
	if project := findCompanionProjectDir(); project != "" {
		for key, value := range readCompanionProjectProperties(project) {
			applyProjectPropertyToSettings(&settings, key, value)
		}
	}
	if data, err := os.ReadFile(wallpaperSettingsPath()); err == nil {
		// 用项目默认值打底，再让 companion 已保存的值覆盖缺失字段。
		_ = json.Unmarshal(data, &settings)
	}
	return normalizeWallpaperSettings(settings)
}

func readCompanionProjectProperties(dir string) map[string]any {
	data, err := os.ReadFile(filepath.Join(dir, "project.json"))
	if err != nil {
		return nil
	}
	var doc struct {
		General struct {
			Properties map[string]struct {
				Value any `json:"value"`
			} `json:"properties"`
		} `json:"general"`
	}
	if err := json.Unmarshal(data, &doc); err != nil {
		return nil
	}
	out := make(map[string]any, len(doc.General.Properties))
	for key, item := range doc.General.Properties {
		out[key] = item.Value
	}
	return out
}

func applyProjectPropertyToSettings(settings *WallpaperSettings, key string, value any) {
	key = strings.ToLower(strings.TrimSpace(key))
	switch key {
	case "theme":
		if v := strings.ToLower(asString(value)); v != "" {
			settings.Theme = v
		}
	case "showclock":
		settings.ShowClock = asBool(value)
	case "showwidgets":
		settings.ShowWidgets = asBool(value)
	case "showstatus":
		settings.ShowStatus = asBool(value)
	case "accentcolor":
		if v := asString(value); strings.TrimSpace(v) != "" {
			settings.AccentColor = v
		}
	case "cardopacity":
		settings.CardOpacity = asFloat(value)
	case "visualizer":
		settings.Visualizer = asBool(value)
	case "nowplaying":
		settings.NowPlaying = asBool(value)
	case "lyricsindependent":
		settings.LyricsIndependent = asBool(value)
	case "lyricsambient":
		settings.LyricsAmbient = asBool(value)
	case "lyricsambientseconds":
		settings.LyricsAmbientSeconds = int(asFloat(value))
	case "shortcuts":
		settings.Shortcuts = asBool(value)
	case "shortcutlimit":
		settings.ShortcutLimit = int(asFloat(value))
	case "backgroundtype":
		settings.BackgroundType = strings.ToLower(asString(value))
	case "backgroundurl":
		settings.BackgroundURL = asString(value)
	case "backgroundopacity":
		settings.BackgroundOpacity = asFloat(value)
	case "backgroundblur":
		settings.BackgroundBlur = asFloat(value)
	case "backgrounddim":
		settings.BackgroundDim = asFloat(value)
	}
}

func normalizeWallpaperSettings(settings WallpaperSettings) WallpaperSettings {
	switch settings.Theme {
	case "dark", "light", "auto":
	default:
		settings.Theme = "dark"
	}
	settings.AccentColor = normalizeWEColor(settings.AccentColor)
	settings.CardOpacity = clampFloat(settings.CardOpacity, 0.2, 1)
	settings.LyricsAmbientSeconds = clampInt(settings.LyricsAmbientSeconds, 3, 120)
	settings.ShortcutLimit = clampInt(settings.ShortcutLimit, 4, 24)
	switch settings.BackgroundType {
	case "theme", "image", "video", "none":
	default:
		settings.BackgroundType = "theme"
	}
	settings.BackgroundURL = strings.TrimSpace(settings.BackgroundURL)
	settings.BackgroundOpacity = clampFloat(settings.BackgroundOpacity, 0, 1)
	settings.BackgroundBlur = clampFloat(settings.BackgroundBlur, 0, 40)
	settings.BackgroundDim = clampFloat(settings.BackgroundDim, 0, 0.8)
	return settings
}

func wallpaperProperties(settings WallpaperSettings) map[string]any {
	return map[string]any{
		"theme":                settings.Theme,
		"showclock":            settings.ShowClock,
		"showwidgets":          settings.ShowWidgets,
		"showstatus":           settings.ShowStatus,
		"accentcolor":          normalizeWEColor(settings.AccentColor),
		"cardopacity":          settings.CardOpacity,
		"visualizer":           settings.Visualizer,
		"nowplaying":           settings.NowPlaying,
		"lyricsindependent":    settings.LyricsIndependent,
		"lyricsambient":        settings.LyricsAmbient,
		"lyricsambientseconds": settings.LyricsAmbientSeconds,
		"shortcuts":            settings.Shortcuts,
		"shortcutlimit":        settings.ShortcutLimit,
		"backgroundtype":       settings.BackgroundType,
		"backgroundurl":        settings.BackgroundURL,
		"backgroundopacity":    settings.BackgroundOpacity,
		"backgroundblur":       settings.BackgroundBlur,
		"backgrounddim":        settings.BackgroundDim,
	}
}

// encodeWallpaperProperties 生成 Wallpaper Engine -control applyProperties 的
// RAW 参数。WE 文档要求 JSON 外层带圆括号：RAW~({...})~END。
func encodeWallpaperProperties(properties map[string]any) (string, error) {
	data, err := json.Marshal(properties)
	if err != nil {
		return "", err
	}
	return "RAW~(" + string(data) + ")~END", nil
}

func writeWallpaperSettings(settings WallpaperSettings) error {
	settings = normalizeWallpaperSettings(settings)
	settings.UpdatedAt = time.Now().UTC().Format(time.RFC3339)
	data, err := json.MarshalIndent(settings, "", "  ")
	if err != nil {
		return err
	}
	path := wallpaperSettingsPath()
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return err
	}
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, data, 0o600); err != nil {
		return err
	}
	if err := os.Rename(tmp, path); err != nil {
		if removeErr := os.Remove(path); removeErr != nil && !errors.Is(removeErr, os.ErrNotExist) {
			return err
		}
		if retryErr := os.Rename(tmp, path); retryErr != nil {
			return retryErr
		}
	}
	return nil
}

func (s *Server) saveAndApplyWallpaperSettings(settings WallpaperSettings) (WallpaperSettings, bool, string, error) {
	settings = normalizeWallpaperSettings(settings)
	settings.UpdatedAt = time.Now().UTC().Format(time.RFC3339)
	if err := writeWallpaperSettings(settings); err != nil {
		return settings, false, "", err
	}
	project := findCompanionProjectDir()
	if project == "" {
		return settings, false, "设置已保存，但没有找到 Mypage 壁纸工程目录", nil
	}
	applied, message, err := applyWallpaperPropertiesToEngine(project, wallpaperProperties(settings))
	if err != nil {
		return settings, false, firstNonEmpty(message, "已保存，但应用 Wallpaper Engine 属性失败"), err
	}
	return settings, applied, message, nil
}

func (s *Server) handleWallpaperSettings(w http.ResponseWriter, r *http.Request) {
	if !s.checkToken(r) {
		writeJSON(w, http.StatusUnauthorized, map[string]any{"ok": false, "error": "token required"})
		return
	}
	switch r.Method {
	case http.MethodGet:
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "settings": s.wallpaperSettings()})
	case http.MethodPost:
		// 以当前值为底再解码，允许 API 只提交部分字段；GUI 会提交完整表单。
		settings := s.wallpaperSettings()
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20)).Decode(&settings); err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "bad json"})
			return
		}
		saved, applied, message, err := s.saveAndApplyWallpaperSettings(settings)
		result := map[string]any{"ok": err == nil, "settings": saved, "applied": applied, "message": message}
		if err != nil {
			result["error"] = err.Error()
		}
		writeJSON(w, http.StatusOK, result)
	default:
		w.Header().Set("Allow", "GET, POST")
		writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"ok": false, "error": "GET or POST only"})
	}
}

func asString(value any) string {
	switch v := value.(type) {
	case string:
		return v
	case json.Number:
		return v.String()
	case float64:
		return strconv.FormatFloat(v, 'f', -1, 64)
	default:
		return ""
	}
}

func asFloat(value any) float64 {
	switch v := value.(type) {
	case float64:
		return v
	case float32:
		return float64(v)
	case int:
		return float64(v)
	case int64:
		return float64(v)
	case json.Number:
		n, _ := v.Float64()
		return n
	case string:
		n, _ := strconv.ParseFloat(strings.TrimSpace(v), 64)
		return n
	default:
		return 0
	}
}

func asBool(value any) bool {
	switch v := value.(type) {
	case bool:
		return v
	case string:
		v = strings.ToLower(strings.TrimSpace(v))
		return v == "true" || v == "1" || v == "on" || v == "yes"
	case float64:
		return v != 0
	case int:
		return v != 0
	default:
		return false
	}
}

func clampFloat(v, min, max float64) float64 {
	if math.IsNaN(v) || math.IsInf(v, 0) {
		return min
	}
	if v < min {
		return min
	}
	if v > max {
		return max
	}
	return v
}

func clampInt(v, min, max int) int {
	if v < min {
		return min
	}
	if v > max {
		return max
	}
	return v
}

func normalizeWEColor(value string) string {
	value = strings.TrimSpace(value)
	if value == "" {
		return "0.960 0.960 0.960"
	}
	if strings.HasPrefix(value, "#") {
		if hexValue, ok := hexToWEColor(value); ok {
			return hexValue
		}
	}
	parts := strings.Fields(value)
	if len(parts) != 3 {
		return "0.960 0.960 0.960"
	}
	out := make([]string, 0, 3)
	for _, part := range parts {
		n, err := strconv.ParseFloat(part, 64)
		if err != nil || math.IsNaN(n) || math.IsInf(n, 0) {
			return "0.960 0.960 0.960"
		}
		n = clampFloat(n, 0, 1)
		out = append(out, fmt.Sprintf("%.3f", n))
	}
	return strings.Join(out, " ")
}

func hexToWEColor(value string) (string, bool) {
	raw := strings.TrimPrefix(strings.TrimSpace(value), "#")
	if len(raw) == 3 {
		raw = string([]byte{raw[0], raw[0], raw[1], raw[1], raw[2], raw[2]})
	}
	if len(raw) != 6 {
		return "", false
	}
	v, err := strconv.ParseUint(raw, 16, 32)
	if err != nil {
		return "", false
	}
	r := float64((v>>16)&0xff) / 255
	g := float64((v>>8)&0xff) / 255
	b := float64(v&0xff) / 255
	return fmt.Sprintf("%.3f %.3f %.3f", r, g, b), true
}

func weColorToHex(value string) string {
	parts := strings.Fields(strings.TrimSpace(value))
	if len(parts) != 3 {
		return "#F5F5F5"
	}
	channels := make([]int, 0, 3)
	for _, part := range parts {
		n, err := strconv.ParseFloat(part, 64)
		if err != nil || math.IsNaN(n) || math.IsInf(n, 0) {
			return "#F5F5F5"
		}
		channels = append(channels, int(math.Round(clampFloat(n, 0, 1)*255)))
	}
	return fmt.Sprintf("#%02X%02X%02X", channels[0], channels[1], channels[2])
}
