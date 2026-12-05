package main

import (
	"context"
	"fmt"
	"io"
	"mime"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"
)

// convertJob 是一次浏览器上传转换任务。浏览器只拿到 job id，不接触本机路径。
type convertJob struct {
	mu          sync.Mutex
	ID          string
	WallpaperID string // 仅壁纸库自动转码使用；普通上传任务为空
	State       string // running / done / error
	Stage       string
	Progress    float64
	InputName   string
	Format      string
	Output      string
	Error       string
	Created     time.Time
}

func (j *convertJob) update(progress float64, stage string) {
	j.mu.Lock()
	defer j.mu.Unlock()
	if progress > j.Progress {
		j.Progress = progress
	}
	if stage != "" {
		j.Stage = stage
	}
}

func (j *convertJob) finish(err error) {
	j.mu.Lock()
	defer j.mu.Unlock()
	if err != nil {
		j.State = "error"
		j.Stage = "转换失败"
		j.Error = err.Error()
		return
	}
	j.State = "done"
	j.Stage = "完成"
	j.Progress = 1
}

func (j *convertJob) snapshot() map[string]any {
	j.mu.Lock()
	defer j.mu.Unlock()
	progress := j.Progress
	if progress < 0 {
		progress = 0
	}
	if progress > 1 {
		progress = 1
	}
	size := int64(0)
	if st, err := os.Stat(j.Output); err == nil && !st.IsDir() {
		size = st.Size()
	}
	return map[string]any{
		"id":       j.ID,
		"state":    j.State,
		"stage":    j.Stage,
		"progress": progress,
		"input":    j.InputName,
		"format":   j.Format,
		"filename": filepath.Base(j.Output),
		"size":     size,
		"error":    j.Error,
	}
}

var (
	convertEnvMu     sync.Mutex
	convertEnvFFmpeg string
	convertEnvGPU    GPUInfo
)

// gpuForFFmpeg 缓存硬件编码探测，避免每次上传都重新探测显卡。
// 换了一份 ffmpeg（例如刚自动下载完）会重新探测，不再把空结果缓存到进程结束。
func gpuForFFmpeg(ffmpeg string) GPUInfo {
	if ffmpeg == "" {
		return GPUInfo{}
	}
	convertEnvMu.Lock()
	defer convertEnvMu.Unlock()
	if convertEnvFFmpeg == ffmpeg {
		return convertEnvGPU
	}
	convertEnvFFmpeg = ffmpeg
	convertEnvGPU = DetectGPU(ffmpeg)
	return convertEnvGPU
}

// ensureFFmpegForJob 保证转换前有 ffmpeg：本机找不到就自动下载一份，
// 下载进度映射到任务进度的前 20%。
func ensureFFmpegForJob(job *convertJob) (string, error) {
	// 下载 80MB 左右，给 20 分钟上限，避免网络卡住时任务永远挂着。
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Minute)
	defer cancel()
	ffmpeg, err := EnsureFFmpeg(ctx, func(ratio float64, stage string) {
		job.update(ratio*0.2, stage)
	})
	if err != nil {
		return "", err
	}
	return ffmpeg, nil
}

func (s *Server) cleanupConvertJobsLocked() {
	cutoff := time.Now().Add(-2 * time.Hour)
	for id, job := range s.convertJobs {
		job.mu.Lock()
		created := job.Created
		output := job.Output
		job.mu.Unlock()
		if created.IsZero() || created.Before(cutoff) {
			if output != "" {
				_ = os.RemoveAll(filepath.Dir(output))
			}
			delete(s.convertJobs, id)
		}
	}
}

func (s *Server) lookupConvertJob(id string) *convertJob {
	s.convertMu.Lock()
	defer s.convertMu.Unlock()
	return s.convertJobs[id]
}

// handleConvertStart 接收浏览器 multipart 上传，落盘到临时目录后异步执行 ffmpeg。
// 输入只允许当前任务目录，输出只通过 job id 下载，避免把本机文件系统暴露给网页。
func (s *Server) handleConvertStart(w http.ResponseWriter, r *http.Request) {
	if !s.checkToken(r) {
		writeJSON(w, http.StatusUnauthorized, map[string]any{"error": "token required"})
		return
	}
	if r.Method != http.MethodPost {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"error": "POST required"})
		return
	}

	// 4 GiB 上限，足够覆盖常见壁纸视频；超过时直接拒绝，避免临时目录被写满。
	r.Body = http.MaxBytesReader(w, r.Body, 4<<30)
	if err := r.ParseMultipartForm(64 << 20); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "读取上传失败：" + err.Error()})
		return
	}
	if r.MultipartForm != nil {
		defer r.MultipartForm.RemoveAll()
	}

	file, header, err := r.FormFile("file")
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "缺少 file 上传字段"})
		return
	}
	defer file.Close()

	f, ok := FindTargetFormat(r.FormValue("format"))
	if !ok {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "不支持的目标格式：" + r.FormValue("format")})
		return
	}
	crf, _ := strconv.Atoi(strings.TrimSpace(r.FormValue("crf")))
	if crf < 1 || crf > 51 {
		crf = QualityBalanced
	}
	useGPU := strings.TrimSpace(r.FormValue("gpu")) != "0"

	id := randomToken()[:16]
	dir := filepath.Join(os.TempDir(), "wallpaper_mypage-convert", id)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]any{"error": "创建临时目录失败：" + err.Error()})
		return
	}

	ext := strings.ToLower(filepath.Ext(header.Filename))
	if len(ext) < 2 || len(ext) > 12 {
		ext = ".bin"
	}
	for _, c := range ext {
		if !(c == '.' || c >= 'a' && c <= 'z' || c >= '0' && c <= '9') {
			ext = ".bin"
			break
		}
	}
	input := filepath.Join(dir, "input"+ext)
	out, err := os.Create(input)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]any{"error": "保存上传失败：" + err.Error()})
		return
	}
	if _, err := io.Copy(out, file); err != nil {
		out.Close()
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "上传中断：" + err.Error()})
		return
	}
	out.Close()

	output := filepath.Join(dir, "output."+f.Ext)
	job := &convertJob{
		ID:        id,
		State:     "running",
		Stage:     "准备转换",
		InputName: filepath.Base(header.Filename),
		Format:    f.Ext,
		Output:    output,
		Created:   time.Now(),
	}
	s.convertMu.Lock()
	s.cleanupConvertJobsLocked()
	s.convertJobs[id] = job
	s.convertMu.Unlock()

	go s.runConvertJob(job, input, crf, useGPU)

	writeJSON(w, http.StatusAccepted, map[string]any{
		"id":    id,
		"state": "running",
		"job":   "/convert/status?id=" + id,
	})
}

func (s *Server) runConvertJob(job *convertJob, input string, crf int, useGPU bool) {
	ffmpeg, err := ensureFFmpegForJob(job)
	if err != nil {
		job.finish(err)
		return
	}
	gpu := gpuForFFmpeg(ffmpeg)
	job.update(0.2, "正在启动 ffmpeg")
	err = ConvertFile(context.Background(), ffmpeg, input, job.Output, ConvertOptions{
		Format: job.Format,
		CRF:    crf,
		UseGPU: useGPU,
		GPU:    gpu,
	}, func(p float64, stage string) {
		job.update(0.2+p*0.8, stage)
	})
	job.finish(err)
}

func (s *Server) handleConvertStatus(w http.ResponseWriter, r *http.Request) {
	if !s.checkToken(r) {
		writeJSON(w, http.StatusUnauthorized, map[string]any{"error": "token required"})
		return
	}
	job := s.lookupConvertJob(strings.TrimSpace(r.URL.Query().Get("id")))
	if job == nil {
		writeJSON(w, http.StatusNotFound, map[string]any{"error": "转换任务不存在或已过期"})
		return
	}
	writeJSON(w, http.StatusOK, job.snapshot())
}

func (s *Server) handleConvertFile(w http.ResponseWriter, r *http.Request) {
	if !s.checkToken(r) {
		writeJSON(w, http.StatusUnauthorized, map[string]any{"error": "token required"})
		return
	}
	job := s.lookupConvertJob(strings.TrimSpace(r.URL.Query().Get("id")))
	if job == nil {
		writeJSON(w, http.StatusNotFound, map[string]any{"error": "转换任务不存在或已过期"})
		return
	}
	job.mu.Lock()
	state, output, inputName, format := job.State, job.Output, job.InputName, job.Format
	job.mu.Unlock()
	if state != "done" {
		writeJSON(w, http.StatusConflict, map[string]any{"error": "转换尚未完成"})
		return
	}
	f, err := os.Open(output)
	if err != nil {
		writeJSON(w, http.StatusNotFound, map[string]any{"error": "输出文件不存在"})
		return
	}
	defer f.Close()
	st, err := f.Stat()
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]any{"error": "读取输出文件失败"})
		return
	}

	name := strings.TrimSuffix(filepath.Base(inputName), filepath.Ext(inputName)) + "." + format
	w.Header().Set("Content-Type", mime.TypeByExtension("."+format))
	if w.Header().Get("Content-Type") == "" {
		w.Header().Set("Content-Type", "application/octet-stream")
	}
	w.Header().Set("Content-Disposition", mime.FormatMediaType("attachment", map[string]string{"filename": name}))
	w.Header().Set("Cache-Control", "no-store")
	http.ServeContent(w, r, name, st.ModTime(), f)
}

// convertErrorText 只用于日志/测试，避免把内部路径直接返回给浏览器。
func convertErrorText(err error) string {
	if err == nil {
		return ""
	}
	return fmt.Sprintf("%v", err)
}
