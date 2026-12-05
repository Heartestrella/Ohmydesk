package main

import (
	"bufio"
	"bytes"
	"context"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"time"
)

// TargetFormat 描述一种输出容器/编码组合。输入格式交给 ffmpeg 自动识别，
// 输出格式由这里决定，保证 GUI 里只需要选一次目标格式。
type TargetFormat struct {
	Ext        string
	Label      string
	Kind       string // video / audio / image
	VideoCodec string
	AudioCodec string
}

var targetFormats = []TargetFormat{
	{Ext: "mp4", Label: "MP4 · H.264 / AAC", Kind: "video", VideoCodec: "h264", AudioCodec: "aac"},
	{Ext: "mkv", Label: "MKV · H.264 / AAC", Kind: "video", VideoCodec: "h264", AudioCodec: "aac"},
	{Ext: "webm", Label: "WebM · VP9 / Opus", Kind: "video", VideoCodec: "vp9", AudioCodec: "opus"},
	{Ext: "mov", Label: "MOV · H.264 / AAC", Kind: "video", VideoCodec: "h264", AudioCodec: "aac"},
	{Ext: "avi", Label: "AVI · MPEG-4 / MP3", Kind: "video", VideoCodec: "mpeg4", AudioCodec: "libmp3lame"},
	{Ext: "gif", Label: "GIF · 动图", Kind: "video", VideoCodec: "gif"},
	{Ext: "mp3", Label: "MP3 · 音频", Kind: "audio", AudioCodec: "libmp3lame"},
	{Ext: "wav", Label: "WAV · 无损音频", Kind: "audio", AudioCodec: "pcm_s16le"},
	{Ext: "flac", Label: "FLAC · 无损音频", Kind: "audio", AudioCodec: "flac"},
	{Ext: "m4a", Label: "M4A · AAC", Kind: "audio", AudioCodec: "aac"},
	{Ext: "ogg", Label: "OGG · Vorbis", Kind: "audio", AudioCodec: "libvorbis"},
	{Ext: "opus", Label: "OPUS · 音频", Kind: "audio", AudioCodec: "libopus"},
	{Ext: "png", Label: "PNG · 视频首帧", Kind: "image", VideoCodec: "png"},
	{Ext: "jpg", Label: "JPG · 视频首帧", Kind: "image", VideoCodec: "mjpeg"},
	{Ext: "webp", Label: "WebP · 视频首帧", Kind: "image", VideoCodec: "libwebp"},
}

// TargetFormats 返回副本，避免 GUI 菜单修改内部列表。
func TargetFormats() []TargetFormat {
	out := make([]TargetFormat, len(targetFormats))
	copy(out, targetFormats)
	return out
}

func FindTargetFormat(ext string) (TargetFormat, bool) {
	ext = strings.ToLower(strings.TrimPrefix(strings.TrimSpace(ext), "."))
	if ext == "jpeg" {
		ext = "jpg"
	}
	for _, f := range targetFormats {
		if f.Ext == ext {
			return f, true
		}
	}
	return TargetFormat{}, false
}

func DefaultOutputPath(input, ext string) string {
	srcExt := strings.ToLower(filepath.Ext(input))
	base := strings.TrimSuffix(input, filepath.Ext(input))
	ext = strings.ToLower(strings.TrimPrefix(strings.TrimSpace(ext), "."))
	if ext == "" {
		ext = "webm"
	}
	if srcExt == "."+ext {
		return base + "-converted." + ext
	}
	return base + "." + ext
}

// GPUInfo 记录 ffmpeg 编译进来的硬件编码器和当前机器的显卡。
// Preferred 为空表示没有可用硬件编码器，统一回退软件编码。
type GPUInfo struct {
	Names     []string
	Encoders  []string
	HwAccels  []string
	Preferred string
}

func (g GPUInfo) HasEncoder(name string) bool {
	for _, enc := range g.Encoders {
		if enc == name {
			return true
		}
	}
	return false
}

func (g GPUInfo) Encoder(codec string) string {
	if g.Preferred == "" {
		return ""
	}
	candidates := map[string][]string{
		"nvenc":        {"h264_nvenc", "hevc_nvenc", "av1_nvenc"},
		"qsv":          {"h264_qsv", "hevc_qsv", "av1_qsv"},
		"amf":          {"h264_amf", "hevc_amf", "av1_amf"},
		"videotoolbox": {"h264_videotoolbox", "hevc_videotoolbox"},
		"vaapi":        {"h264_vaapi", "hevc_vaapi"},
	}
	idx := map[string]int{"h264": 0, "hevc": 1, "av1": 2}[codec]
	list := candidates[g.Preferred]
	if idx < 0 || idx >= len(list) {
		return ""
	}
	if g.HasEncoder(list[idx]) {
		return list[idx]
	}
	return ""
}

func (g GPUInfo) Summary() string {
	if g.Preferred != "" {
		label := map[string]string{
			"nvenc": "NVENC", "qsv": "QSV", "amf": "AMF",
			"videotoolbox": "VideoToolbox", "vaapi": "VAAPI",
		}[g.Preferred]
		name := ""
		if len(g.Names) > 0 {
			name = g.Names[0]
			if len(name) > 34 {
				name = name[:34] + "…"
			}
		}
		if name != "" {
			return label + " · " + name
		}
		return label
	}
	if len(g.Names) > 0 {
		return "软件编码（未发现硬件编码器）"
	}
	return "软件编码"
}

func detectGPUEncoders(ffmpeg string) []string {
	if ffmpeg == "" {
		return nil
	}
	out, _ := hideCommand(exec.Command(ffmpeg, "-hide_banner", "-encoders")).CombinedOutput()
	known := map[string]bool{
		"h264_nvenc": true, "hevc_nvenc": true, "av1_nvenc": true,
		"h264_qsv": true, "hevc_qsv": true, "av1_qsv": true, "vp9_qsv": true,
		"h264_amf": true, "hevc_amf": true, "av1_amf": true,
		"h264_videotoolbox": true, "hevc_videotoolbox": true,
		"h264_vaapi": true, "hevc_vaapi": true, "vp9_vaapi": true,
	}
	found := []string{}
	seen := map[string]bool{}
	for _, line := range strings.Split(string(out), "\n") {
		for _, field := range strings.Fields(line) {
			if known[field] && !seen[field] {
				seen[field] = true
				found = append(found, field)
			}
		}
	}
	return found
}

func detectHwAccels(ffmpeg string) []string {
	if ffmpeg == "" {
		return nil
	}
	out, _ := hideCommand(exec.Command(ffmpeg, "-hide_banner", "-hwaccels")).CombinedOutput()
	found := []string{}
	for _, line := range strings.Split(string(out), "\n") {
		line = strings.TrimSpace(line)
		if line == "" || strings.HasPrefix(line, "Hardware acceleration methods") || strings.HasPrefix(line, "ffmpeg version") {
			continue
		}
		if !strings.Contains(line, " ") {
			found = append(found, line)
		}
	}
	return found
}

func detectGPUNames() []string {
	names := []string{}
	seen := map[string]bool{}
	add := func(value string) {
		value = strings.TrimSpace(value)
		if value == "" || seen[value] {
			return
		}
		seen[value] = true
		names = append(names, value)
	}
	// nvidia-smi 在所有平台都能给出最可靠的 NVIDIA 型号。
	if out, err := hideCommand(exec.Command("nvidia-smi", "-L")).Output(); err == nil {
		for _, line := range strings.Split(string(out), "\n") {
			if strings.Contains(line, "GPU") {
				add(line)
			}
		}
	}
	switch runtime.GOOS {
	case "windows":
		cmd := hideCommand(exec.Command("powershell.exe", "-NoProfile", "-NonInteractive", "-Command",
			"Get-CimInstance Win32_VideoController | Select-Object -ExpandProperty Name"))
		if out, err := cmd.Output(); err == nil {
			for _, line := range strings.Split(string(out), "\n") {
				add(line)
			}
		}
		if len(names) == 0 {
			cmd = hideCommand(exec.Command("wmic.exe", "path", "win32_VideoController", "get", "name"))
			if out, err := cmd.Output(); err == nil {
				for _, line := range strings.Split(string(out), "\n") {
					if !strings.EqualFold(strings.TrimSpace(line), "Name") {
						add(line)
					}
				}
			}
		}
	case "darwin":
		cmd := hideCommand(exec.Command("system_profiler", "SPDisplaysDataType"))
		if out, err := cmd.Output(); err == nil {
			for _, line := range strings.Split(string(out), "\n") {
				if strings.Contains(line, "Chipset Model:") {
					add(strings.TrimSpace(strings.TrimPrefix(strings.TrimSpace(line), "Chipset Model:")))
				}
			}
		}
	case "linux":
		cmd := hideCommand(exec.Command("sh", "-c", "lspci 2>/dev/null | grep -Ei 'VGA|3D|Display'"))
		if out, err := cmd.Output(); err == nil {
			for _, line := range strings.Split(string(out), "\n") {
				if idx := strings.LastIndex(line, ": "); idx >= 0 {
					add(line[idx+2:])
				}
			}
		}
		if out, err := hideCommand(exec.Command("sh", "-c", "nvidia-smi -L 2>/dev/null | head -1")).Output(); err == nil {
			add(strings.TrimSpace(string(out)))
		}
	}
	return names
}

// hardwareInitArgs 为 QSV / VAAPI 准备设备；NVENC / AMF / VideoToolbox 不需要。
func hardwareInitArgs(enc string) []string {
	switch {
	case strings.HasSuffix(enc, "_qsv"):
		return []string{"-init_hw_device", "qsv=hw", "-filter_hw_device", "hw"}
	case strings.HasSuffix(enc, "_vaapi"):
		return []string{"-init_hw_device", "vaapi=va:/dev/dri/renderD128", "-filter_hw_device", "va"}
	}
	return nil
}

// probeHardwareEncoder 用一帧纯色测试编码器能否真正初始化。
// 只编译进 ffmpeg 不代表机器一定有对应显卡/驱动，所以不能只看 -encoders。
func probeHardwareEncoder(ffmpeg, enc string) bool {
	if ffmpeg == "" || enc == "" {
		return false
	}
	args := []string{"-hide_banner", "-loglevel", "error"}
	args = append(args, hardwareInitArgs(enc)...)
	args = append(args, "-f", "lavfi", "-i", "color=c=black:s=64x64:d=0.2",
		"-frames:v", "1", "-c:v", enc, "-f", "null", "-")
	ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
	defer cancel()
	return hideCommand(exec.CommandContext(ctx, ffmpeg, args...)).Run() == nil
}

// DetectGPU 只做能力探测，不强行测试编码；真正转换失败时会自动回退软件编码。
func DetectGPU(ffmpeg string) GPUInfo {
	g := GPUInfo{
		Names:    detectGPUNames(),
		Encoders: detectGPUEncoders(ffmpeg),
		HwAccels: detectHwAccels(ffmpeg),
	}
	lower := strings.ToLower(strings.Join(g.Names, " "))
	preferred := ""
	candidates := []struct {
		keys []string
		name string
		enc  string
	}{
		{[]string{"nvidia", "geforce", "rtx", "quadro"}, "nvenc", "h264_nvenc"},
		{[]string{"intel", "arc"}, "qsv", "h264_qsv"},
		{[]string{"amd", "radeon"}, "amf", "h264_amf"},
		{[]string{"apple"}, "videotoolbox", "h264_videotoolbox"},
	}
	for _, c := range candidates {
		matched := false
		for _, key := range c.keys {
			if strings.Contains(lower, key) {
				matched = true
				break
			}
		}
		if !matched || !g.HasEncoder(c.enc) {
			continue
		}
		if probeHardwareEncoder(ffmpeg, c.enc) {
			preferred = c.name
			break
		}
	}
	g.Preferred = preferred
	return g
}

func h264CRF(crf int) int {
	switch {
	case crf <= 30:
		return 18
	case crf <= 36:
		return 23
	default:
		return 28
	}
}

func buildConvertArgs(input, output string, f TargetFormat, crf int, gpu GPUInfo, useGPU bool) ([]string, bool) {
	args := []string{"-hide_banner", "-loglevel", "error", "-y"}
	hardwareUsed := false
	hardwareEnc := ""
	if useGPU && f.Kind == "video" && f.VideoCodec == "h264" {
		hardwareEnc = gpu.Encoder("h264")
	}
	if hardwareEnc != "" {
		args = append(args, hardwareInitArgs(hardwareEnc)...)
		hardwareUsed = true
	}
	args = append(args, "-i", input)

	switch f.Kind {
	case "audio":
		args = append(args, "-vn", "-sn", "-dn", "-c:a", f.AudioCodec)
		switch f.AudioCodec {
		case "libmp3lame":
			args = append(args, "-q:a", "2")
		case "aac":
			args = append(args, "-b:a", "192k")
		case "libvorbis":
			args = append(args, "-q:a", "5")
		case "libopus":
			args = append(args, "-b:a", "128k")
		case "flac", "pcm_s16le":
			// 无损 / PCM 不需要码率。
		}
	case "image":
		args = append(args, "-frames:v", "1", "-an", "-sn", "-dn", "-c:v", f.VideoCodec)
		if f.VideoCodec == "mjpeg" {
			args = append(args, "-q:v", "2")
		}
		args = append(args, "-update", "1")
	case "video":
		switch f.VideoCodec {
		case "h264":
			enc := "libx264"
			if hardwareEnc != "" {
				enc = hardwareEnc
				hardwareUsed = true
			}
			args = append(args, "-c:v", enc, "-pix_fmt", "yuv420p",
				"-vf", "scale=trunc(iw/2)*2:trunc(ih/2)*2")
			switch {
			case strings.HasSuffix(enc, "_nvenc"):
				q := h264CRF(crf)
				args = append(args, "-preset", "p5", "-tune", "hq", "-rc", "vbr", "-cq", strconv.Itoa(q), "-b:v", "0")
			case strings.HasSuffix(enc, "_qsv"):
				args = append(args, "-global_quality", strconv.Itoa(h264CRF(crf)), "-look_ahead", "1")
			case strings.HasSuffix(enc, "_amf"):
				q := strconv.Itoa(h264CRF(crf))
				args = append(args, "-quality", "balanced", "-rc", "cqp", "-qp_i", q, "-qp_p", q, "-qp_b", q)
			case strings.HasSuffix(enc, "_videotoolbox"):
				args = append(args, "-q:v", strconv.Itoa(h264CRF(crf)+50))
			default:
				args = append(args, "-crf", strconv.Itoa(h264CRF(crf)), "-preset", "medium")
			}
			args = append(args, "-c:a", f.AudioCodec, "-b:a", "192k")
			if f.Ext == "mp4" || f.Ext == "mov" {
				args = append(args, "-movflags", "+faststart")
			}
		case "mpeg4":
			args = append(args, "-c:v", "mpeg4", "-q:v", "3", "-pix_fmt", "yuv420p",
				"-vf", "scale=trunc(iw/2)*2:trunc(ih/2)*2",
				"-c:a", f.AudioCodec, "-b:a", "192k")
		case "vp9":
			args = append(args, "-c:v", "libvpx-vp9", "-crf", strconv.Itoa(crf), "-b:v", "0",
				"-row-mt", "1", "-pix_fmt", "yuv420p",
				"-c:a", "libopus", "-b:a", "128k")
		case "gif":
			args = append(args, "-an", "-sn", "-dn",
				"-filter_complex", "fps=12,scale='min(960,iw)':-2:flags=lanczos,split[s0][s1];[s0]palettegen=max_colors=128[p];[s1][p]paletteuse=dither=bayer",
				"-loop", "0")
		}
	}
	args = append(args, "-progress", "pipe:1", "-nostats", output)
	return args, hardwareUsed
}

func runFFmpeg(ctx context.Context, ffmpeg, input, output string, args []string, progress func(float64, string)) error {
	duration := probeDuration(ffmpeg, input)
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
				progress(p, "正在转换")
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
		return fmt.Errorf("ffmpeg 转换失败：%s", msg)
	}
	progress(1, "完成")
	return nil
}

// ConvertFile 是格式转换的统一入口。先尝试硬件编码；失败时自动回退软件编码，
// 因此“自动识别 GPU”不会因为驱动/编码器初始化失败而把文件转坏。
func ConvertFile(ctx context.Context, ffmpeg, input, output string, opt ConvertOptions, progress func(float64, string)) error {
	if input == "" {
		return fmt.Errorf("没有输入文件")
	}
	if ffmpeg == "" {
		return fmt.Errorf("没有可用的 ffmpeg：自动下载失败，也可以把 ffmpeg.exe 放到 %s", ManagedFFmpegDir())
	}
	if st, err := os.Stat(input); err != nil || st.IsDir() {
		return fmt.Errorf("输入文件不存在：%s", input)
	}
	f, ok := FindTargetFormat(opt.Format)
	if !ok {
		return fmt.Errorf("不支持的目标格式：%s", opt.Format)
	}
	if output == "" {
		output = DefaultOutputPath(input, f.Ext)
	}
	if err := os.MkdirAll(filepath.Dir(output), 0o755); err != nil {
		return fmt.Errorf("创建输出目录失败：%w", err)
	}
	useGPU := opt.UseGPU && opt.GPU.Preferred != ""
	args, hardware := buildConvertArgs(input, output, f, opt.CRF, opt.GPU, useGPU)
	progress(0, "正在转换")
	err := runFFmpeg(ctx, ffmpeg, input, output, args, progress)
	if err != nil && hardware {
		if ctx.Err() != nil {
			return err
		}
		progress(0, "GPU 编码不可用，回退软件编码")
		args, _ = buildConvertArgs(input, output, f, opt.CRF, GPUInfo{}, false)
		err = runFFmpeg(ctx, ffmpeg, input, output, args, progress)
	}
	return err
}

// ConvertOptions 供 CLI 和 GUI 共用。
type ConvertOptions struct {
	Format string
	CRF    int
	UseGPU bool
	GPU    GPUInfo
}
