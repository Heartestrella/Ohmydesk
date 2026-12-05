package main

import (
	"archive/zip"
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

func TestUpsertAndRemovePathEntry(t *testing.T) {
	sep := string(os.PathListSeparator)
	dir := filepath.Join("tools", "ffmpeg", "bin")
	other := filepath.Join("Windows")

	if got, changed := upsertPathEntry("", dir); !changed || got != dir {
		t.Fatalf("空 PATH 应直接写入，得到 %q changed=%v", got, changed)
	}
	if _, changed := upsertPathEntry(dir+sep+other, dir); changed {
		t.Fatal("已存在的条目不应重复追加")
	}
	got, changed := upsertPathEntry(other+sep, dir)
	if !changed || !strings.HasSuffix(got, sep+dir) {
		t.Fatalf("应追加到末尾：%q", got)
	}

	trimmed, changed := removePathEntry(got, dir)
	if !changed || trimmed != other {
		t.Fatalf("移除失败：%q changed=%v", trimmed, changed)
	}
	if _, changed := removePathEntry(other, dir); changed {
		t.Fatal("不存在的条目不应报告变更")
	}
}

func TestFindFFmpegPrefersManagedFallback(t *testing.T) {
	tmp := t.TempDir()
	t.Setenv("MYPAGE_FFMPEG_DIR", tmp)
	t.Setenv("PATH", "")

	managed := filepath.Join(tmp, ffmpegBinaryName())
	if err := os.WriteFile(managed, []byte("x"), 0o755); err != nil {
		t.Fatal(err)
	}
	if got := FindFFmpeg(); got != managed {
		t.Fatalf("应回退到自装目录，得到 %q", got)
	}
	info := FFmpegStatus()
	if !info.Managed || info.Source != "managed" {
		t.Fatalf("状态应标记为 managed：%#v", info)
	}
}

// buildTestArchive 造一个官方构建那种 bin/ffmpeg 结构的压缩包。
func buildTestArchive(t *testing.T, payload string) []byte {
	t.Helper()
	var buf bytes.Buffer
	writer := zip.NewWriter(&buf)
	entry, err := writer.Create("ffmpeg-build/bin/" + ffmpegBinaryName())
	if err != nil {
		t.Fatal(err)
	}
	if _, err := entry.Write([]byte(payload)); err != nil {
		t.Fatal(err)
	}
	if err := writer.Close(); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

func TestExtractFFmpegPicksBinEntry(t *testing.T) {
	archive := filepath.Join(t.TempDir(), "ffmpeg.zip")
	if err := os.WriteFile(archive, buildTestArchive(t, "binary"), 0o644); err != nil {
		t.Fatal(err)
	}
	dir := t.TempDir()
	path, err := extractFFmpeg(archive, dir, nil)
	if err != nil {
		t.Fatal(err)
	}
	if filepath.Dir(path) != dir || filepath.Base(path) != ffmpegBinaryName() {
		t.Fatalf("解压位置不对：%q", path)
	}
	if data, err := os.ReadFile(path); err != nil || string(data) != "binary" {
		t.Fatalf("内容不对：%q %v", data, err)
	}
}

func TestEnsureFFmpegDownloadsAndInstalls(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("用 shell 脚本模拟 ffmpeg，只在类 Unix 上跑")
	}
	payload := "#!/bin/sh\necho 'ffmpeg version 9.9-test'\n"
	archive := buildTestArchive(t, payload)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/zip")
		_, _ = w.Write(archive)
	}))
	defer server.Close()

	dir := t.TempDir()
	t.Setenv("PATH", "")
	t.Setenv("MYPAGE_FFMPEG_DIR", dir)
	t.Setenv("MYPAGE_FFMPEG_URL", server.URL+"/ffmpeg.zip")
	t.Setenv("MYPAGE_FFMPEG_NO_PATH", "1")
	t.Setenv("MYPAGE_FFMPEG_SHA256", "")

	var stages []string
	path, err := EnsureFFmpeg(context.Background(), func(_ float64, stage string) {
		stages = append(stages, stage)
	})
	if err != nil {
		t.Fatalf("自动安装失败：%v（stages=%v）", err, stages)
	}
	if path != filepath.Join(dir, ffmpegBinaryName()) {
		t.Fatalf("安装路径不对：%q", path)
	}
	if _, err := os.Stat(path); err != nil {
		t.Fatalf("文件不存在：%v", err)
	}
	if !strings.Contains(strings.Join(stages, " "), "下载") {
		t.Fatalf("缺少下载阶段提示：%v", stages)
	}
}

func TestEnsureFFmpegRejectsBadChecksum(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("同上")
	}
	archive := buildTestArchive(t, "#!/bin/sh\necho 'ffmpeg version 9.9-test'\n")
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/zip")
		_, _ = w.Write(archive)
	}))
	defer server.Close()

	dir := t.TempDir()
	t.Setenv("PATH", "")
	t.Setenv("MYPAGE_FFMPEG_DIR", dir)
	t.Setenv("MYPAGE_FFMPEG_URL", server.URL+"/ffmpeg.zip")
	t.Setenv("MYPAGE_FFMPEG_NO_PATH", "1")
	// 故意给一个错的哈希，模拟被替换过的包。
	sum := sha256.Sum256([]byte("not-the-archive"))
	t.Setenv("MYPAGE_FFMPEG_SHA256", hex.EncodeToString(sum[:]))

	if _, err := EnsureFFmpeg(context.Background(), nil); err == nil {
		t.Fatal("哈希不匹配时不应安装")
	}
	if _, err := os.Stat(filepath.Join(dir, ffmpegBinaryName())); !os.IsNotExist(err) {
		t.Fatalf("失败后不该留下文件：%v", err)
	}
}

func TestEnsureFFmpegRejectsWebPage(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("同上")
	}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		_, _ = w.Write([]byte("<html>login required</html>"))
	}))
	defer server.Close()

	dir := t.TempDir()
	t.Setenv("PATH", "")
	t.Setenv("MYPAGE_FFMPEG_DIR", dir)
	t.Setenv("MYPAGE_FFMPEG_URL", server.URL+"/ffmpeg.zip")
	t.Setenv("MYPAGE_FFMPEG_NO_PATH", "1")
	t.Setenv("MYPAGE_FFMPEG_SHA256", "")

	if _, err := EnsureFFmpeg(context.Background(), nil); err == nil {
		t.Fatal("返回网页时不应把内容当压缩包")
	}
}

func TestVerifyFFmpegRejectsNonFFmpeg(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("同上")
	}
	path := filepath.Join(t.TempDir(), "fake")
	if err := os.WriteFile(path, []byte("#!/bin/sh\necho not-ffmpeg\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := verifyFFmpeg(context.Background(), path); err == nil {
		t.Fatal("非 ffmpeg 应校验失败")
	}
}
