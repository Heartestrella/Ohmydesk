package main

import (
	"archive/zip"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"time"
)

// ffmpeg 自动获取。
//
// 顺序：companion 同目录 / ffmpeg\bin / cwd → 系统 PATH → 自己装的那份。
// 都没有时，从官方构建下载一份到用户目录（不需要管理员），校验能跑起来，
// 再写进「当前进程 PATH」和「用户环境变量 PATH」（只追加，不动其它条目）。
//
// 可用环境变量覆盖：
//
//	MYPAGE_FFMPEG_URL      指定下载地址（自己搭镜像 / 内网镜像）
//	MYPAGE_FFMPEG_SHA256   期望的压缩包 SHA256，填了就强制校验
//	MYPAGE_FFMPEG_DIR      自定义安装目录
//	MYPAGE_FFMPEG_NO_PATH=1 只安装，不写用户环境变量
//	MYPAGE_DATA_DIR        自定义数据目录
const (
	ffmpegMaxDownload = 400 << 20 // 下载包上限，防呆
	ffmpegMaxBinary   = 400 << 20 // 解压出来的 ffmpeg 本体上限
)

// 官方 Windows 构建。BtbN 走 GitHub Releases，gyan.dev 是官方推荐站点。
var ffmpegDownloadSources = []string{
	"https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-win64-gpl.zip",
	"https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip",
}

// FFmpegInfo 描述当前 ffmpeg 的来源，供 /health 与 GUI 展示。
type FFmpegInfo struct {
	Path    string `json:"path,omitempty"`
	Source  string `json:"source,omitempty"` // system / managed
	Managed bool   `json:"managed"`
	InPath  bool   `json:"inPath"`
	Note    string `json:"note,omitempty"`
}

var (
	ffmpegInstallMu sync.Mutex
	ffmpegInstallAt time.Time
)

func ffmpegBinaryName() string {
	if runtime.GOOS == "windows" {
		return "ffmpeg.exe"
	}
	return "ffmpeg"
}

// AppDataDir 是 companion 放自己文件的目录（默认 %LOCALAPPDATA%\wallpaper_mypage）。
func AppDataDir() string {
	if dir := strings.TrimSpace(os.Getenv("MYPAGE_DATA_DIR")); dir != "" {
		return dir
	}
	base := strings.TrimSpace(os.Getenv("LOCALAPPDATA"))
	if base == "" {
		base, _ = os.UserConfigDir()
	}
	if base == "" {
		base = os.TempDir()
	}
	return filepath.Join(base, "wallpaper_mypage")
}

// ManagedFFmpegDir 是自动下载的 ffmpeg 的落点。
func ManagedFFmpegDir() string {
	if dir := strings.TrimSpace(os.Getenv("MYPAGE_FFMPEG_DIR")); dir != "" {
		return dir
	}
	return filepath.Join(AppDataDir(), "bin")
}

func managedFFmpegPath() string {
	return filepath.Join(ManagedFFmpegDir(), ffmpegBinaryName())
}

func isManagedFFmpeg(path string) bool {
	return path != "" && samePath(path, managedFFmpegPath())
}

func samePath(a, b string) bool {
	clean := func(p string) string {
		p = strings.TrimSpace(p)
		if abs, err := filepath.Abs(p); err == nil {
			p = abs
		}
		p = filepath.Clean(p)
		if runtime.GOOS == "windows" {
			p = strings.ToLower(p)
		}
		return p
	}
	return a != "" && b != "" && clean(a) == clean(b)
}

// FFmpegStatus 返回当前状态；不会触发下载。
func FFmpegStatus() FFmpegInfo {
	path := FindFFmpeg()
	info := FFmpegInfo{Path: path}
	switch {
	case path == "":
		info.Note = "未安装"
	case isManagedFFmpeg(path):
		info.Source = "managed"
		info.Managed = true
		info.InPath = UserPathHas(ManagedFFmpegDir())
	default:
		info.Source = "system"
	}
	return info
}

// EnsureFFmpeg 保证有可用的 ffmpeg：本地有就直接用，没有就下载。
// 并发调用会排队，只有第一个真正下载，其余等它装完直接复用。
func EnsureFFmpeg(ctx context.Context, progress func(float64, string)) (string, error) {
	if path := FindFFmpeg(); path != "" {
		return path, nil
	}
	ffmpegInstallMu.Lock()
	defer ffmpegInstallMu.Unlock()
	// 等锁期间别的调用可能已经装好了。
	if path := FindFFmpeg(); path != "" {
		return path, nil
	}
	path, err := installFFmpeg(ctx, progress)
	if err != nil {
		return "", err
	}
	ffmpegInstallAt = time.Now()
	return path, nil
}

func reportProgress(progress func(float64, string), ratio float64, stage string) {
	if progress != nil {
		progress(ratio, stage)
	}
}

func installFFmpeg(ctx context.Context, progress func(float64, string)) (string, error) {
	dir := ManagedFFmpegDir()
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return "", fmt.Errorf("创建 ffmpeg 目录失败：%w", err)
	}
	urls := ffmpegDownloadURLs()
	var lastErr error
	for i, raw := range urls {
		reportProgress(progress, 0.04, fmt.Sprintf("正在下载 ffmpeg（源 %d/%d）…", i+1, len(urls)))
		archive, err := downloadFFmpeg(ctx, raw, func(r float64, msg string) {
			reportProgress(progress, 0.04+0.72*r, msg)
		})
		if err != nil {
			lastErr = err
			continue
		}
		path, err := extractFFmpeg(archive, dir, func(r float64, msg string) {
			reportProgress(progress, 0.78+0.14*r, msg)
		})
		_ = os.Remove(archive)
		if err != nil {
			lastErr = err
			continue
		}
		reportProgress(progress, 0.94, "正在校验 ffmpeg…")
		if err := verifyFFmpeg(ctx, path); err != nil {
			_ = os.Remove(path)
			lastErr = err
			continue
		}
		reportProgress(progress, 0.98, "正在写入环境变量…")
		prepareManagedPath(dir)
		reportProgress(progress, 1, "ffmpeg 已就绪")
		return path, nil
	}
	if lastErr == nil {
		lastErr = errors.New("没有可用的下载源")
	}
	return "", fmt.Errorf("自动获取 ffmpeg 失败：%w；也可以手动把 %s 放到 %s", lastErr, ffmpegBinaryName(), dir)
}

func ffmpegDownloadURLs() []string {
	if custom := strings.TrimSpace(os.Getenv("MYPAGE_FFMPEG_URL")); custom != "" {
		return []string{custom}
	}
	return ffmpegDownloadSources
}

func ffmpegHTTPClient() *http.Client {
	return &http.Client{
		Transport: &http.Transport{
			Proxy:                 http.ProxyFromEnvironment,
			TLSHandshakeTimeout:   15 * time.Second,
			ResponseHeaderTimeout: 30 * time.Second,
			IdleConnTimeout:       30 * time.Second,
		},
	}
}

// downloadFFmpeg 下载压缩包到临时文件，返回路径。
func downloadFFmpeg(ctx context.Context, rawURL string, progress func(float64, string)) (string, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, rawURL, nil)
	if err != nil {
		return "", err
	}
	req.Header.Set("User-Agent", "wallpaper_mypage-companion/"+version)
	resp, err := ffmpegHTTPClient().Do(req)
	if err != nil {
		return "", fmt.Errorf("下载失败：%w", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return "", fmt.Errorf("下载失败：HTTP %d", resp.StatusCode)
	}
	if ct := strings.ToLower(resp.Header.Get("Content-Type")); strings.Contains(ct, "text/html") {
		// 被网关/登录页拦了，不要把它当压缩包解。
		return "", fmt.Errorf("下载源返回了网页而不是压缩包（%s）", resp.Status)
	}
	if resp.ContentLength > ffmpegMaxDownload {
		return "", fmt.Errorf("压缩包过大：%d 字节", resp.ContentLength)
	}

	tmp, err := os.CreateTemp("", "mypage-ffmpeg-*.zip")
	if err != nil {
		return "", fmt.Errorf("创建临时文件失败：%w", err)
	}
	name := tmp.Name()
	hash := sha256.New()
	writer := io.MultiWriter(tmp, hash)

	total := resp.ContentLength
	written := int64(0)
	buf := make([]byte, 256*1024)
	for {
		n, readErr := resp.Body.Read(buf)
		if n > 0 {
			if written+int64(n) > ffmpegMaxDownload {
				tmp.Close()
				os.Remove(name)
				return "", errors.New("压缩包超过大小上限")
			}
			if _, err := writer.Write(buf[:n]); err != nil {
				tmp.Close()
				os.Remove(name)
				return "", fmt.Errorf("写入临时文件失败：%w", err)
			}
			written += int64(n)
			if progress != nil {
				ratio := 0.0
				if total > 0 {
					ratio = float64(written) / float64(total)
				}
				progress(ratio, fmt.Sprintf("正在下载 ffmpeg · %s / %s", fmtBytes(written), fmtBytes(total)))
			}
		}
		if readErr == io.EOF {
			break
		}
		if readErr != nil {
			tmp.Close()
			os.Remove(name)
			return "", fmt.Errorf("下载中断：%w", readErr)
		}
	}
	if err := tmp.Close(); err != nil {
		os.Remove(name)
		return "", fmt.Errorf("保存临时文件失败：%w", err)
	}
	if want := strings.TrimSpace(os.Getenv("MYPAGE_FFMPEG_SHA256")); want != "" {
		got := hex.EncodeToString(hash.Sum(nil))
		if !strings.EqualFold(got, want) {
			os.Remove(name)
			return "", fmt.Errorf("SHA256 不匹配：期望 %s，实际 %s", want, got)
		}
	}
	return name, nil
}

// extractFFmpeg 从官方压缩包里只取一个 ffmpeg 可执行文件。
func extractFFmpeg(archive, dir string, progress func(float64, string)) (string, error) {
	reader, err := zip.OpenReader(archive)
	if err != nil {
		return "", fmt.Errorf("压缩包无法读取：%w", err)
	}
	defer reader.Close()

	want := ffmpegBinaryName()
	var best *zip.File
	for _, file := range reader.File {
		if file.FileInfo().IsDir() || !strings.EqualFold(filepath.Base(file.Name), want) {
			continue
		}
		// 优先 bin/ 目录下那个，官方包里还有 copies。
		if best == nil {
			best = file
			continue
		}
		if strings.Contains(strings.ToLower(file.Name), "/bin/") && !strings.Contains(strings.ToLower(best.Name), "/bin/") {
			best = file
		}
	}
	if best == nil {
		return "", fmt.Errorf("压缩包里没有 %s", want)
	}
	if best.UncompressedSize64 > ffmpegMaxBinary {
		return "", fmt.Errorf("%s 解压后过大：%d 字节", want, best.UncompressedSize64)
	}

	src, err := best.Open()
	if err != nil {
		return "", fmt.Errorf("解压失败：%w", err)
	}
	defer src.Close()

	target := filepath.Join(dir, want)
	tmp := target + ".part"
	out, err := os.Create(tmp)
	if err != nil {
		return "", fmt.Errorf("无法写入 %s：%w", target, err)
	}
	if progress != nil {
		progress(0, "正在解压 ffmpeg…")
	}
	written, err := io.Copy(out, io.LimitReader(src, ffmpegMaxBinary))
	if err != nil {
		out.Close()
		os.Remove(tmp)
		return "", fmt.Errorf("解压失败：%w", err)
	}
	if err := out.Close(); err != nil {
		os.Remove(tmp)
		return "", fmt.Errorf("解压失败：%w", err)
	}
	if written == 0 {
		os.Remove(tmp)
		return "", errors.New("解压出来的 ffmpeg 是空文件")
	}
	if runtime.GOOS != "windows" {
		// Windows 下不需要执行位；其它平台（本地调试）才有意义。
		_ = os.Chmod(tmp, 0o755)
	}
	if err := replaceFile(tmp, target); err != nil {
		os.Remove(tmp)
		return "", err
	}
	return target, nil
}

// replaceFile 先删旧文件再改名：Windows 上正在运行的 exe 不能覆盖，
// 但这里的目标是刚下载的新文件，正常情况下不会被占用。
func replaceFile(from, to string) error {
	if err := os.Rename(from, to); err == nil {
		return nil
	}
	if err := os.Remove(to); err != nil && !os.IsNotExist(err) {
		return fmt.Errorf("替换 %s 失败：%w", filepath.Base(to), err)
	}
	if err := os.Rename(from, to); err != nil {
		return fmt.Errorf("替换 %s 失败：%w", filepath.Base(to), err)
	}
	return nil
}

// verifyFFmpeg 真的跑一次 -version，确认下载到的文件能执行。
func verifyFFmpeg(ctx context.Context, path string) error {
	if path == "" {
		return errors.New("ffmpeg 路径为空")
	}
	checkCtx, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()
	out, err := hideCommand(exec.CommandContext(checkCtx, path, "-hide_banner", "-version")).CombinedOutput()
	if err != nil {
		return fmt.Errorf("下载的 ffmpeg 无法运行：%w", err)
	}
	if !strings.Contains(string(out), "ffmpeg version") {
		return errors.New("下载的文件不是可用的 ffmpeg")
	}
	return nil
}

// prepareManagedPath 让新装好的 ffmpeg 立刻可用：
// 先改当前进程 PATH，再追加到用户环境变量（可关闭）。
func prepareManagedPath(dir string) {
	if cur := os.Getenv("PATH"); !pathListHas(cur, dir) {
		_ = os.Setenv("PATH", dir+string(os.PathListSeparator)+cur)
	}
	if strings.TrimSpace(os.Getenv("MYPAGE_FFMPEG_NO_PATH")) == "1" {
		return
	}
	// 写用户 PATH 失败不影响本次使用，只是别的程序看不到这份 ffmpeg。
	_, _ = EnsureUserPathEntry(dir)
}

// ---------------------------------------------------------------
// PATH 字符串处理（纯函数，方便跨平台测试）
// ---------------------------------------------------------------

func pathListHas(list, dir string) bool {
	for _, item := range filepath.SplitList(list) {
		if samePath(item, dir) {
			return true
		}
	}
	return false
}

// upsertPathEntry 在末尾追加，已存在则原样返回。
func upsertPathEntry(list, dir string) (string, bool) {
	dir = strings.TrimSpace(dir)
	if dir == "" || pathListHas(list, dir) {
		return list, false
	}
	trimmed := strings.TrimRight(list, string(os.PathListSeparator)+" ")
	if trimmed == "" {
		return dir, true
	}
	return trimmed + string(os.PathListSeparator) + dir, true
}

// removePathEntry 删掉指定条目，其余顺序不变。
func removePathEntry(list, dir string) (string, bool) {
	parts := filepath.SplitList(list)
	out := make([]string, 0, len(parts))
	changed := false
	for _, item := range parts {
		if strings.TrimSpace(item) == "" {
			continue
		}
		if samePath(item, dir) {
			changed = true
			continue
		}
		out = append(out, item)
	}
	if !changed {
		return list, false
	}
	return strings.Join(out, string(os.PathListSeparator)), true
}

// fmtBytes 是给进度文案用的紧凑体积格式。
func fmtBytes(n int64) string {
	if n <= 0 {
		return "未知大小"
	}
	const unit = 1024
	if n < unit {
		return fmt.Sprintf("%d B", n)
	}
	value := float64(n)
	for _, suffix := range []string{"KB", "MB", "GB"} {
		value /= unit
		if value < unit {
			return fmt.Sprintf("%.1f %s", value, suffix)
		}
	}
	return fmt.Sprintf("%.1f TB", value/unit)
}
