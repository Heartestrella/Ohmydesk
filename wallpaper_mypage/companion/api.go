package main

import (
	"bytes"
	"encoding/json"
	"net/http"
	"strings"
)

// captureWriter 让 /api 可以复用现有 handler，而不复制每个接口的查询逻辑。
type captureWriter struct {
	header http.Header
	body   bytes.Buffer
	status int
}

func (c *captureWriter) Header() http.Header {
	if c.header == nil {
		c.header = http.Header{}
	}
	return c.header
}

func (c *captureWriter) WriteHeader(status int) {
	if c.status == 0 {
		c.status = status
	}
}

func (c *captureWriter) Write(p []byte) (int, error) {
	if c.status == 0 {
		c.status = http.StatusOK
	}
	return c.body.Write(p)
}

// handleAPI 是插件可访问的唯一 companion 读接口。
//
// 插件 manifest 仍然逐项声明 companion 权限；这个入口只负责把已授权的
// 子接口统一包装成 {ok, op, data}，避免插件知道 companion 地址、token
// 或各个子路径的细节。
func (s *Server) handleAPI(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		w.Header().Set("Allow", "GET")
		writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"ok": false, "error": "GET only"})
		return
	}
	if !s.checkToken(r) {
		writeJSON(w, http.StatusUnauthorized, map[string]any{"ok": false, "error": "token required"})
		return
	}

	op := strings.ToLower(strings.TrimSpace(r.URL.Query().Get("op")))
	handlers := map[string]http.HandlerFunc{
		"health":       s.handleHealth,
		"sysinfo":      s.handleSysInfo,
		"shortcuts":    s.handleShortcuts,
		"wallpapers":   s.handleWallpapers,
		"lyrics":       s.handleLyrics,
		"clipboard":    s.handleClipboard,
		"media-status": s.handleMediaStatus,
	}
	handler, ok := handlers[op]
	if !ok {
		writeJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "unsupported op"})
		return
	}

	// 去掉 op，只把子接口需要的参数传给原 handler。
	clone := r.Clone(r.Context())
	q := clone.URL.Query()
	q.Del("op")
	clone.URL.RawQuery = q.Encode()

	capture := &captureWriter{header: http.Header{}}
	handler(capture, clone)
	if capture.status == 0 {
		capture.status = http.StatusOK
	}
	if capture.status >= http.StatusBadRequest {
		var detail any
		_ = json.Unmarshal(capture.body.Bytes(), &detail)
		writeJSON(w, capture.status, map[string]any{
			"ok":     false,
			"op":     op,
			"error":  http.StatusText(capture.status),
			"detail": detail,
		})
		return
	}
	var data any
	if err := json.Unmarshal(capture.body.Bytes(), &data); err != nil {
		writeJSON(w, http.StatusBadGateway, map[string]any{"ok": false, "op": op, "error": "invalid upstream JSON"})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "op": op, "data": data})
}
