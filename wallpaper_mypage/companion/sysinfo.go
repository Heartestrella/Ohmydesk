package main

import (
	"net/http"
	"time"
)

// SystemInfo 是壁纸性能组件使用的最小系统指标集合。
// CPU/内存/磁盘都来自本机 Windows API，不经过 Go 后端。
type SystemInfo struct {
	Supported    bool    `json:"supported"`
	CPUPercent   float64 `json:"cpuPercent"`
	MemPercent   float64 `json:"memPercent"`
	MemUsed      uint64  `json:"memUsed"`
	MemTotal     uint64  `json:"memTotal"`
	DiskPercent  float64 `json:"diskPercent"`
	DiskFree     uint64  `json:"diskFree"`
	DiskTotal    uint64  `json:"diskTotal"`
	UptimeSecond uint64  `json:"uptimeSeconds"`
	CapturedAt   string  `json:"capturedAt"`
}

func (s *Server) handleSysInfo(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		w.Header().Set("Allow", "GET")
		writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"error": "GET only"})
		return
	}
	if !s.checkToken(r) {
		writeJSON(w, http.StatusUnauthorized, map[string]any{"error": "token required"})
		return
	}
	info, err := readSystemInfo()
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]any{"error": err.Error()})
		return
	}
	info.CapturedAt = time.Now().Format(time.RFC3339)
	writeJSON(w, http.StatusOK, info)
}
