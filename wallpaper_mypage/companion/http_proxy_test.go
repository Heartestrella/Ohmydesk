package main

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestHTTPProxyForwardsCookie(t *testing.T) {
	var gotCookie string
	target := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotCookie = r.Header.Get("Cookie")
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusCreated)
		_, _ = w.Write([]byte(`{"ok":true}`))
	}))
	defer target.Close()

	server := &Server{token: "test-token"}
	proxy := httptest.NewServer(http.HandlerFunc(server.handleHTTPProxy))
	defer proxy.Close()

	payload, err := json.Marshal(map[string]any{
		"url":               target.URL + "/session",
		"method":            "GET",
		"cookie":            "sid=abc123",
		"allowLocalNetwork": true,
	})
	if err != nil {
		t.Fatal(err)
	}
	req, err := http.NewRequest(http.MethodPost, proxy.URL+"/http?token=test-token", strings.NewReader(string(payload)))
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Content-Type", "application/json")
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		t.Fatalf("proxy status = %d", res.StatusCode)
	}
	var result struct {
		OK     bool   `json:"ok"`
		Status int    `json:"status"`
		Body   string `json:"body"`
	}
	if err := json.NewDecoder(res.Body).Decode(&result); err != nil {
		t.Fatal(err)
	}
	if !result.OK || result.Status != http.StatusCreated {
		t.Fatalf("unexpected proxy result: %+v", result)
	}
	if gotCookie != "sid=abc123" {
		t.Fatalf("upstream cookie = %q", gotCookie)
	}
	if result.Body != `{"ok":true}` {
		t.Fatalf("upstream body = %q", result.Body)
	}
}

func TestHTTPProxyRequiresToken(t *testing.T) {
	server := &Server{token: "test-token"}
	proxy := httptest.NewServer(http.HandlerFunc(server.handleHTTPProxy))
	defer proxy.Close()

	body := fmt.Sprintf(`{"url":%q}`, "https://example.com")
	res, err := http.Post(proxy.URL+"/http", "application/json", strings.NewReader(body))
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusUnauthorized {
		t.Fatalf("status = %d, want 401", res.StatusCode)
	}
}
