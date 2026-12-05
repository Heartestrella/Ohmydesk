package main

import (
	"bufio"
	"bytes"
	"context"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"strconv"
	"strings"
)

// CRF：数字越小画质越高、文件越大。VP9 的 28/34/40 覆盖高清、均衡、小体积。
const (
	QualityHigh     = 28
	QualityBalanced = 34
	QualitySmall    = 40
)

var durationRe = regexp.MustCompile(`Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)`)

// FindFFmpeg 先找 companion 同目录和 ffmpeg/bin，再回退 PATH，
// 最后才是 companion 自己下载到用户目录的那份（见 ffmpeg_fetch.go）。
func FindFFmpeg() string {
	names := []string{"ffmpeg.exe", "ffmpeg"}
	if runtime.GOOS != "windows" {
		names = []string{"ffmpeg"}
	}
	var dirs []string
	if exe, err := os.Executable(); err == nil {
		base := filepath.Dir(exe)
		dirs = append(dirs, base, filepath.Join(base, "ffmpeg"), filepath.Join(base, "ffmpeg", "bin"), filepath.Join(base, "bin"))
	}
	if cwd, err := os.Getwd(); err == nil {
		dirs = append(dirs, cwd, filepath.Join(cwd, "ffmpeg"), filepath.Join(cwd, "ffmpeg", "bin"))
	}
	for _, dir := range dirs {
		for _, name := range names {
			candidate := filepath.Join(dir, name)
			if st, err := os.Stat(candidate); err == nil && !st.IsDir() {
				return candidate
			}
		}
	}
	for _, name := range names {
		if path, err := exec.LookPath(name); err == nil {
			return path
		}
	}
	if managed := managedFFmpegPath(); managed != "" {
		if st, err := os.Stat(managed); err == nil && !st.IsDir() {
			return managed
		}
	}
	return ""
}

// DefaultWebMPath 在源文件旁生成 .webm；若源文件本身是 webm，则加 -converted 避免覆盖。
func DefaultWebMPath(input string) string {
	ext := strings.ToLower(filepath.Ext(input))
	base := strings.TrimSuffix(input, filepath.Ext(input))
	if ext == ".webm" {
		return base + "-converted.webm"
	}
	return base + ".webm"
}

func probeDuration(ffmpeg, input string) float64 {
	cmd := hideCommand(exec.Command(ffmpeg, "-hide_banner", "-i", input))
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	_ = cmd.Run()
	m := durationRe.FindStringSubmatch(stderr.String())
	if len(m) != 4 {
		return 0
	}
	h, _ := strconv.Atoi(m[1])
	min, _ := strconv.Atoi(m[2])
	sec, _ := strconv.ParseFloat(m[3], 64)
	return float64(h*3600+min*60) + sec
}

func tailText(s string, limit int) string {
	s = strings.TrimSpace(s)
	if len(s) <= limit {
		return s
	}
	return "..." + s[len(s)-limit:]
}

// ConvertToWebM 调用 ffmpeg 转 VP9/Opus WebM，并通过 progress 回报 0～1。
func ConvertToWebM(ctx context.Context, ffmpeg, input, output string, crf int, progress func(float64, string)) error {
	if input == "" {
		return fmt.Errorf("没有输入文件")
	}
	if ffmpeg == "" {
		return fmt.Errorf("找不到 ffmpeg，请把 ffmpeg.exe 放到 companion 同目录或加入 PATH")
	}
	if st, err := os.Stat(input); err != nil || st.IsDir() {
		return fmt.Errorf("输入文件不存在：%s", input)
	}
	if err := os.MkdirAll(filepath.Dir(output), 0o755); err != nil {
		return fmt.Errorf("创建输出目录失败：%w", err)
	}
	duration := probeDuration(ffmpeg, input)
	args := []string{
		"-hide_banner", "-loglevel", "error", "-y",
		"-i", input,
		"-c:v", "libvpx-vp9", "-crf", strconv.Itoa(crf), "-b:v", "0",
		"-row-mt", "1", "-pix_fmt", "yuv420p",
		"-c:a", "libopus", "-b:a", "128k",
		"-progress", "pipe:1", "-nostats",
		output,
	}
	cmd := hideCommand(exec.CommandContext(ctx, ffmpeg, args...))
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return fmt.Errorf("启动 ffmpeg 失败：%w", err)
	}
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	if err := cmd.Start(); err != nil {
		return fmt.Errorf("启动 ffmpeg 失败：%w", err)
	}
	scanner := bufio.NewScanner(stdout)
	scanner.Buffer(make([]byte, 64*1024), 1024*1024)
	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())
		if strings.HasPrefix(line, "out_time_ms=") {
			us, _ := strconv.ParseInt(strings.TrimPrefix(line, "out_time_ms="), 10, 64)
			if duration > 0 {
				p := float64(us) / 1e6 / duration
				if p < 0 {
					p = 0
				}
				if p > 1 {
					p = 1
				}
				progress(p, "正在转码")
			}
		}
	}
	waitErr := cmd.Wait()
	if waitErr != nil {
		_ = os.Remove(output)
		msg := tailText(stderr.String(), 1400)
		if msg == "" {
			msg = waitErr.Error()
		}
		return fmt.Errorf("ffmpeg 转码失败：%s", msg)
	}
	progress(1, "完成")
	return nil
}
