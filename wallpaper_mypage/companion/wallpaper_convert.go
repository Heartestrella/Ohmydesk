package main

import (
	"context"
	"fmt"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"
)

// handleWallpaperConvert 为壁纸库里的视频项目启动一次后台转码。
// 输入路径只从服务端已扫描的 WallpaperItem 中取，网页只传 id，
// 输出固定写回源视频同目录的 mypage_output.webm。
func (s *Server) handleWallpaperConvert(w http.ResponseWriter, r *http.Request) {
	if !s.checkToken(r) {
		writeJSON(w, http.StatusUnauthorized, map[string]any{"error": "token required"})
		return
	}
	if r.Method != http.MethodPost {
		w.Header().Set("Allow", "POST")
		writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"error": "POST only"})
		return
	}
	id := strings.TrimSpace(r.URL.Query().Get("id"))
	item := s.wallpaperByID(id)
	if item == nil {
		writeJSON(w, http.StatusNotFound, map[string]any{"error": "壁纸不存在或列表已刷新"})
		return
	}
	if item.Kind == "video" && item.MediaPath != "" {
		if info, err := os.Stat(item.MediaPath); err == nil && !info.IsDir() && info.Size() > 0 {
			writeJSON(w, http.StatusOK, map[string]any{
				"ok": true, "state": "done", "wallpaperId": id,
				"mediaUrl": s.wallpaperAssetURL("/wallpaper-media", id),
				"output":   "mypage_output.webm",
			})
			return
		}
	}

	source := strings.TrimSpace(item.SourcePath)
	if source == "" && item.Type == "video" {
		source = findMostLikelyVideo(item.ProjectDir)
	}
	if source == "" || !isAnyVideo(source) {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "没有找到这个壁纸的视频源"})
		return
	}
	if !withinDir(item.ProjectDir, source) {
		writeJSON(w, http.StatusForbidden, map[string]any{"error": "视频源不在壁纸项目目录内"})
		return
	}
	if info, err := os.Stat(source); err != nil || info.IsDir() || info.Size() <= 0 {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "视频源文件不存在或为空"})
		return
	}
	output := convertedWallpaperPath(source)
	if info, err := os.Stat(output); err == nil && !info.IsDir() && info.Size() > 0 {
		s.markWallpaperConverted(id, output)
		writeJSON(w, http.StatusOK, map[string]any{
			"ok": true, "state": "done", "wallpaperId": id,
			"mediaUrl": s.wallpaperAssetURL("/wallpaper-media", id),
			"output":   filepath.Base(output),
		})
		return
	}

	// 同一张壁纸只允许一个后台转码任务，避免两个 ffmpeg 同时写同一个输出。
	s.convertMu.Lock()
	if existing := s.findWallpaperConvertJobLocked(id); existing != nil {
		existing.mu.Lock()
		jobID, state := existing.ID, existing.State
		existing.mu.Unlock()
		s.convertMu.Unlock()
		writeJSON(w, http.StatusAccepted, map[string]any{
			"ok": true, "state": state, "id": jobID, "wallpaperId": id,
			"job": "/wallpaper-convert/status?id=" + jobID,
		})
		return
	}
	s.cleanupWallpaperConvertJobsLocked()
	jobID := randomToken()[:16]
	job := &convertJob{
		ID:          jobID,
		WallpaperID: id,
		State:       "running",
		Stage:       "准备转码视频",
		InputName:   filepath.Base(source),
		Format:      "webm",
		Output:      output,
		Created:     time.Now(),
	}
	s.wallpaperConvertJobs[jobID] = job
	s.convertMu.Unlock()

	go s.runWallpaperConvertJob(job, source, output)
	log.Printf("wallpaper convert start: %s -> %s", id, output)
	writeJSON(w, http.StatusAccepted, map[string]any{
		"ok": true, "state": "running", "id": jobID, "wallpaperId": id,
		"job": "/wallpaper-convert/status?id=" + jobID,
	})
}

func (s *Server) findWallpaperConvertJobLocked(wallpaperID string) *convertJob {
	for _, job := range s.wallpaperConvertJobs {
		job.mu.Lock()
		same := job.WallpaperID == wallpaperID
		state := job.State
		job.mu.Unlock()
		if same && state == "running" {
			return job
		}
	}
	return nil
}

func (s *Server) cleanupWallpaperConvertJobsLocked() {
	cutoff := time.Now().Add(-2 * time.Hour)
	for id, job := range s.wallpaperConvertJobs {
		job.mu.Lock()
		created := job.Created
		state := job.State
		job.mu.Unlock()
		if state != "running" && (created.IsZero() || created.Before(cutoff)) {
			delete(s.wallpaperConvertJobs, id)
		}
	}
}

func (s *Server) runWallpaperConvertJob(job *convertJob, source, output string) {
	ffmpeg, err := ensureFFmpegForJob(job)
	if err != nil {
		job.finish(err)
		return
	}
	gpu := gpuForFFmpeg(ffmpeg)
	tempOutput := filepath.Join(filepath.Dir(output), "mypage_output.part.webm")
	_ = os.Remove(tempOutput)
	job.update(0.2, "正在转码视频")
	err = ConvertFile(context.Background(), ffmpeg, source, tempOutput, ConvertOptions{
		Format: "webm",
		CRF:    QualityBalanced,
		UseGPU: true,
		GPU:    gpu,
	}, func(p float64, stage string) {
		job.update(0.2+p*0.8, stage)
	})
	if err == nil {
		if info, statErr := os.Stat(tempOutput); statErr != nil || info.IsDir() || info.Size() <= 0 {
			err = fmt.Errorf("转码输出为空：%s", filepath.Base(tempOutput))
		}
	}
	if err == nil {
		// 先写 .part.webm，再原子改名成 mypage_output.webm。
		// 这样转码中的半成品不会被壁纸库误认为已完成缓存。
		err = os.Rename(tempOutput, output)
		if err != nil {
			// Windows 的 Rename 不接受已存在的目标；只清掉零字节半成品再试一次，
			// 不覆盖已有内容，避免并发任务误删别的有效输出。
			if info, statErr := os.Stat(output); statErr == nil && info.Size() == 0 {
				_ = os.Remove(output)
				err = os.Rename(tempOutput, output)
			}
		}
		if err != nil {
			err = fmt.Errorf("保存转码文件失败：%w", err)
		}
	}
	if err != nil {
		_ = os.Remove(tempOutput)
		_ = os.Remove(output)
		job.finish(err)
		log.Printf("wallpaper convert failed: %s: %v", job.WallpaperID, err)
		return
	}
	if info, statErr := os.Stat(output); statErr != nil || info.IsDir() || info.Size() <= 0 {
		_ = os.Remove(output)
		job.finish(fmt.Errorf("转码输出为空：%s", filepath.Base(output)))
		return
	}
	s.markWallpaperConverted(job.WallpaperID, output)
	job.finish(nil)
	log.Printf("wallpaper convert done: %s -> %s", job.WallpaperID, output)
}

func (s *Server) handleWallpaperConvertStatus(w http.ResponseWriter, r *http.Request) {
	if !s.checkToken(r) {
		writeJSON(w, http.StatusUnauthorized, map[string]any{"error": "token required"})
		return
	}
	id := strings.TrimSpace(r.URL.Query().Get("id"))
	s.convertMu.Lock()
	job := s.wallpaperConvertJobs[id]
	s.convertMu.Unlock()
	if job == nil {
		writeJSON(w, http.StatusNotFound, map[string]any{"error": "转码任务不存在或已过期"})
		return
	}
	snap := job.snapshot()
	job.mu.Lock()
	wallpaperID, state := job.WallpaperID, job.State
	job.mu.Unlock()
	if state == "done" {
		snap["mediaUrl"] = s.wallpaperAssetURL("/wallpaper-media", wallpaperID)
		snap["output"] = "mypage_output.webm"
	}
	writeJSON(w, http.StatusOK, snap)
}

func (s *Server) markWallpaperConverted(wallpaperID, output string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for i := range s.wallpaperSnapshot.Items {
		item := &s.wallpaperSnapshot.Items[i]
		if item.ID != wallpaperID {
			continue
		}
		item.Kind = "video"
		item.MediaPath = output
		item.Converted = true
		item.NeedsConvert = false
		item.Note = "已转码：mypage_output.webm"
		break
	}
	s.wallpaperSnapshot.UpdatedAt = time.Now().Format(time.RFC3339)
}
