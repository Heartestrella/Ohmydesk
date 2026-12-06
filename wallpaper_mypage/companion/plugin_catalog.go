package main

import (
	"encoding/json"
	"errors"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strings"
)

// PluginCatalogEntry 是 companion 面板里的“可安装插件”条目。
//
// 数据来自壁纸工程里的 plugins/plugins.json。所有相对路径都保持为页面
// 可直接使用的 ./plugins/...；安装动作只登记 pending，真正的 localStorage
// 写入仍由壁纸页在下次同步时完成。
type PluginCatalogEntry struct {
	ID          string         `json:"id"`
	Name        string         `json:"name"`
	Version     string         `json:"version,omitempty"`
	Description string         `json:"description,omitempty"`
	Source      string         `json:"source,omitempty"`
	Entry       string         `json:"entry,omitempty"`
	ManifestURL string         `json:"manifestUrl,omitempty"`
	Repo        string         `json:"repo,omitempty"`
	Icon        string         `json:"icon,omitempty"`
	Size        string         `json:"size,omitempty"`
	Author      string         `json:"author,omitempty"`
	Engine      string         `json:"engine,omitempty"`
	Official    bool           `json:"official"`
	Tags        []string       `json:"tags,omitempty"`
	Options     map[string]any `json:"options,omitempty"`
	Installable bool           `json:"installable"`
	Note        string         `json:"note,omitempty"`
}

type PluginCatalog struct {
	OK      bool                 `json:"ok"`
	Path    string               `json:"path,omitempty"`
	Updated string               `json:"updated,omitempty"`
	Plugins []PluginCatalogEntry `json:"plugins"`
	Error   string               `json:"error,omitempty"`
}

type pluginCatalogFile struct {
	Schema  int                      `json:"schema"`
	Name    string                   `json:"name"`
	Updated string                   `json:"updated"`
	Plugins []pluginCatalogRawRecord `json:"plugins"`
}

type pluginCatalogRawRecord struct {
	ID          string         `json:"id"`
	Source      string         `json:"source"`
	Entry       string         `json:"entry"`
	URL         string         `json:"url"`
	Manifest    string         `json:"manifest"`
	ManifestURL string         `json:"manifestUrl"`
	Name        string         `json:"name"`
	Version     string         `json:"version"`
	Description string         `json:"description"`
	Repo        string         `json:"repo"`
	Icon        string         `json:"icon"`
	Size        string         `json:"size"`
	Author      string         `json:"author"`
	Engine      string         `json:"engine"`
	Official    *bool          `json:"official"`
	Tags        []string       `json:"tags"`
	Options     map[string]any `json:"options"`
}

// pluginCatalogPath 允许测试和 Linux 预览使用外部插件目录。
func pluginCatalogPath() string {
	if path := strings.TrimSpace(os.Getenv("MYPAGE_PLUGIN_CATALOG")); path != "" {
		return path
	}
	for _, path := range pluginCatalogCandidates() {
		if info, err := os.Stat(path); err == nil && !info.IsDir() {
			return path
		}
	}
	return ""
}

func pluginCatalogCandidates() []string {
	dirs := make([]string, 0, 8)
	seen := map[string]bool{}
	addDir := func(dir string) {
		dir = strings.TrimSpace(dir)
		if dir == "" {
			return
		}
		if abs, err := filepath.Abs(dir); err == nil {
			dir = abs
		}
		dir = filepath.Clean(dir)
		if seen[dir] {
			return
		}
		seen[dir] = true
		dirs = append(dirs, dir)
	}
	addAncestors := func(dir string) {
		dir = filepath.Clean(dir)
		for i := 0; i < 5; i++ {
			addDir(dir)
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
	if project := findCompanionProjectDir(); project != "" {
		addDir(project)
	}
	out := make([]string, 0, len(dirs)*2)
	for _, dir := range dirs {
		out = append(out, filepath.Join(dir, "plugins", "plugins.json"))
		out = append(out, filepath.Join(dir, "static", "plugins", "plugins.json"))
	}
	return out
}

func loadPluginCatalogFrom(path string) PluginCatalog {
	catalog := PluginCatalog{OK: true, Path: path, Plugins: []PluginCatalogEntry{}}
	if strings.TrimSpace(path) == "" {
		catalog.OK = false
		catalog.Error = "没有找到 plugins/plugins.json；请确认壁纸工程完整"
		return catalog
	}
	data, err := os.ReadFile(path)
	if err != nil {
		catalog.OK = false
		catalog.Error = "读取插件目录失败：" + err.Error()
		return catalog
	}
	var file pluginCatalogFile
	if err := json.Unmarshal(data, &file); err != nil {
		catalog.OK = false
		catalog.Error = "解析插件目录失败：" + err.Error()
		return catalog
	}
	catalog.Updated = strings.TrimSpace(file.Updated)
	for _, raw := range file.Plugins {
		entry, ok := catalogEntryFromRaw(raw)
		if ok {
			catalog.Plugins = append(catalog.Plugins, entry)
		}
	}
	sort.Slice(catalog.Plugins, func(i, j int) bool {
		if catalog.Plugins[i].Name == catalog.Plugins[j].Name {
			return catalog.Plugins[i].ID < catalog.Plugins[j].ID
		}
		return catalog.Plugins[i].Name < catalog.Plugins[j].Name
	})
	return catalog
}

func catalogEntryFromRaw(raw pluginCatalogRawRecord) (PluginCatalogEntry, bool) {
	id := strings.TrimSpace(raw.ID)
	if id == "" {
		return PluginCatalogEntry{}, false
	}
	source := strings.ToLower(strings.TrimSpace(raw.Source))
	if source == "" {
		source = "bundled"
	}
	if source == "repository" {
		source = "repo"
	}
	entry := PluginCatalogEntry{
		ID:          id,
		Name:        strings.TrimSpace(raw.Name),
		Version:     strings.TrimSpace(raw.Version),
		Description: strings.TrimSpace(raw.Description),
		Source:      source,
		Entry:       pagePluginURL(firstNonEmpty(raw.Entry, raw.URL)),
		ManifestURL: pagePluginURL(firstNonEmpty(raw.Manifest, raw.ManifestURL)),
		Repo:        strings.TrimSpace(raw.Repo),
		Icon:        strings.TrimSpace(raw.Icon),
		Size:        strings.TrimSpace(raw.Size),
		Author:      strings.TrimSpace(raw.Author),
		Engine:      strings.TrimSpace(raw.Engine),
		Tags:        cleanStringList(raw.Tags),
		Options:     raw.Options,
	}
	if entry.Name == "" {
		entry.Name = id
	}
	if entry.Size == "" {
		entry.Size = "medium"
	}
	if entry.Engine == "" {
		entry.Engine = "js"
	}
	if raw.Official == nil {
		entry.Official = source == "bundled"
	} else {
		entry.Official = *raw.Official
	}
	if entry.ManifestURL == "" && entry.Entry != "" {
		entry.ManifestURL = derivePageManifestURL(entry.Entry)
	}
	entry.Installable = source == "bundled" && entry.Entry != "" && entry.ManifestURL != "" && entry.Version != ""
	if !entry.Installable {
		switch {
		case source != "bundled":
			entry.Note = "外部仓库插件请到壁纸页安装；companion 只负责内置插件"
		case entry.Entry == "" || entry.ManifestURL == "":
			entry.Note = "插件注册表缺少 entry / manifest 地址"
		case entry.Version == "":
			entry.Note = "插件注册表缺少版本号"
		}
	}
	return entry, true
}

func pagePluginURL(raw string) string {
	raw = strings.TrimSpace(strings.ReplaceAll(raw, "\\", "/"))
	if raw == "" {
		return ""
	}
	if strings.HasPrefix(raw, "http://") || strings.HasPrefix(raw, "https://") || strings.HasPrefix(raw, "data:") {
		return raw
	}
	if strings.HasPrefix(raw, "//") {
		return "https:" + raw
	}
	if strings.HasPrefix(raw, "./") || strings.HasPrefix(raw, "../") {
		return raw
	}
	if strings.HasPrefix(raw, "/") {
		return "." + raw
	}
	return "./" + raw
}

func derivePageManifestURL(entry string) string {
	if strings.HasSuffix(entry, ".js") {
		return strings.TrimSuffix(entry, ".js") + ".manifest.json"
	}
	return ""
}

func cleanStringList(input []string) []string {
	out := make([]string, 0, len(input))
	seen := map[string]bool{}
	for _, item := range input {
		item = strings.TrimSpace(item)
		if item == "" || seen[item] {
			continue
		}
		seen[item] = true
		out = append(out, item)
	}
	return out
}

func (s *Server) pluginCatalog() PluginCatalog {
	return loadPluginCatalogFrom(pluginCatalogPath())
}

func (s *Server) handlePluginCatalog(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		w.Header().Set("Allow", "GET")
		writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"ok": false, "error": "GET only"})
		return
	}
	if !s.checkToken(r) {
		writeJSON(w, http.StatusUnauthorized, map[string]any{"ok": false, "error": "token required"})
		return
	}
	writeJSON(w, http.StatusOK, s.pluginCatalog())
}

// PendingPluginFromCatalog 把目录条目转换为页面安装队列记录。
func PendingPluginFromCatalog(entry PluginCatalogEntry) PendingPlugin {
	return PendingPlugin{
		ID:          entry.ID,
		Name:        entry.Name,
		Version:     entry.Version,
		Description: entry.Description,
		Source:      entry.Source,
		Entry:       entry.Entry,
		ManifestURL: entry.ManifestURL,
		Repo:        entry.Repo,
		Icon:        entry.Icon,
		Size:        entry.Size,
		Tags:        append([]string(nil), entry.Tags...),
		Options:     entry.Options,
		Official:    entry.Official,
	}
}

func (s *Server) installPendingFromCatalog(id string) (PluginState, error) {
	if s.plugins == nil {
		return PluginState{}, errors.New("插件状态库不可用")
	}
	catalog := s.pluginCatalog()
	if !catalog.OK {
		return PluginState{}, errors.New(catalog.Error)
	}
	for _, entry := range catalog.Plugins {
		if entry.ID != id {
			continue
		}
		if !entry.Installable {
			return PluginState{}, errors.New(firstNonEmpty(entry.Note, "插件不可安装"))
		}
		return s.plugins.queueInstall(PendingPluginFromCatalog(entry))
	}
	return PluginState{}, errors.New("插件不在当前目录中：" + id)
}
