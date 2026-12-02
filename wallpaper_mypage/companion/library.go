package main

// 壁纸库：只读 Wallpaper Engine 的 project.json，给 Web 壁纸提供“选一张当背景”。
// 不调用 Wallpaper Engine 私有 API，也不修改用户的项目文件。

import (
	"bytes"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"sort"
	"strings"
	"time"
)

type WallpaperItem struct {
	ID          string `json:"id"`
	Title       string `json:"title"`
	Type        string `json:"type"`
	Source      string `json:"source"`
	Kind        string `json:"kind"` // video / image
	CoverURL    string `json:"coverUrl,omitempty"`
	MediaURL    string `json:"mediaUrl,omitempty"`
	Note        string `json:"note,omitempty"`
	PreviewPath string `json:"-"`
	MediaPath   string `json:"-"`
	ProjectDir  string `json:"-"`
}

type WallpaperSnapshot struct {
	UpdatedAt string          `json:"updatedAt"`
	Items     []WallpaperItem `json:"items"`
	Error     string          `json:"error,omitempty"`
}

type wallpaperRoot struct {
	Path   string
	Source string
}

func (s *Server) refreshWallpapers() {
	s.mu.Lock()
	if s.wallpaperLoading {
		s.mu.Unlock()
		return
	}
	s.wallpaperLoading = true
	s.mu.Unlock()

	items, err := scanWallpaperLibrary()
	s.mu.Lock()
	defer s.mu.Unlock()
	s.wallpaperLoading = false
	s.wallpaperLastLoad = time.Now()
	s.wallpaperSnapshot.UpdatedAt = s.wallpaperLastLoad.Format(time.RFC3339)
	if err != nil {
		s.wallpaperSnapshot.Error = err.Error()
		if s.wallpaperSnapshot.Items == nil {
			s.wallpaperSnapshot.Items = []WallpaperItem{}
		}
		return
	}
	s.wallpaperSnapshot.Items = items
	s.wallpaperSnapshot.Error = ""
}

func scanWallpaperLibrary() ([]WallpaperItem, error) {
	roots, err := discoverWallpaperRoots()
	if err != nil {
		return nil, err
	}
	if len(roots) == 0 {
		return nil, errors.New("没有找到 Wallpaper Engine 壁纸目录")
	}

	items := make([]WallpaperItem, 0, 64)
	seen := map[string]bool{}
	for _, root := range roots {
		entries, err := os.ReadDir(root.Path)
		if err != nil {
			continue
		}
		for _, entry := range entries {
			if !entry.IsDir() {
				continue
			}
			dir := filepath.Join(root.Path, entry.Name())
			key := strings.ToLower(filepath.Clean(dir))
			if seen[key] {
				continue
			}
			item, ok := readWallpaperProject(dir, root.Source)
			if !ok {
				continue
			}
			seen[key] = true
			items = append(items, item)
			if len(items) >= 2000 {
				break
			}
		}
	}

	sort.SliceStable(items, func(i, j int) bool {
		if items[i].Title != items[j].Title {
			return strings.ToLower(items[i].Title) < strings.ToLower(items[j].Title)
		}
		return items[i].ID < items[j].ID
	})
	if len(items) == 0 {
		return nil, errors.New("壁纸目录里没有可读取的 project.json")
	}
	return items, nil
}

func readWallpaperProject(dir, source string) (WallpaperItem, bool) {
	raw, err := os.ReadFile(filepath.Join(dir, "project.json"))
	if err != nil {
		return WallpaperItem{}, false
	}
	var meta struct {
		Title   string `json:"title"`
		Type    string `json:"type"`
		File    string `json:"file"`
		Preview string `json:"preview"`
	}
	raw = bytes.TrimPrefix(raw, []byte{0xEF, 0xBB, 0xBF})
	if err := json.Unmarshal(raw, &meta); err != nil {
		return WallpaperItem{}, false
	}
	title := strings.TrimSpace(meta.Title)
	if title == "" {
		title = filepath.Base(dir)
	}
	projectType := strings.ToLower(strings.TrimSpace(meta.Type))
	if projectType == "" {
		projectType = "unknown"
	}

	cover := resolveProjectAsset(dir, meta.Preview)
	if cover == "" || !isImageFile(cover) {
		cover = findPreviewFallback(dir)
	}
	media := resolveProjectAsset(dir, meta.File)

	item := WallpaperItem{
		ID:          stableID(filepath.Join(dir, "project.json")),
		Title:       title,
		Type:        projectType,
		Source:      source,
		ProjectDir:  dir,
		PreviewPath: cover,
	}
	if projectType == "video" && isWebVideo(media) {
		item.Kind = "video"
		item.MediaPath = media
	} else if cover != "" {
		item.Kind = "image"
		if projectType == "video" && media != "" {
			item.Note = "这个视频不是 WebM / OGV，壁纸里使用它的封面图"
		}
	}
	if item.Kind == "" {
		return WallpaperItem{}, false
	}
	return item, true
}

func resolveProjectAsset(dir, raw string) string {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return ""
	}
	raw = strings.TrimPrefix(raw, "file:///")
	raw = strings.ReplaceAll(raw, `\\`, "/")
	path := raw
	if !filepath.IsAbs(path) {
		path = filepath.Join(dir, filepath.FromSlash(raw))
	}
	path = filepath.Clean(path)
	if !withinDir(dir, path) {
		return ""
	}
	info, err := os.Stat(path)
	if err != nil || info.IsDir() {
		return ""
	}
	return path
}

func findPreviewFallback(dir string) string {
	for _, name := range []string{"preview.png", "preview.jpg", "preview.jpeg", "preview.webp", "preview.gif"} {
		path := filepath.Join(dir, name)
		if info, err := os.Stat(path); err == nil && !info.IsDir() {
			return path
		}
	}
	return ""
}

func withinDir(base, target string) bool {
	rel, err := filepath.Rel(base, target)
	if err != nil {
		return false
	}
	return rel != ".." && !strings.HasPrefix(rel, ".."+string(os.PathSeparator))
}

func isImageFile(path string) bool {
	switch strings.ToLower(filepath.Ext(path)) {
	case ".jpg", ".jpeg", ".png", ".webp", ".gif", ".avif":
		return true
	default:
		return false
	}
}

func isWebVideo(path string) bool {
	switch strings.ToLower(filepath.Ext(path)) {
	case ".webm", ".ogv", ".ogg":
		return true
	default:
		return false
	}
}

func discoverWallpaperRoots() ([]wallpaperRoot, error) {
	if raw := strings.TrimSpace(os.Getenv("GO_HOMEPAGE_WALLPAPER_ROOTS")); raw != "" {
		out := make([]wallpaperRoot, 0, 4)
		for _, part := range filepath.SplitList(raw) {
			part = strings.TrimSpace(part)
			if part != "" {
				out = append(out, wallpaperRoot{Path: part, Source: "custom"})
			}
		}
		return out, nil
	}
	if runtime.GOOS != "windows" {
		return nil, errors.New("壁纸库读取仅支持 Windows")
	}

	var roots []wallpaperRoot
	add := func(path, source string) {
		path = strings.TrimSpace(path)
		if path == "" {
			return
		}
		info, err := os.Stat(path)
		if err != nil || !info.IsDir() {
			return
		}
		clean := filepath.Clean(path)
		for _, existing := range roots {
			if strings.EqualFold(existing.Path, clean) {
				return
			}
		}
		roots = append(roots, wallpaperRoot{Path: clean, Source: source})
	}

	for _, steam := range discoverSteamRoots() {
		we := filepath.Join(steam, "steamapps", "common", "wallpaper_engine")
		add(filepath.Join(we, "projects", "myprojects"), "myprojects")
		add(filepath.Join(we, "projects", "431960"), "workshop")
		add(filepath.Join(we, "projects", "backup"), "backup")
		add(filepath.Join(steam, "steamapps", "workshop", "content", "431960"), "workshop")
	}
	return roots, nil
}

func discoverSteamRoots() []string {
	seen := map[string]bool{}
	var out []string
	add := func(path string) {
		path = strings.TrimSpace(path)
		if path == "" {
			return
		}
		path = filepath.Clean(path)
		if info, err := os.Stat(path); err != nil || !info.IsDir() {
			return
		}
		key := strings.ToLower(path)
		if seen[key] {
			return
		}
		seen[key] = true
		out = append(out, path)
	}

	programFiles := []string{
		os.Getenv("ProgramFiles(x86)"),
		os.Getenv("ProgramFiles"),
		`C:\Program Files (x86)`,
		`C:\Program Files`,
	}
	for _, base := range programFiles {
		if base != "" {
			add(filepath.Join(base, "Steam"))
		}
	}

	for _, key := range []struct {
		Path string
		Name string
	}{
		{`HKCU\Software\Valve\Steam`, "SteamPath"},
		{`HKLM\SOFTWARE\WOW6432Node\Valve\Steam`, "InstallPath"},
		{`HKLM\SOFTWARE\Valve\Steam`, "InstallPath"},
	} {
		if path := readRegistryValue(key.Path, key.Name); path != "" {
			add(path)
		}
	}

	// steamapps/libraryfolders.vdf 列出所有 Steam 库；Wallpaper Engine 可能装在别的盘。
	baseRoots := append([]string(nil), out...)
	for _, steam := range baseRoots {
		data, err := os.ReadFile(filepath.Join(steam, "steamapps", "libraryfolders.vdf"))
		if err != nil {
			continue
		}
		for _, match := range regexp.MustCompile(`"path"\s+"([^"]+)"`).FindAllStringSubmatch(string(data), -1) {
			add(strings.ReplaceAll(match[1], `\\`, `\`))
		}
	}
	return out
}

func readRegistryValue(key, name string) string {
	out, err := hideCommand(exec.Command("reg", "query", key, "/v", name)).Output()
	if err != nil {
		return ""
	}
	lines := strings.Split(string(out), "\n")
	for _, line := range lines {
		fields := strings.Fields(line)
		if len(fields) < 3 || !strings.EqualFold(fields[0], name) {
			continue
		}
		for i, field := range fields {
			if strings.EqualFold(field, "REG_SZ") || strings.EqualFold(field, "REG_EXPAND_SZ") {
				return strings.Join(fields[i+1:], " ")
			}
		}
	}
	return ""
}

func (s *Server) wallpaperByID(id string) *WallpaperItem {
	s.mu.RLock()
	defer s.mu.RUnlock()
	for i := range s.wallpaperSnapshot.Items {
		if s.wallpaperSnapshot.Items[i].ID == id {
			copy := s.wallpaperSnapshot.Items[i]
			return &copy
		}
	}
	return nil
}

func (s *Server) wallpaperAssetURL(pathname, id string) string {
	u := url.URL{Path: pathname}
	q := u.Query()
	q.Set("id", id)
	q.Set("token", s.token)
	u.RawQuery = q.Encode()
	return u.String()
}

func (s *Server) handleWallpapers(w http.ResponseWriter, r *http.Request) {
	if !s.checkToken(r) {
		writeJSON(w, http.StatusUnauthorized, map[string]any{"error": "token required"})
		return
	}
	s.mu.RLock()
	need := s.wallpaperLastLoad.IsZero() || time.Since(s.wallpaperLastLoad) > 60*time.Second || r.URL.Query().Get("refresh") == "1"
	loading := s.wallpaperLoading
	s.mu.RUnlock()
	if need && !loading {
		s.refreshWallpapers()
	}

	s.mu.RLock()
	out := s.wallpaperSnapshot
	out.Items = append([]WallpaperItem(nil), s.wallpaperSnapshot.Items...)
	s.mu.RUnlock()
	if out.Items == nil {
		out.Items = []WallpaperItem{}
	}
	for i := range out.Items {
		if out.Items[i].PreviewPath != "" {
			out.Items[i].CoverURL = s.wallpaperAssetURL("/wallpaper-cover", out.Items[i].ID)
		}
		if out.Items[i].MediaPath != "" {
			out.Items[i].MediaURL = s.wallpaperAssetURL("/wallpaper-media", out.Items[i].ID)
		}
	}
	writeJSON(w, http.StatusOK, out)
}

func (s *Server) handleWallpaperCover(w http.ResponseWriter, r *http.Request) {
	s.serveWallpaperAsset(w, r, false)
}

func (s *Server) handleWallpaperMedia(w http.ResponseWriter, r *http.Request) {
	s.serveWallpaperAsset(w, r, true)
}

func (s *Server) serveWallpaperAsset(w http.ResponseWriter, r *http.Request, media bool) {
	if !s.checkToken(r) {
		http.NotFound(w, r)
		return
	}
	item := s.wallpaperByID(r.URL.Query().Get("id"))
	if item == nil {
		http.NotFound(w, r)
		return
	}
	path := item.PreviewPath
	if media {
		path = item.MediaPath
	}
	if path == "" || !withinDir(item.ProjectDir, path) {
		http.NotFound(w, r)
		return
	}
	if info, err := os.Stat(path); err != nil || info.IsDir() {
		http.NotFound(w, r)
		return
	}
	switch strings.ToLower(filepath.Ext(path)) {
	case ".webm":
		w.Header().Set("Content-Type", "video/webm")
	case ".ogv", ".ogg":
		w.Header().Set("Content-Type", "video/ogg")
	case ".mp4", ".m4v":
		w.Header().Set("Content-Type", "video/mp4")
	}
	w.Header().Set("Cache-Control", "private, max-age=600")
	http.ServeFile(w, r, path)
}
