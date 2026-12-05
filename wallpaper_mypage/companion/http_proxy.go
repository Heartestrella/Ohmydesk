package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"strings"
	"time"
)

const (
	httpProxyMaxBody     = 5 << 20
	httpProxyMaxInput    = 2 << 20
	httpProxyMaxCookie   = 16 << 10
	httpProxyMaxHeader   = 8 << 10
	httpProxyMaxHeaders  = 32
	httpProxyDefaultTime = 15 * time.Second
	httpProxyMaxTime     = 30 * time.Second
)

type httpProxyRequest struct {
	URL               string            `json:"url"`
	Method            string            `json:"method"`
	Headers           map[string]string `json:"headers"`
	Body              string            `json:"body"`
	Cookie            string            `json:"cookie"`
	Timeout           int               `json:"timeout"`
	AllowLocalNetwork bool              `json:"allowLocalNetwork"`
}

// handleHTTPProxy 是插件基座的通用 Cookie HTTP 代理。
// 插件只在 manifest 声明 companion: ["http"] 且目标 origin 在 cors 中时
// 才能通过宿主调用到这里；Cookie 不会进入浏览器 fetch。
func (s *Server) handleHTTPProxy(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		w.Header().Set("Allow", "POST")
		writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"ok": false, "error": "POST only"})
		return
	}
	if !s.checkToken(r) {
		writeJSON(w, http.StatusUnauthorized, map[string]any{"ok": false, "error": "token required"})
		return
	}

	var input httpProxyRequest
	defer r.Body.Close()
	decoder := json.NewDecoder(io.LimitReader(r.Body, httpProxyMaxInput))
	if err := decoder.Decode(&input); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "invalid JSON"})
		return
	}

	target, err := validateHTTPProxyURL(input.URL, input.AllowLocalNetwork)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": err.Error()})
		return
	}
	method := strings.ToUpper(strings.TrimSpace(input.Method))
	if method == "" {
		method = http.MethodGet
	}
	if method != http.MethodGet && method != http.MethodPost {
		writeJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "GET or POST only"})
		return
	}
	if len(input.Cookie) > httpProxyMaxCookie || strings.ContainsAny(input.Cookie, "\r\n") {
		writeJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "invalid cookie"})
		return
	}
	if len(input.Body) > httpProxyMaxBody {
		writeJSON(w, http.StatusRequestEntityTooLarge, map[string]any{"ok": false, "error": "request body too large"})
		return
	}
	timeout := time.Duration(input.Timeout) * time.Second
	if timeout <= 0 {
		timeout = httpProxyDefaultTime
	}
	if timeout > httpProxyMaxTime {
		timeout = httpProxyMaxTime
	}

	var body io.Reader
	if input.Body != "" && method == http.MethodPost {
		body = strings.NewReader(input.Body)
	}
	req, err := http.NewRequestWithContext(r.Context(), method, target.String(), body)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "invalid request"})
		return
	}
	if err := copyHTTPProxyHeaders(req, input.Headers); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": err.Error()})
		return
	}
	if input.Cookie != "" {
		req.Header.Set("Cookie", input.Cookie)
	}
	if req.Header.Get("User-Agent") == "" {
		req.Header.Set("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/129.0.0.0 Safari/537.36")
	}
	if req.Header.Get("Accept") == "" {
		req.Header.Set("Accept", "application/json, text/plain, */*")
	}
	if method == http.MethodPost && req.Header.Get("Content-Type") == "" {
		req.Header.Set("Content-Type", "application/json")
	}

	client := &http.Client{
		Timeout: timeout,
		CheckRedirect: func(_ *http.Request, _ []*http.Request) error {
			// 不跟随重定向，避免绕过 manifest 的 origin 白名单；3xx 原样交给插件。
			return http.ErrUseLastResponse
		},
	}
	res, err := client.Do(req)
	if err != nil {
		writeJSON(w, http.StatusBadGateway, map[string]any{"ok": false, "error": "proxy request failed"})
		return
	}
	defer res.Body.Close()

	raw, err := io.ReadAll(io.LimitReader(res.Body, httpProxyMaxBody+1))
	if err != nil {
		writeJSON(w, http.StatusBadGateway, map[string]any{"ok": false, "error": "proxy read failed"})
		return
	}
	if len(raw) > httpProxyMaxBody {
		writeJSON(w, http.StatusBadGateway, map[string]any{"ok": false, "error": "upstream response too large"})
		return
	}
	headers := map[string]string{}
	for _, key := range []string{"Content-Type", "Location", "Retry-After"} {
		if value := res.Header.Get(key); value != "" {
			headers[key] = value
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":          true,
		"status":      res.StatusCode,
		"body":        string(raw),
		"contentType": res.Header.Get("Content-Type"),
		"headers":     headers,
		"url":         target.String(),
	})
}

func validateHTTPProxyURL(raw string, allowLocal bool) (*url.URL, error) {
	target, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || target.Host == "" {
		return nil, errors.New("invalid URL")
	}
	if target.Scheme != "http" && target.Scheme != "https" {
		return nil, errors.New("only http/https URLs are allowed")
	}
	if target.User != nil {
		return nil, errors.New("URL must not include credentials")
	}
	target.Fragment = ""
	if !allowLocal {
		if err := rejectLocalProxyHost(target.Hostname()); err != nil {
			return nil, err
		}
	}
	return target, nil
}

func rejectLocalProxyHost(host string) error {
	host = strings.ToLower(strings.TrimSpace(host))
	if host == "" {
		return errors.New("URL host is empty")
	}
	if host == "localhost" || strings.HasSuffix(host, ".localhost") || strings.HasSuffix(host, ".local") {
		return errors.New("local network URL requires manifest.allowLocalNetwork")
	}
	if ip := net.ParseIP(host); ip != nil {
		if ip.IsLoopback() || ip.IsPrivate() || ip.IsLinkLocalUnicast() || ip.IsUnspecified() {
			return errors.New("local network URL requires manifest.allowLocalNetwork")
		}
		return nil
	}
	// 只解析主机名，避免通过 DNS 重绑定访问内网；解析失败时交给上游请求失败处理。
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	ips, err := net.DefaultResolver.LookupIPAddr(ctx, host)
	if err != nil {
		return nil
	}
	for _, item := range ips {
		if item.IP.IsLoopback() || item.IP.IsPrivate() || item.IP.IsLinkLocalUnicast() || item.IP.IsUnspecified() {
			return fmt.Errorf("local network URL requires manifest.allowLocalNetwork")
		}
	}
	return nil
}

func copyHTTPProxyHeaders(req *http.Request, headers map[string]string) error {
	if len(headers) > httpProxyMaxHeaders {
		return errors.New("too many headers")
	}
	for key, value := range headers {
		if !validHTTPProxyHeaderName(key) {
			return fmt.Errorf("invalid header name: %s", key)
		}
		if len(value) > httpProxyMaxHeader || strings.ContainsAny(value, "\r\n") {
			return fmt.Errorf("invalid header value: %s", key)
		}
		switch strings.ToLower(key) {
		case "host", "cookie", "content-length", "connection", "proxy-connection",
			"transfer-encoding", "upgrade", "te", "trailer":
			continue
		}
		req.Header.Set(key, value)
	}
	return nil
}

func validHTTPProxyHeaderName(name string) bool {
	if name == "" || len(name) > 128 {
		return false
	}
	for _, r := range name {
		if (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9') {
			continue
		}
		switch r {
		case '!', '#', '$', '%', '&', '\'', '*', '+', '-', '.', '^', '_', '`', '|', '~':
			continue
		default:
			return false
		}
	}
	return true
}
