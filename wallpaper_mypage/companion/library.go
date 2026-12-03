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
	ID           string `json:"id"`
	Title        string `json:"title"`
	Type         string `json:"type"`
	Source       string `json:"source"`
	Kind         string `json:"kind"` // video / image
	CoverURL     string `json:"coverUrl,omitempty"`
	MediaURL     string `json:"mediaUrl,omitempty"`
	SourceName   string `json:"sourceName,omitempty"`
	NeedsConvert bool   `json:"needsConvert,omitempty"`
	Converted    bool   `json:"converted,omitempty"`
	Note         string `json:"note,omitempty"`
	PreviewPath  string `json:"-"`
	MediaPath    string `json:"-"`
	SourcePath   string `json:"-"`
	ProjectDir   string `json:"-"`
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

	// mypage_output.webm 是自动转码缓存；一旦存在就优先使用，避免每次重新转码。
	cached := findGeneratedWallpaper(dir, projectType == "video")
	if cached != "" {
		item.Kind = "video"
		item.MediaPath = cached
		item.Converted = true
		item.Note = "已转码：mypage_output.webm"
		return item, true
	}

	if projectType == "video" {
		sourcePath := ""
		if isAnyVideo(media) && !isAuxiliaryVideo(media) {
			sourcePath = media
		} else {
			sourcePath = findMostLikelyVideo(dir)
		}
		if sourcePath != "" {
			output := convertedWallpaperPath(sourcePath)
			if info, err := os.Stat(output); err == nil && !info.IsDir() && info.Size() > 0 {
				item.Kind = "video"
				item.MediaPath = output
				item.Converted = true
				item.Note = "已转码：mypage_output.webm"
				return item, true
			}
			item.SourcePath = sourcePath
			item.SourceName = filepath.Base(sourcePath)
			if isWebVideo(sourcePath) {
				item.Kind = "video"
				item.MediaPath = sourcePath
			} else {
				item.Kind = "image"
				item.NeedsConvert = true
				item.Note = "检测到视频源，点击自动转码为 mypage_output.webm"
			}
		}
	}

	if item.Kind == "" && cover != "" {
		item.Kind = "image"
		if projectType == "video" && item.SourcePath == "" && media != "" {
			item.Note = "没有找到可用的视频源，使用封面图"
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

var wallpaperVideoExts = map[string]bool{
	".webm": true, ".ogv": true, ".ogg": true,
	".mp4": true, ".m4v": true, ".mkv": true, ".mov": true,
	".avi": true, ".wmv": true, ".flv": true, ".ts": true,
	".m2ts": true, ".mpg": true, ".mpeg": true,
}

func isAnyVideo(path string) bool {
	return wallpaperVideoExts[strings.ToLower(filepath.Ext(path))]
}

func isAuxiliaryVideo(path string) bool {
	base := strings.ToLower(strings.TrimSuffix(filepath.Base(path), filepath.Ext(path)))
	for _, prefix := range []string{"preview", "cover", "thumbnail", "thumb", "icon", "logo", "banner", "poster", "sample", "trailer"} {
		if strings.HasPrefix(base, prefix) {
			return true
		}
	}
	return false
}

func isGeneratedWallpaperName(path string) bool {
	return strings.EqualFold(filepath.Base(path), "mypage_output.webm")
}

func isTemporaryOutputName(path string) bool {
	base := strings.ToLower(filepath.Base(path))
	return strings.HasPrefix(base, "mypage_output.") && base != "mypage_output.webm"
}

func convertedWallpaperPath(source string) string {
	return filepath.Join(filepath.Dir(source), "mypage_output.webm")
}

// findGeneratedWallpaper 查找自动转码缓存。根目录优先，其次在项目子目录里
// 查找同名文件；只有项目类型是 video 时才做递归搜索，避免扫描场景项目。
func findGeneratedWallpaper(dir string, scanNested bool) string {
	root := filepath.Join(dir, "mypage_output.webm")
	if info, err := os.Stat(root); err == nil && !info.IsDir() && info.Size() > 0 {
		return root
	}
	if !scanNested {
		return ""
	}
	found := ""
	_ = filepath.Walk(dir, func(path string, info os.FileInfo, err error) error {
		if err != nil || found != "" {
			return nil
		}
		if info.IsDir() {
			if path != dir && strings.HasPrefix(info.Name(), ".") {
				return filepath.SkipDir
			}
			return nil
		}
		if isGeneratedWallpaperName(path) && info.Size() > 0 {
			found = path
		}
		return nil
	})
	return found
}

// findMostLikelyVideo 从项目里挑选最可能是“壁纸本体”的视频：
// project.json 的 file 已由调用方优先处理；这里排除 preview/cover 等辅助视频，
// 再按文件名语义和体积排序，避免误拿预览或花絮。
func findMostLikelyVideo(dir string) string {
	type candidate struct {
		path  string
		score int64
		size  int64
	}
	candidates := make([]candidate, 0, 4)
	_ = filepath.Walk(dir, func(path string, info os.FileInfo, err error) error {
		if err != nil {
			return nil
		}
		if info.IsDir() {
			if path != dir && strings.HasPrefix(info.Name(), ".") {
				return filepath.SkipDir
			}
			return nil
		}
		if !info.Mode().IsRegular() || info.Size() <= 0 || !isAnyVideo(path) ||
			isAuxiliaryVideo(path) || isGeneratedWallpaperName(path) || isTemporaryOutputName(path) {
			return nil
		}
		base := strings.ToLower(filepath.Base(path))
		score := int64(0)
		for _, token := range []string{"wallpaper", "video", "loop", "main", "background"} {
			if strings.Contains(base, token) {
				score += 100
			}
		}
		switch strings.ToLower(filepath.Ext(path)) {
		case ".mp4", ".m4v":
			score += 30
		case ".webm", ".ogv", ".ogg":
			score += 25
		case ".mkv", ".mov":
			score += 15
		}
		// 大文件更可能是完整壁纸；上限避免单个超大文件完全压过命名线索。
		sizeScore := info.Size() / (1024 * 1024)
		if sizeScore > 300 {
			sizeScore = 300
		}
		score += sizeScore
		candidates = append(candidates, candidate{path: path, score: score, size: info.Size()})
		return nil
	})
	if len(candidates) == 0 {
		return ""
	}
	sort.SliceStable(candidates, func(i, j int) bool {
		if candidates[i].score != candidates[j].score {
			return candidates[i].score > candidates[j].score
		}
		if candidates[i].size != candidates[j].size {
			return candidates[i].size > candidates[j].size
		}
		return strings.ToLower(candidates[i].path) < strings.ToLower(candidates[j].path)
	})
	return candidates[0].path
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
	// 页面启动时会直接用 localStorage 里的 /wallpaper-media 地址请求背景，
	// 此时设置面板可能还没调用过 /wallpapers，snapshot 仍是空的。
	// 只读查找前先确保壁纸库已加载，否则合法视频会被误判成 404。
	for attempt := 0; attempt < 30; attempt++ {
		s.mu.RLock()
		need := s.wallpaperLastLoad.IsZero() || len(s.wallpaperSnapshot.Items) == 0
		loading := s.wallpaperLoading
		s.mu.RUnlock()
		if !need {
			break
		}
		if !loading {
			s.refreshWallpapers()
			break
		}
		time.Sleep(100 * time.Millisecond)
	}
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
	// MediaPath 只来自本机扫描到的 WallpaperItem，不是请求参数；
	// 部分 Workshop 项目目录是 junction，ProjectDir 与真实文件路径的
	// 字符串前缀不一致，不能再拿 withinDir 把合法视频判成越界。
	if path == "" || (!media && !withinDir(item.ProjectDir, path)) {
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
