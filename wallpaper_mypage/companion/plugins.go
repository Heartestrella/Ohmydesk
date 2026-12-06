package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"
)

// InstalledPlugin 是壁纸页安装状态在 companion 侧的镜像。
//
// 当前 JS 插件的“安装”实际发生在 Wallpaper Engine 页面的 localStorage 里；
// companion 不能直接读取 CEF 的 localStorage，所以页面启动/安装/移除时会把
// 已安装插件同步到这里。GUI 只管理这一份镜像，页面下次加载时再按镜像恢复
// 启用状态并清理已删除的卡片。
type InstalledPlugin struct {
	ID          string `json:"id"`
	Name        string `json:"name"`
	Version     string `json:"version,omitempty"`
	Description string `json:"description,omitempty"`
	Source      string `json:"source,omitempty"`
	Entry       string `json:"entry,omitempty"`
	ManifestURL string `json:"manifestUrl,omitempty"`
	Repo        string `json:"repo,omitempty"`
	Enabled     bool   `json:"enabled"`
	InstalledAt string `json:"installedAt,omitempty"`
	UpdatedAt   string `json:"updatedAt,omitempty"`
	// Deleted 是 tombstone：GUI 删除后保留到页面下一次同步，页面据此移除
	// 对应卡片；页面同步里不再包含该 id 时，记录自动清理。
	Deleted bool `json:"deleted,omitempty"`
}

// PendingPlugin 是 companion 面板排队、等待壁纸页安装的插件。
// 页面下一次 /plugins/sync 时会读取它，创建 jsplugin 卡片后再同步回
// companion；sync 看到同 id 的安装记录后自动清掉这条 pending。
type PendingPlugin struct {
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
	Tags        []string       `json:"tags,omitempty"`
	Options     map[string]any `json:"options,omitempty"`
	Official    bool           `json:"official,omitempty"`
	RequestedAt string         `json:"requestedAt,omitempty"`
}

type PluginState struct {
	OK       bool              `json:"ok"`
	Revision int64             `json:"revision"`
	Plugins  []InstalledPlugin `json:"plugins"`
	Deleted  []string          `json:"deleted,omitempty"`
	Pending  []PendingPlugin   `json:"pending,omitempty"`
}

type pluginRegistryFile struct {
	Revision int64             `json:"revision"`
	Plugins  []InstalledPlugin `json:"plugins"`
	Pending  []PendingPlugin   `json:"pending,omitempty"`
}

type pluginRegistry struct {
	mu       sync.Mutex
	path     string
	plugins  map[string]InstalledPlugin
	pending  map[string]PendingPlugin
	revision int64
}

func pluginRegistryPath() string {
	return filepath.Join(AppDataDir(), "plugins.json")
}

func newPluginRegistry(path string) *pluginRegistry {
	if strings.TrimSpace(path) == "" {
		path = pluginRegistryPath()
	}
	r := &pluginRegistry{path: path, plugins: map[string]InstalledPlugin{}, pending: map[string]PendingPlugin{}}
	r.load()
	return r
}

func (r *pluginRegistry) load() {
	data, err := os.ReadFile(r.path)
	if errors.Is(err, os.ErrNotExist) {
		return
	}
	if err != nil {
		log.Printf("读取插件状态失败：%v", err)
		return
	}
	var file pluginRegistryFile
	if err := json.Unmarshal(data, &file); err != nil {
		log.Printf("解析插件状态失败：%v", err)
		return
	}
	r.revision = file.Revision
	for _, plugin := range file.Plugins {
		id := strings.TrimSpace(plugin.ID)
		if id == "" {
			continue
		}
		plugin.ID = id
		if plugin.Name == "" {
			plugin.Name = id
		}
		r.plugins[id] = plugin
	}
	for _, pending := range file.Pending {
		id := strings.TrimSpace(pending.ID)
		if id == "" {
			continue
		}
		pending.ID = id
		if pending.Name == "" {
			pending.Name = id
		}
		r.pending[id] = pending
	}
}

func (r *pluginRegistry) saveLocked() error {
	if err := os.MkdirAll(filepath.Dir(r.path), 0o700); err != nil {
		return err
	}
	plugins := make([]InstalledPlugin, 0, len(r.plugins))
	for _, plugin := range r.plugins {
		plugins = append(plugins, plugin)
	}
	sort.Slice(plugins, func(i, j int) bool {
		if plugins[i].Name == plugins[j].Name {
			return plugins[i].ID < plugins[j].ID
		}
		return plugins[i].Name < plugins[j].Name
	})
	pending := make([]PendingPlugin, 0, len(r.pending))
	for _, item := range r.pending {
		pending = append(pending, item)
	}
	sort.Slice(pending, func(i, j int) bool {
		if pending[i].Name == pending[j].Name {
			return pending[i].ID < pending[j].ID
		}
		return pending[i].Name < pending[j].Name
	})
	data, err := json.MarshalIndent(pluginRegistryFile{Revision: r.revision, Plugins: plugins, Pending: pending}, "", "  ")
	if err != nil {
		return err
	}
	tmp := r.path + ".tmp"
	if err := os.WriteFile(tmp, data, 0o600); err != nil {
		return err
	}
	if err := os.Rename(tmp, r.path); err != nil {
		// Windows 某些文件系统不接受直接覆盖；先移除旧文件再重试一次。
		if removeErr := os.Remove(r.path); removeErr != nil && !errors.Is(removeErr, os.ErrNotExist) {
			return err
		}
		if retryErr := os.Rename(tmp, r.path); retryErr != nil {
			return retryErr
		}
	}
	return nil
}

func (r *pluginRegistry) snapshot() PluginState {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.snapshotLocked()
}

func (r *pluginRegistry) revisionValue() int64 {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.revision
}

// sync 只接受页面报告的插件元数据。existing 的 enabled 状态由 GUI 决定，
// 页面同步不能把用户刚在 GUI 里禁用的插件重新打开。
// authoritative=true 时，页面当前列表就是完整安装列表；不在列表里的旧记录
// 会被删除。删除 tombstone 在页面仍报告该插件时会保留，直到页面确认不再包含它。
func (r *pluginRegistry) sync(input []InstalledPlugin, authoritative bool) (PluginState, error) {
	r.mu.Lock()
	defer r.mu.Unlock()

	next := make(map[string]InstalledPlugin, len(r.plugins)+len(input))
	for id, plugin := range r.plugins {
		next[id] = plugin
	}
	incoming := make(map[string]bool, len(input))
	now := time.Now().UTC().Format(time.RFC3339)
	dirty := false
	for _, plugin := range input {
		id := strings.TrimSpace(plugin.ID)
		if id == "" {
			continue
		}
		incoming[id] = true
		existing, ok := next[id]
		if ok && existing.Deleted {
			continue
		}
		plugin.ID = id
		plugin.Name = strings.TrimSpace(plugin.Name)
		if plugin.Name == "" {
			plugin.Name = id
		}
		plugin.Version = strings.TrimSpace(plugin.Version)
		plugin.Entry = strings.TrimSpace(plugin.Entry)
		plugin.ManifestURL = strings.TrimSpace(plugin.ManifestURL)
		plugin.Repo = strings.TrimSpace(plugin.Repo)
		plugin.Source = strings.TrimSpace(plugin.Source)
		plugin.Description = strings.TrimSpace(plugin.Description)
		if plugin.Source == "" {
			plugin.Source = "unknown"
		}
		plugin.Deleted = false
		if ok {
			// 页面每 15 秒同步一次；元数据没变时不要写盘，也不要递增 revision。
			plugin.Enabled = existing.Enabled
			plugin.InstalledAt = existing.InstalledAt
			if pluginMetaEqual(existing, plugin) {
				plugin.UpdatedAt = existing.UpdatedAt
			} else {
				plugin.UpdatedAt = now
				dirty = true
			}
		} else {
			plugin.Enabled = true
			plugin.UpdatedAt = now
			dirty = true
		}
		if plugin.InstalledAt == "" {
			plugin.InstalledAt = now
			dirty = true
		}
		next[id] = plugin
	}
	// 页面已经报告了这个插件，说明 pending 已在页面侧落地；删除排队记录。
	for id := range incoming {
		if _, ok := r.pending[id]; ok {
			delete(r.pending, id)
			dirty = true
		}
	}
	if authoritative {
		for id := range next {
			if incoming[id] {
				continue
			}
			// 页面 authoritative 列表已经不含它，说明页面完成删除；tombstone 可以清理。
			delete(next, id)
			dirty = true
		}
	}
	if !dirty {
		return r.snapshotLocked(), nil
	}
	r.plugins = next
	r.revision++
	if err := r.saveLocked(); err != nil {
		return PluginState{}, err
	}
	return r.snapshotLocked(), nil
}

func pluginMetaEqual(a, b InstalledPlugin) bool {
	return a.Name == b.Name &&
		a.Version == b.Version &&
		a.Description == b.Description &&
		a.Source == b.Source &&
		a.Entry == b.Entry &&
		a.ManifestURL == b.ManifestURL &&
		a.Repo == b.Repo
}

func (r *pluginRegistry) setEnabled(id string, enabled bool) (PluginState, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	plugin, ok := r.plugins[id]
	if !ok || plugin.Deleted {
		return PluginState{}, fmt.Errorf("插件不存在：%s", id)
	}
	if plugin.Enabled == enabled {
		return r.snapshotLocked(), nil
	}
	plugin.Enabled = enabled
	plugin.UpdatedAt = time.Now().UTC().Format(time.RFC3339)
	r.plugins[id] = plugin
	r.revision++
	if err := r.saveLocked(); err != nil {
		return PluginState{}, err
	}
	return r.snapshotLocked(), nil
}

func (r *pluginRegistry) remove(id string) (PluginState, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	plugin, ok := r.plugins[id]
	if !ok || plugin.Deleted {
		return PluginState{}, fmt.Errorf("插件不存在：%s", id)
	}
	plugin.Deleted = true
	plugin.Enabled = false
	plugin.UpdatedAt = time.Now().UTC().Format(time.RFC3339)
	r.plugins[id] = plugin
	delete(r.pending, id)
	r.revision++
	if err := r.saveLocked(); err != nil {
		return PluginState{}, err
	}
	return r.snapshotLocked(), nil
}

// queueInstall 只登记“等待壁纸页安装”，不会提前把插件写成已安装。
// 已安装的插件直接返回错误；被 tombstone 的旧记录会先清掉，允许重新安装。
func (r *pluginRegistry) queueInstall(plugin PendingPlugin) (PluginState, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	id := strings.TrimSpace(plugin.ID)
	if id == "" {
		return PluginState{}, errors.New("插件 id 为空")
	}
	if existing, ok := r.plugins[id]; ok && !existing.Deleted {
		return PluginState{}, fmt.Errorf("插件已安装：%s", firstNonEmpty(existing.Name, id))
	}
	if existing, ok := r.plugins[id]; ok && existing.Deleted {
		delete(r.plugins, id)
	}
	plugin.ID = id
	plugin.Name = strings.TrimSpace(plugin.Name)
	if plugin.Name == "" {
		plugin.Name = id
	}
	plugin.Version = strings.TrimSpace(plugin.Version)
	plugin.Entry = strings.TrimSpace(plugin.Entry)
	plugin.ManifestURL = strings.TrimSpace(plugin.ManifestURL)
	if plugin.Entry == "" || plugin.ManifestURL == "" {
		return PluginState{}, errors.New("插件缺少 entry 或 manifest 地址")
	}
	plugin.Source = strings.TrimSpace(plugin.Source)
	if plugin.Source == "" {
		plugin.Source = "bundled"
	}
	if plugin.Size == "" {
		plugin.Size = "medium"
	}
	plugin.RequestedAt = time.Now().UTC().Format(time.RFC3339)
	r.pending[id] = plugin
	r.revision++
	if err := r.saveLocked(); err != nil {
		return PluginState{}, err
	}
	return r.snapshotLocked(), nil
}

func (r *pluginRegistry) cancelPending(id string) (PluginState, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	id = strings.TrimSpace(id)
	if _, ok := r.pending[id]; !ok {
		return PluginState{}, fmt.Errorf("没有待安装插件：%s", id)
	}
	delete(r.pending, id)
	r.revision++
	if err := r.saveLocked(); err != nil {
		return PluginState{}, err
	}
	return r.snapshotLocked(), nil
}

func (r *pluginRegistry) snapshotLocked() PluginState {
	state := PluginState{OK: true, Revision: r.revision, Plugins: []InstalledPlugin{}}
	for _, plugin := range r.plugins {
		if plugin.Deleted {
			state.Deleted = append(state.Deleted, plugin.ID)
			continue
		}
		state.Plugins = append(state.Plugins, plugin)
	}
	sort.Slice(state.Plugins, func(i, j int) bool {
		if state.Plugins[i].Name == state.Plugins[j].Name {
			return state.Plugins[i].ID < state.Plugins[j].ID
		}
		return state.Plugins[i].Name < state.Plugins[j].Name
	})
	sort.Strings(state.Deleted)
	state.Pending = make([]PendingPlugin, 0, len(r.pending))
	for _, item := range r.pending {
		state.Pending = append(state.Pending, item)
	}
	sort.Slice(state.Pending, func(i, j int) bool {
		if state.Pending[i].Name == state.Pending[j].Name {
			return state.Pending[i].ID < state.Pending[j].ID
		}
		return state.Pending[i].Name < state.Pending[j].Name
	})
	return state
}

func (s *Server) pluginState() PluginState {
	if s.plugins == nil {
		return PluginState{OK: true, Plugins: []InstalledPlugin{}}
	}
	return s.plugins.snapshot()
}

func (s *Server) handlePlugins(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		w.Header().Set("Allow", "GET")
		writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"ok": false, "error": "GET only"})
		return
	}
	if !s.checkToken(r) {
		writeJSON(w, http.StatusUnauthorized, map[string]any{"ok": false, "error": "token required"})
		return
	}
	writeJSON(w, http.StatusOK, s.pluginState())
}

func (s *Server) handlePluginsSync(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		w.Header().Set("Allow", "POST")
		writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"ok": false, "error": "POST only"})
		return
	}
	if !s.checkToken(r) {
		writeJSON(w, http.StatusUnauthorized, map[string]any{"ok": false, "error": "token required"})
		return
	}
	var req struct {
		Plugins       []InstalledPlugin `json:"plugins"`
		Authoritative bool              `json:"authoritative"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20)).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "bad json"})
		return
	}
	if s.plugins == nil {
		writeJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": "plugin registry unavailable"})
		return
	}
	state, err := s.plugins.sync(req.Plugins, req.Authoritative)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": err.Error()})
		return
	}
	writeJSON(w, http.StatusOK, state)
}

func (s *Server) handlePluginToggle(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		w.Header().Set("Allow", "POST")
		writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"ok": false, "error": "POST only"})
		return
	}
	if !s.checkToken(r) {
		writeJSON(w, http.StatusUnauthorized, map[string]any{"ok": false, "error": "token required"})
		return
	}
	var req struct {
		ID      string `json:"id"`
		Enabled bool   `json:"enabled"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "bad json"})
		return
	}
	if s.plugins == nil {
		writeJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": "plugin registry unavailable"})
		return
	}
	state, err := s.plugins.setEnabled(strings.TrimSpace(req.ID), req.Enabled)
	if err != nil {
		writeJSON(w, http.StatusNotFound, map[string]any{"ok": false, "error": err.Error()})
		return
	}
	writeJSON(w, http.StatusOK, state)
}

func (s *Server) handlePluginDelete(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		w.Header().Set("Allow", "POST")
		writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"ok": false, "error": "POST only"})
		return
	}
	if !s.checkToken(r) {
		writeJSON(w, http.StatusUnauthorized, map[string]any{"ok": false, "error": "token required"})
		return
	}
	var req struct {
		ID string `json:"id"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "bad json"})
		return
	}
	if s.plugins == nil {
		writeJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": "plugin registry unavailable"})
		return
	}
	state, err := s.plugins.remove(strings.TrimSpace(req.ID))
	if err != nil {
		writeJSON(w, http.StatusNotFound, map[string]any{"ok": false, "error": err.Error()})
		return
	}
	writeJSON(w, http.StatusOK, state)
}

func (s *Server) handlePluginInstall(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		w.Header().Set("Allow", "POST")
		writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"ok": false, "error": "POST only"})
		return
	}
	if !s.checkToken(r) {
		writeJSON(w, http.StatusUnauthorized, map[string]any{"ok": false, "error": "token required"})
		return
	}
	var req struct {
		ID string `json:"id"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "bad json"})
		return
	}
	if s.plugins == nil {
		writeJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": "plugin registry unavailable"})
		return
	}
	state, err := s.installPendingFromCatalog(strings.TrimSpace(req.ID))
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": err.Error()})
		return
	}
	writeJSON(w, http.StatusOK, state)
}

func (s *Server) handlePluginInstallCancel(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		w.Header().Set("Allow", "POST")
		writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"ok": false, "error": "POST only"})
		return
	}
	if !s.checkToken(r) {
		writeJSON(w, http.StatusUnauthorized, map[string]any{"ok": false, "error": "token required"})
		return
	}
	var req struct {
		ID string `json:"id"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "bad json"})
		return
	}
	if s.plugins == nil {
		writeJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": "plugin registry unavailable"})
		return
	}
	state, err := s.plugins.cancelPending(strings.TrimSpace(req.ID))
	if err != nil {
		writeJSON(w, http.StatusNotFound, map[string]any{"ok": false, "error": err.Error()})
		return
	}
	writeJSON(w, http.StatusOK, state)
}
