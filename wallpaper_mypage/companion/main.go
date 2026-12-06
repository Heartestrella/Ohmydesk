// wallpaper_mypage wallpaper companion
//
// 一个只监听 127.0.0.1 的小服务：枚举 Windows 桌面/公共桌面的 .lnk/.url，
// 解析目标、参数、工作目录和图标，通过 JSON 提供给 Wallpaper Engine Web 壁纸。
// Web 壁纸本身没有文件系统/Shell API，所以必须由这个本地进程代劳。
package main

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha1"
	"crypto/subtle"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"html"
	"log"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

const version = "0.6.2"

const (
	// 桌面变化去抖窗口：批量复制文件时合并成一次增量更新。
	shortcutWatchDebounce = 600 * time.Millisecond
	// watcher 漏事件或缓冲区溢出时的低频一致性校正，不再周期性全量扫描。
	shortcutReconcileInterval = 30 * time.Minute
)

// shortcutChange 是 watcher 交给后台合并器的一条变化。
// full=true 表示事件缓冲区溢出，必须整表重建。
type shortcutChange struct {
	path    string
	removed bool
	full    bool
}

type Shortcut struct {
	ID         string `json:"id"`
	Name       string `json:"name"`
	Target     string `json:"target,omitempty"`
	Args       string `json:"args,omitempty"`
	WorkingDir string `json:"workingDir,omitempty"`
	URL        string `json:"url,omitempty"`
	Source     string `json:"source,omitempty"`
	Kind       string `json:"kind,omitempty"`
	Icon       string `json:"icon,omitempty"` // data:image/png;base64,...
	Path       string `json:"path,omitempty"` // 服务端启动用；HTTP 响应会清空，不暴露本机路径
}

type Snapshot struct {
	UpdatedAt  string     `json:"updatedAt"`
	Items      []Shortcut `json:"items"`
	Error      string     `json:"error,omitempty"`
	Refreshing bool       `json:"refreshing,omitempty"`
}

type Server struct {
	addr   string
	token  string
	script string

	mu               sync.RWMutex
	snapshot         Snapshot
	loading          bool
	lastLoad         time.Time
	shortcutChanges  chan shortcutChange
	shortcutOverflow atomic.Bool
	shortcutSaveMu   sync.Mutex

	wallpaperSnapshot WallpaperSnapshot
	wallpaperLoading  bool
	wallpaperLastLoad time.Time

	convertMu            sync.Mutex
	convertJobs          map[string]*convertJob
	wallpaperConvertJobs map[string]*convertJob

	mediaStatus *mediaStatusService
	plugins     *pluginRegistry
}

func main() {
	addr := flag.String("addr", "127.0.0.1:17321", "监听地址，只建议绑定 127.0.0.1")
	tokenFlag := flag.String("token", "", "访问 token；为空时读取已保存 token，默认 gh039test")
	guiFlag := flag.Bool("gui", true, "启动 Windows 原生 GUI")
	minimizedFlag := flag.Bool("minimized", false, "启动时隐藏到系统托盘（开机自启用；托盘不可用时最小化）")
	autostartFlag := flag.Bool("autostart", true, "在 Wallpaper Engine 工程内运行时自动注册当前用户开机启动")
	installAutostartFlag := flag.Bool("install-autostart", false, "安装开机启动项后退出")
	removeAutostartFlag := flag.Bool("remove-autostart", false, "移除开机启动项后退出")
	convertFlag := flag.String("convert", "", "只转换一个媒体文件后退出")
	formatFlag := flag.String("format", "webm", "输出格式：mp4 / mkv / webm / mov / avi / gif / mp3 / wav / flac / m4a / ogg / opus / png / jpg / webp")
	crfFlag := flag.Int("crf", QualityBalanced, "画质参数（CRF，越小画质越高）")
	gpuFlag := flag.Bool("gpu", true, "自动检测并使用硬件编码；失败自动回退软件")
	flag.Parse()

	if *removeAutostartFlag {
		if err := removeAutostart(); err != nil {
			log.Fatalf("移除开机启动失败：%v", err)
		}
		log.Printf("已移除开机启动：%s", autostartPath())
		return
	}

	if strings.TrimSpace(*convertFlag) != "" {
		input := strings.TrimSpace(*convertFlag)
		f, ok := FindTargetFormat(*formatFlag)
		if !ok {
			log.Fatalf("不支持的输出格式：%s", *formatFlag)
		}
		output := DefaultOutputPath(input, f.Ext)
		ffmpeg := FindFFmpeg()
		gpu := DetectGPU(ffmpeg)
		log.Printf("ffmpeg: %s", firstNonEmpty(ffmpeg, "not found"))
		log.Printf("gpu: %s", gpu.Summary())
		log.Printf("converting %s -> %s (%s)", input, output, f.Label)
		if err := ConvertFile(context.Background(), ffmpeg, input, output, ConvertOptions{
			Format: f.Ext, CRF: *crfFlag, UseGPU: *gpuFlag, GPU: gpu,
		}, func(p float64, stage string) {
			log.Printf("%s %.0f%%", stage, p*100)
		}); err != nil {
			log.Fatal(err)
		}
		log.Printf("done: %s", output)
		return
	}

	token := strings.TrimSpace(*tokenFlag)
	if token == "" {
		token = strings.TrimSpace(os.Getenv("WALLPAPER_MYPAGE_TOKEN"))
	}
	if token == "" {
		token = strings.TrimSpace(os.Getenv("GO_HOMEPAGE_TOKEN"))
	}
	if token == "" {
		token = loadStoredToken()
	}
	if token == "" {
		// 这个项目的历史配置、install.ps1 和 start-companion.bat 都用
		// gh039test；直接双击 exe 时也沿用它，避免随机 token 让壁纸背景 401。
		token = "gh039test"
	}
	saveStoredToken(token)

	exePath, _ := os.Executable()
	if *installAutostartFlag {
		if err := installAutostart(exePath, token); err != nil {
			log.Fatalf("安装开机启动失败：%v", err)
		}
		log.Printf("已安装开机启动：%s", autostartPath())
		return
	}

	// 第二次启动 exe 时不要再监听端口失败退出，直接把已经隐藏到托盘的
	// 面板叫回来。这样托盘图标丢失或用户直接双击 exe 都有入口。
	if *guiFlag && runtime.GOOS == "windows" && activateExistingCompanion() {
		return
	}

	s := newServer(*addr, token)
	listener, err := net.Listen("tcp", *addr)
	if err != nil {
		log.Fatalf("监听 %s 失败：%v", *addr, err)
	}
	go func() {
		if err := http.Serve(listener, s.handler()); err != nil {
			log.Printf("HTTP 服务退出：%v", err)
		}
	}()
	go s.shortcutRefreshLoop()

	// 只给真正的 WE 工程 exe 注册开机启动，避免从源码目录调试时
	// 把启动项指向一个临时 exe。显式 -install-autostart 不受此限制。
	if *autostartFlag && runtime.GOOS == "windows" && isWallpaperEngineInstall(exePath) {
		if err := installAutostart(exePath, token); err != nil {
			log.Printf("注册开机启动失败：%v", err)
		} else {
			log.Printf("开机启动已就绪：%s", autostartPath())
		}
	}

	log.Printf("wallpaper_mypage companion %s", version)
	log.Printf("listening on http://%s", *addr)
	log.Printf("token: %s", token)
	log.Printf("open: http://%s/?token=%s", *addr, token)

	if *guiFlag && runtime.GOOS == "windows" {
		if err := runGUI(s, *minimizedFlag); err != nil {
			log.Printf("原生 GUI 启动失败：%v（回退到控制台模式）", err)
			select {}
		}
		return
	}
	select {}
}

func newServer(addr, token string) *Server {
	s := &Server{
		addr:   addr,
		token:  token,
		script: findScript(),
		snapshot: Snapshot{
			Items: []Shortcut{},
		},
		wallpaperSnapshot: WallpaperSnapshot{
			Items: []WallpaperItem{},
		},
		shortcutChanges:      make(chan shortcutChange, 128),
		convertJobs:          map[string]*convertJob{},
		wallpaperConvertJobs: map[string]*convertJob{},
		plugins:              newPluginRegistry(pluginRegistryPath()),
	}
	s.mediaStatus = newMediaStatusService()
	s.mediaStatus.Start()
	// 上一次运行留下的快照先读出来，页面首屏不必等本轮扫描。
	s.loadShortcutCache()
	return s
}

func (s *Server) handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("/", s.handleIndex)
	mux.HandleFunc("/api", s.handleAPI)
	mux.HandleFunc("/http", s.handleHTTPProxy)
	mux.HandleFunc("/health", s.handleHealth)
	mux.HandleFunc("/ui", s.handleUIState)
	mux.HandleFunc("/plugins", s.handlePlugins)
	mux.HandleFunc("/plugins/catalog", s.handlePluginCatalog)
	mux.HandleFunc("/plugins/sync", s.handlePluginsSync)
	mux.HandleFunc("/plugins/toggle", s.handlePluginToggle)
	mux.HandleFunc("/plugins/delete", s.handlePluginDelete)
	mux.HandleFunc("/plugins/install", s.handlePluginInstall)
	mux.HandleFunc("/plugins/install/cancel", s.handlePluginInstallCancel)
	mux.HandleFunc("/settings", s.handleWallpaperSettings)
	mux.HandleFunc("/we/debug", s.handleWEDebug)
	mux.HandleFunc("/we/debug/start", s.handleWEDebugStart)
	mux.HandleFunc("/we/debug/open", s.handleWEDebugOpen)
	mux.HandleFunc("/shortcuts", s.handleShortcuts)
	mux.HandleFunc("/launch", s.handleLaunch)
	mux.HandleFunc("/open-url", s.handleOpenURL)
	mux.HandleFunc("/icon/", s.handleIcon)
	mux.HandleFunc("/wallpapers", s.handleWallpapers)
	mux.HandleFunc("/wallpaper-cover", s.handleWallpaperCover)
	mux.HandleFunc("/wallpaper-media", s.handleWallpaperMedia)
	mux.HandleFunc("/wallpaper-convert", s.handleWallpaperConvert)
	mux.HandleFunc("/wallpaper-convert/status", s.handleWallpaperConvertStatus)
	mux.HandleFunc("/wallpaper-open", s.handleWallpaperOpen)
	mux.HandleFunc("/media", s.handleMedia)
	mux.HandleFunc("/media/seek", s.handleMediaSeek)
	mux.HandleFunc("/media/status", s.handleMediaStatus)
	mux.HandleFunc("/media/cover", s.handleMediaCover)
	mux.HandleFunc("/lyrics", s.handleLyrics)
	mux.HandleFunc("/arknights", s.handleArknights)
	mux.HandleFunc("/clipboard", s.handleClipboard)
	mux.HandleFunc("/sysinfo", s.handleSysInfo)
	mux.HandleFunc("/media-file", s.handleMediaFile)
	mux.HandleFunc("/convert", s.handleConvertStart)
	mux.HandleFunc("/convert/status", s.handleConvertStatus)
	mux.HandleFunc("/convert/file", s.handleConvertFile)
	return s.cors(mux)
}

func findScript() string {
	candidates := []string{}
	if exe, err := os.Executable(); err == nil {
		candidates = append(candidates, filepath.Join(filepath.Dir(exe), "list-shortcuts.ps1"))
	}
	if cwd, err := os.Getwd(); err == nil {
		candidates = append(candidates,
			filepath.Join(cwd, "list-shortcuts.ps1"),
			filepath.Join(cwd, "wallpaper_mypage", "companion", "list-shortcuts.ps1"),
		)
	}
	for _, p := range candidates {
		if _, err := os.Stat(p); err == nil {
			return p
		}
	}
	return ""
}

func (s *Server) refresh() {
	s.mu.Lock()
	if s.loading {
		s.mu.Unlock()
		return
	}
	s.loading = true
	s.mu.Unlock()

	items, err := readShortcuts(s.script)
	s.mu.Lock()
	s.loading = false
	s.lastLoad = time.Now()
	s.snapshot.UpdatedAt = s.lastLoad.Format(time.RFC3339)
	if err != nil {
		s.snapshot.Error = err.Error()
		// 保留上一次成功结果，避免助手短暂失败时 Dock 全部消失。
		if s.snapshot.Items == nil {
			s.snapshot.Items = []Shortcut{}
		}
	} else {
		s.snapshot.Items = items
		s.snapshot.Error = ""
	}
	s.mu.Unlock()

	if err == nil {
		s.saveShortcutSnapshot()
	}
}

// queueShortcutChange 把 watcher 事件放进后台队列。队列满时退化成一次
// 全量校正，避免丢事件后快照长期不一致。
func (s *Server) queueShortcutChange(change shortcutChange) {
	if s.shortcutChanges == nil {
		return
	}
	select {
	case s.shortcutChanges <- change:
	default:
		// 队列满时不能静默丢掉变化；置溢出标记，调度器下一次
		// 收到事件时会强制整表重建。
		s.shortcutOverflow.Store(true)
	}
}

// shortcutRefreshLoop 是桌面快照的唯一后台调度器：
//  1. 启动时先做一次全量枚举（同时校正 companion 没运行时漏掉的改动）；
//  2. 之后由 ReadDirectoryChangesW 的事件驱动，600ms 去抖后只解析变化路径；
//  3. 每 30 分钟做一次低频全量校正，兜住 watcher 缓冲区溢出或网络盘漏事件。
//
// 页面请求永远只读内存快照，不会在请求线程里启动 PowerShell。
func (s *Server) shortcutRefreshLoop() {
	go watchShortcutDirectories(s.queueShortcutChange)
	s.refresh()

	reconcile := time.NewTicker(shortcutReconcileInterval)
	defer reconcile.Stop()

	pending := map[string]bool{}
	full := false
	var timer *time.Timer
	var timerC <-chan time.Time

	resetDebounce := func() {
		if timer == nil {
			timer = time.NewTimer(shortcutWatchDebounce)
			timerC = timer.C
			return
		}
		if !timer.Stop() {
			select {
			case <-timer.C:
			default:
			}
		}
		timer.Reset(shortcutWatchDebounce)
		timerC = timer.C
	}

	for {
		select {
		case change := <-s.shortcutChanges:
			if s.shortcutOverflow.Swap(false) || change.full {
				full = true
			} else if change.path != "" {
				// 同一个路径在窗口内多次变化时以最后一次为准。
				pending[change.path] = change.removed
			}
			resetDebounce()
		case <-timerC:
			timerC = nil
			changes := pending
			pending = map[string]bool{}
			rebuild := full
			full = false
			if rebuild || len(changes) == 0 {
				s.refresh()
				continue
			}
			s.applyShortcutChanges(changes)
		case <-reconcile.C:
			pending = map[string]bool{}
			full = false
			if timer != nil {
				if !timer.Stop() {
					select {
					case <-timer.C:
					default:
					}
				}
				timerC = nil
			}
			s.refresh()
		}
	}
}

// applyShortcutChanges 只解析发生变化的路径，并把结果合并进现有快照。
// 删除/重命名先按路径移除旧项，再解析新增/修改项；失败时回退全量扫描。
func (s *Server) applyShortcutChanges(changes map[string]bool) {
	if len(changes) == 0 {
		return
	}

	s.mu.Lock()
	if s.loading {
		s.mu.Unlock()
		// 已有刷新在跑，交给下一轮事件或低频校正；把变化重新排队。
		for path, removed := range changes {
			s.queueShortcutChange(shortcutChange{path: path, removed: removed})
		}
		return
	}
	s.loading = true
	current := append([]Shortcut(nil), s.snapshot.Items...)
	s.mu.Unlock()

	changed := make([]string, 0, len(changes))
	for path, removed := range changes {
		current = removeShortcutByPath(current, path)
		if !removed {
			changed = append(changed, path)
		}
	}
	// 单次事件窗口通常只有几个路径；超过上限时整表重建更稳。
	if len(changed) > 64 {
		s.mu.Lock()
		s.loading = false
		s.mu.Unlock()
		s.refresh()
		return
	}

	var added []Shortcut
	var err error
	if len(changed) > 0 {
		added, err = readShortcutPaths(s.script, changed)
	}
	if err != nil {
		s.mu.Lock()
		s.loading = false
		s.mu.Unlock()
		log.Printf("增量更新桌面快照失败，回退全量扫描：%v", err)
		s.refresh()
		return
	}

	current = mergeShortcutItems(current, added)
	sortShortcuts(current)
	now := time.Now()
	s.mu.Lock()
	s.loading = false
	s.lastLoad = now
	s.snapshot.UpdatedAt = now.Format(time.RFC3339)
	s.snapshot.Items = current
	s.snapshot.Error = ""
	s.mu.Unlock()

	s.saveShortcutSnapshot()
}

// saveShortcutSnapshot 串行写缓存，并总是写调用时的最新快照。
// 避免全量刷新和增量更新同时结束时，旧快照后写覆盖新快照。
func (s *Server) saveShortcutSnapshot() {
	s.shortcutSaveMu.Lock()
	defer s.shortcutSaveMu.Unlock()

	path, err := shortcutCachePath()
	if err != nil {
		return
	}
	s.mu.RLock()
	snapshot := s.snapshot
	s.mu.RUnlock()
	if err := saveShortcutCache(path, snapshot); err != nil {
		log.Printf("保存快捷方式缓存失败：%v", err)
	}
}

func shortcutPathKey(path string) string {
	return strings.ToLower(strings.TrimSpace(path))
}

func removeShortcutByPath(items []Shortcut, path string) []Shortcut {
	key := shortcutPathKey(path)
	if key == "" {
		return items
	}
	out := items[:0]
	for _, item := range items {
		if shortcutPathKey(item.Path) == key {
			continue
		}
		out = append(out, item)
	}
	return out
}

func shortcutDedupeKey(item Shortcut) string {
	target := item.URL
	if target == "" {
		target = item.Target
	}
	if target == "" {
		target = item.Args
	}
	if item.Name == "" && target == "" {
		return ""
	}
	return strings.ToLower(item.Name + "|" + target)
}

// mergeShortcutItems 合并增量结果：同一路径替换，跨桌面的同名同目标项
// 保持与 list-shortcuts.ps1 一致的去重行为。
func mergeShortcutItems(current, added []Shortcut) []Shortcut {
	out := append([]Shortcut(nil), current...)
	byPath := make(map[string]int, len(out))
	seen := make(map[string]bool, len(out))
	for i := range out {
		if key := shortcutPathKey(out[i].Path); key != "" {
			byPath[key] = i
		}
		if key := shortcutDedupeKey(out[i]); key != "" {
			seen[key] = true
		}
	}
	for _, item := range added {
		pathKey := shortcutPathKey(item.Path)
		if pathKey != "" {
			if i, ok := byPath[pathKey]; ok {
				if oldKey := shortcutDedupeKey(out[i]); oldKey != "" {
					delete(seen, oldKey)
				}
				out[i] = item
				if newKey := shortcutDedupeKey(item); newKey != "" {
					seen[newKey] = true
				}
				continue
			}
		}
		dedupeKey := shortcutDedupeKey(item)
		if dedupeKey != "" && seen[dedupeKey] {
			continue
		}
		if pathKey != "" {
			byPath[pathKey] = len(out)
		}
		if dedupeKey != "" {
			seen[dedupeKey] = true
		}
		out = append(out, item)
	}
	return out
}

func sortShortcuts(items []Shortcut) {
	sort.SliceStable(items, func(i, j int) bool {
		fi := items[i].Kind == "folder"
		fj := items[j].Kind == "folder"
		if fi != fj {
			return fi
		}
		return strings.ToLower(items[i].Name) < strings.ToLower(items[j].Name)
	})
}

func shortcutCachePath() (string, error) {
	dir, err := os.UserCacheDir()
	if err != nil {
		return "", err
	}
	return filepath.Join(dir, "wallpaper_mypage", "shortcuts.json"), nil
}

func loadShortcutCache(path string) (Snapshot, time.Time, bool) {
	raw, err := os.ReadFile(path)
	if err != nil {
		return Snapshot{}, time.Time{}, false
	}
	var snapshot Snapshot
	if err := json.Unmarshal(raw, &snapshot); err != nil {
		return Snapshot{}, time.Time{}, false
	}
	snapshot.Refreshing = false
	var loaded time.Time
	if snapshot.UpdatedAt != "" {
		loaded, _ = time.Parse(time.RFC3339, snapshot.UpdatedAt)
	}
	if snapshot.UpdatedAt == "" && len(snapshot.Items) == 0 && snapshot.Error == "" {
		return Snapshot{}, time.Time{}, false
	}
	return snapshot, loaded, true
}

func saveShortcutCache(path string, snapshot Snapshot) error {
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return err
	}
	snapshot.Refreshing = false
	raw, err := json.Marshal(snapshot)
	if err != nil {
		return err
	}
	return os.WriteFile(path, raw, 0o600)
}

func (s *Server) loadShortcutCache() {
	path, err := shortcutCachePath()
	if err != nil {
		return
	}
	snapshot, loaded, ok := loadShortcutCache(path)
	if !ok {
		return
	}
	s.mu.Lock()
	s.snapshot = snapshot
	s.lastLoad = loaded
	s.mu.Unlock()
}

func readShortcuts(script string) ([]Shortcut, error) {
	return readShortcutsArgs(script)
}

// readShortcutPaths 只解析指定的桌面路径，供 watcher 增量更新使用。
func readShortcutPaths(script string, paths []string) ([]Shortcut, error) {
	args := []string{"-OnlyPath"}
	args = append(args, paths...)
	return readShortcutsArgs(script, args...)
}

func readShortcutsArgs(script string, extraArgs ...string) ([]Shortcut, error) {
	if runtime.GOOS != "windows" {
		return []Shortcut{}, errors.New("快捷方式枚举仅支持 Windows")
	}
	if script == "" {
		return []Shortcut{}, errors.New("找不到 list-shortcuts.ps1")
	}
	args := []string{
		"-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
		"-File", script,
	}
	args = append(args, extraArgs...)
	cmd := hideCommand(exec.Command("powershell.exe", args...))
	var stdout, stderr bytes.Buffer
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr
	if err := cmd.Run(); err != nil {
		msg := strings.TrimSpace(stderr.String())
		if msg == "" {
			msg = err.Error()
		}
		return []Shortcut{}, fmt.Errorf("读取快捷方式失败：%s", msg)
	}
	raw := bytes.TrimSpace(stdout.Bytes())
	raw = bytes.TrimPrefix(raw, []byte{0xEF, 0xBB, 0xBF})
	if len(raw) == 0 {
		return []Shortcut{}, errors.New("快捷方式脚本没有输出")
	}

	items := []Shortcut{}
	if err := json.Unmarshal(raw, &items); err != nil {
		// PowerShell 对单元素数组可能输出对象，做一次兼容。
		var one Shortcut
		if err2 := json.Unmarshal(raw, &one); err2 == nil && one.Name != "" {
			items = append(items, one)
		} else {
			return nil, fmt.Errorf("解析快捷方式 JSON 失败：%w", err)
		}
	}
	for i := range items {
		if items[i].ID == "" {
			items[i].ID = stableID(items[i].Path)
		}
		if items[i].Kind == "" {
			if items[i].URL != "" {
				items[i].Kind = "url"
			} else {
				items[i].Kind = "lnk"
			}
		}
		if len(items[i].Icon) > 3*1024*1024 {
			items[i].Icon = ""
		}
	}
	return items, nil
}

func stableID(path string) string {
	if path == "" {
		return randomToken()[:12]
	}
	sum := sha1.Sum([]byte(strings.ToLower(path)))
	return hex.EncodeToString(sum[:])[:12]
}

func randomToken() string {
	buf := make([]byte, 16)
	if _, err := rand.Read(buf); err != nil {
		return fmt.Sprintf("%d", time.Now().UnixNano())
	}
	return hex.EncodeToString(buf)
}

func (s *Server) cors(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// 让页面能用 Resource Timing 判断封面 CSS 请求是否真的成功。
		// 跨源资源默认把 transferSize/decodedBodySize 隐藏为 0，晚启动重试
		// 会因此误判；这个响应头只暴露计时/体积，不涉及内容。
		w.Header().Set("Timing-Allow-Origin", "*")
		origin := strings.TrimSpace(r.Header.Get("Origin"))
		allowed := allowedOrigin(origin)
		if origin != "" && allowed == "" {
			http.Error(w, "origin not allowed", http.StatusForbidden)
			return
		}
		if allowed != "" {
			w.Header().Set("Access-Control-Allow-Origin", allowed)
			w.Header().Set("Vary", "Origin")
			w.Header().Set("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
			w.Header().Set("Access-Control-Allow-Headers", "Content-Type, X-Wallpaper-Mypage-Token, X-Go-Homepage-Token, Range, If-Range")
			w.Header().Set("Access-Control-Max-Age", "600")
		}
		if r.Method == http.MethodOptions {
			w.WriteHeader(http.StatusNoContent)
			return
		}
		next.ServeHTTP(w, r)
	})
}

func allowedOrigin(origin string) string {
	if origin == "" {
		return ""
	}
	if origin == "null" || origin == "file://" {
		return origin
	}
	u, err := url.Parse(origin)
	if err != nil {
		return ""
	}
	if u.Scheme != "http" && u.Scheme != "https" {
		return ""
	}
	host := strings.ToLower(u.Hostname())
	if host == "127.0.0.1" || host == "localhost" || host == "::1" {
		return origin
	}
	return ""
}

func (s *Server) checkToken(r *http.Request) bool {
	got := r.URL.Query().Get("token")
	if got == "" {
		got = r.Header.Get("X-Wallpaper-Mypage-Token")
	}
	if got == "" {
		got = r.Header.Get("X-Go-Homepage-Token")
	}
	if got == "" || s.token == "" {
		return false
	}
	return subtle.ConstantTimeCompare([]byte(got), []byte(s.token)) == 1
}

func (s *Server) handleUIState(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		w.Header().Set("Allow", "POST")
		writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"error": "POST only"})
		return
	}
	if !s.checkToken(r) {
		writeJSON(w, http.StatusUnauthorized, map[string]any{"error": "token required"})
		return
	}
	hideCompanionWindow()
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleHealth(w http.ResponseWriter, _ *http.Request) {
	s.mu.RLock()
	count := len(s.snapshot.Items)
	errText := s.snapshot.Error
	s.mu.RUnlock()
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":          true,
		"version":     version,
		"count":       count,
		"error":       errText,
		"media":       runtime.GOOS == "windows",
		"mediaStatus": s.mediaStatus != nil,
		"clipboard":   runtime.GOOS == "windows",
		"sysinfo":     runtime.GOOS == "windows",
		"ffmpeg":      FFmpegStatus(),
	})
}

// publicShortcuts 复制一份返回给页面的快捷方式，清空仅服务端使用的真实路径。
// Path 必须能从 list-shortcuts.ps1 的 JSON 反序列化出来，否则 /launch 找不到目标；
// 但它不能出现在 /shortcuts 响应里。
func publicShortcuts(items []Shortcut) []Shortcut {
	out := make([]Shortcut, len(items))
	copy(out, items)
	for i := range out {
		out[i].Path = ""
	}
	return out
}
func (s *Server) handleShortcuts(w http.ResponseWriter, r *http.Request) {
	if !s.checkToken(r) {
		writeJSON(w, http.StatusUnauthorized, map[string]any{"error": "token required"})
		return
	}
	s.mu.RLock()
	need := r.URL.Query().Get("refresh") == "1" || s.lastLoad.IsZero()
	loading := s.loading
	s.mu.RUnlock()
	// 关键：这里不再同步刷新。先把手里的快照返回给页面，扫描放到后台；
	// 首次安装还没有缓存时，响应会带 refreshing=true，插件可短暂轮询。
	if need && !loading {
		go s.refresh()
	}
	s.mu.RLock()
	out := s.snapshot
	loading = s.loading
	s.mu.RUnlock()
	out.Refreshing = loading || need
	out.Items = publicShortcuts(out.Items)
	writeJSON(w, http.StatusOK, out)
}

func (s *Server) handleLaunch(w http.ResponseWriter, r *http.Request) {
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
		ID string `json:"id"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "bad json"})
		return
	}
	s.mu.RLock()
	var item *Shortcut
	for i := range s.snapshot.Items {
		if s.snapshot.Items[i].ID == req.ID {
			copy := s.snapshot.Items[i]
			item = &copy
			break
		}
	}
	s.mu.RUnlock()
	if item == nil {
		writeJSON(w, http.StatusNotFound, map[string]any{"error": "shortcut not found"})
		return
	}
	if err := launchShortcut(*item); err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]any{"error": err.Error()})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "id": item.ID})
}

// handleOpenURL opens http(s) links in the default browser. Web wallpapers
// cannot call ShellExecute directly, and window.open() would replace the
// wallpaper, so navigation links go through this local endpoint instead.
func (s *Server) handleOpenURL(w http.ResponseWriter, r *http.Request) {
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
		URL string `json:"url"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 8*1024)).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "bad json"})
		return
	}
	raw := strings.TrimSpace(req.URL)
	u, err := url.Parse(raw)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "只允许 http(s) 链接"})
		return
	}
	if err := openExternalURL(u.String()); err != nil {
		writeJSON(w, http.StatusBadGateway, map[string]any{"error": err.Error()})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "url": u.String()})
}

func openExternalURL(raw string) error {
	switch runtime.GOOS {
	case "windows":
		// rundll32 不会经过 cmd.exe 的参数解析，避免 URL 里的 & 等字符被当成命令。
		cmd := hideCommand(exec.Command("rundll32.exe", "url.dll,FileProtocolHandler", raw))
		if err := cmd.Start(); err != nil {
			return fmt.Errorf("打开浏览器失败：%w", err)
		}
		return nil
	case "darwin":
		cmd := hideCommand(exec.Command("open", raw))
		if err := cmd.Start(); err != nil {
			return fmt.Errorf("打开浏览器失败：%w", err)
		}
		return nil
	default:
		cmd := hideCommand(exec.Command("xdg-open", raw))
		if err := cmd.Start(); err != nil {
			return fmt.Errorf("打开浏览器失败：%w", err)
		}
		return nil
	}
}

func launchShortcut(item Shortcut) error {
	if runtime.GOOS != "windows" {
		return errors.New("仅支持 Windows")
	}
	target := strings.TrimSpace(item.Path)
	if target == "" {
		target = strings.TrimSpace(item.URL)
	}
	if target == "" {
		return errors.New("快捷方式没有可启动目标")
	}
	cmd := hideCommand(exec.Command("cmd", "/c", "start", "", target))
	if err := cmd.Start(); err != nil {
		return fmt.Errorf("启动失败：%w", err)
	}
	return nil
}

// handleMedia 控制系统媒体会话（SMTC）。Web 壁纸不能直接调 SMTC，
// 这里用 Windows 媒体键让当前播放器自己处理 play/pause/next/prev。
func (s *Server) handleMedia(w http.ResponseWriter, r *http.Request) {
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
		Action string `json:"action"`
		App    string `json:"app"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1024)).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "bad json"})
		return
	}
	action := strings.ToLower(strings.TrimSpace(req.Action))
	app := strings.TrimSpace(req.App)
	if len(app) > 512 {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "app too long"})
		return
	}
	log.Printf("media action: %s app=%q", action, app)
	var err error
	if app != "" {
		// 壁纸钉了某个媒体应用：只控制它，不要打到 current session。
		err = sendMediaActionForApp(action, app)
	} else {
		err = sendMediaAction(action)
	}
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": err.Error()})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "action": action})
}

// handleMediaSeek 让当前 SMTC 会话跳转到指定秒数。不是所有播放器都实现
// TryChangePlaybackPositionAsync，失败时返回 502 让前端降级提示。
func (s *Server) handleMediaSeek(w http.ResponseWriter, r *http.Request) {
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
		Seconds float64 `json:"seconds"`
		App     string  `json:"app"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1024)).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "bad json"})
		return
	}
	if req.Seconds < 0 || req.Seconds > 86400 {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "seconds out of range"})
		return
	}
	app := strings.TrimSpace(req.App)
	if len(app) > 512 {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "app too long"})
		return
	}
	log.Printf("media seek: %.2fs app=%q", req.Seconds, app)
	source := app
	if source == "" && s.mediaStatus != nil {
		source = s.mediaStatus.Snapshot().Source
	}
	if strings.Contains(strings.ToLower(source), "cloudmusic") {
		// NetEase returns success from TryChangePlaybackPositionAsync but
		// ignores the request; its SMTC controls also report no seek.
		// Returning 502 avoids a fake optimistic jump in the page.
		writeJSON(w, http.StatusBadGateway, map[string]any{"error": "网易云不提供系统拖动接口，进度仅支持同步显示"})
		return
	}
	var err error
	if app != "" {
		err = seekMediaForApp(app, req.Seconds)
	} else {
		err = seekMedia(req.Seconds)
	}
	if err != nil {
		writeJSON(w, http.StatusBadGateway, map[string]any{"error": err.Error()})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "seconds": req.Seconds})
}

// handleClipboard 读取 Windows 剪贴板，供壁纸设置里的“粘贴”按钮使用。
// Wallpaper Engine 不转发物理键盘，用户可以先在桌面复制 URL，再点按钮填入。
func (s *Server) handleClipboard(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		w.Header().Set("Allow", "GET")
		writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"error": "GET only"})
		return
	}
	if !s.checkToken(r) {
		writeJSON(w, http.StatusUnauthorized, map[string]any{"error": "token required"})
		return
	}
	if runtime.GOOS != "windows" {
		writeJSON(w, http.StatusNotImplemented, map[string]any{"error": "剪贴板读取仅支持 Windows"})
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 3*time.Second)
	defer cancel()
	cmd := hideCommand(exec.CommandContext(ctx, "powershell.exe",
		"-NoProfile", "-NonInteractive", "-Command",
		"[Console]::OutputEncoding=[System.Text.Encoding]::UTF8; Get-Clipboard -Raw",
	))
	out, err := cmd.Output()
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]any{"error": fmt.Sprintf("读取剪贴板失败：%v", err)})
		return
	}
	text := strings.TrimRight(string(out), "\r\n")
	if len(text) > 256*1024 {
		text = text[:256*1024]
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "text": text})
}

func (s *Server) handleMediaFile(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		w.Header().Set("Allow", "GET, HEAD")
		writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"error": "GET or HEAD only"})
		return
	}
	if !s.checkToken(r) {
		writeJSON(w, http.StatusUnauthorized, map[string]any{"error": "token required"})
		return
	}
	raw := strings.TrimSpace(r.URL.Query().Get("path"))
	if raw == "" || len(raw) > 4096 {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "path required"})
		return
	}
	clean := filepath.Clean(raw)
	if !filepath.IsAbs(clean) {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "absolute path required"})
		return
	}
	ext := strings.ToLower(filepath.Ext(clean))
	contentType := map[string]string{
		".webm": "video/webm",
		".ogv":  "video/ogg",
		".ogg":  "video/ogg",
		".png":  "image/png",
		".jpg":  "image/jpeg",
		".jpeg": "image/jpeg",
		".gif":  "image/gif",
		".webp": "image/webp",
		".avif": "image/avif",
		".bmp":  "image/bmp",
		".svg":  "image/svg+xml",
	}[ext]
	if contentType == "" {
		writeJSON(w, http.StatusForbidden, map[string]any{"error": "unsupported media type"})
		return
	}
	f, err := os.Open(clean)
	if err != nil {
		writeJSON(w, http.StatusNotFound, map[string]any{"error": "file not found"})
		return
	}
	defer f.Close()
	st, err := f.Stat()
	if err != nil || st.IsDir() {
		writeJSON(w, http.StatusNotFound, map[string]any{"error": "file not found"})
		return
	}
	w.Header().Set("Content-Type", contentType)
	w.Header().Set("Cache-Control", "no-store")
	http.ServeContent(w, r, st.Name(), st.ModTime(), f)
}

func (s *Server) handleIcon(w http.ResponseWriter, r *http.Request) {
	if !s.checkToken(r) {
		http.NotFound(w, r)
		return
	}
	id := strings.TrimPrefix(r.URL.Path, "/icon/")
	s.mu.RLock()
	var icon string
	for _, item := range s.snapshot.Items {
		if item.ID == id {
			icon = item.Icon
			break
		}
	}
	s.mu.RUnlock()
	if icon == "" {
		http.NotFound(w, r)
		return
	}
	const prefix = "data:image/png;base64,"
	if !strings.HasPrefix(icon, prefix) {
		http.NotFound(w, r)
		return
	}
	data, err := base64.StdEncoding.DecodeString(strings.TrimPrefix(icon, prefix))
	if err != nil {
		http.NotFound(w, r)
		return
	}
	w.Header().Set("Content-Type", "image/png")
	w.Header().Set("Cache-Control", "private, max-age=300")
	_, _ = w.Write(data)
}

func (s *Server) handleIndex(w http.ResponseWriter, r *http.Request) {
	if r.URL.Path != "/" {
		http.NotFound(w, r)
		return
	}
	s.mu.RLock()
	count := len(s.snapshot.Items)
	errText := s.snapshot.Error
	updated := s.snapshot.UpdatedAt
	s.mu.RUnlock()
	page := fmt.Sprintf(`<!doctype html><html lang="zh-CN"><meta charset="utf-8">
<title>wallpaper_mypage companion</title>
<style>body{font:14px/1.6 system-ui,sans-serif;max-width:760px;margin:40px auto;padding:0 20px;color:#222}code{background:#f2f2f2;padding:2px 5px;border-radius:4px;word-break:break-all}.ok{color:#18794e}.err{color:#b42318}button{padding:6px 10px;margin:8px 0}table{border-collapse:collapse;width:100%%}td,th{border-bottom:1px solid #eee;padding:6px;text-align:left;vertical-align:top}</style>
<h1>wallpaper_mypage companion <small>v%s</small></h1>
<p class="%s">%d 个快捷方式 · %s</p>
<p>Wallpaper 属性「快捷方式 / 壁纸库助手地址」填：<br><code>http://%s/?token=%s</code></p>
<p>只监听本机回环地址；不要把这个地址暴露到公网。</p>
<button onclick="navigator.clipboard.writeText('http://%s/?token=%s')">复制地址</button>
<p><a href="/shortcuts?token=%s">查看 /shortcuts JSON</a> · <a href="/wallpapers?token=%s">查看 /wallpapers JSON</a> · <a href="/health">/health</a></p>
<table><tr><th>名称</th><th>目标</th><th>来源</th></tr>`,
		html.EscapeString(version),
		map[bool]string{true: "ok", false: "err"}[errText == ""],
		count,
		html.EscapeString(firstNonEmpty(errText, "最近刷新 "+updated)),
		html.EscapeString(s.addr), html.EscapeString(s.token),
		html.EscapeString(s.addr), html.EscapeString(s.token),
		html.EscapeString(s.token), html.EscapeString(s.token))
	for _, item := range s.snapshot.Items {
		page += fmt.Sprintf("<tr><td>%s</td><td><code>%s</code></td><td>%s</td></tr>",
			html.EscapeString(item.Name),
			html.EscapeString(firstNonEmpty(item.Target, item.URL, item.Path)),
			html.EscapeString(item.Source))
	}
	page += "</table></html>"
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	_, _ = w.Write([]byte(page))
}

func firstNonEmpty(values ...string) string {
	for _, v := range values {
		if strings.TrimSpace(v) != "" {
			return v
		}
	}
	return ""
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}
