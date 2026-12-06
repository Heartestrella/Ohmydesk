package main

import (
	"encoding/json"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestWEDebugConfigRoundTrip(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "config.json")
	raw := `{
  "DISPLAY#1": {
    "general": {
      "user": {
        "cefdevtoolsport": 8080,
        "other": true
      }
    }
  },
  "DISPLAY#2": {
    "general": {
      "user": {
        "cefdevtoolsport": 8080
      }
    }
  },
  "installdirectory": "C:\\Wallpaper Engine"
}`
	if err := os.WriteFile(path, []byte(raw), 0o644); err != nil {
		t.Fatal(err)
	}
	if got, err := readWEDebugPort(path); err != nil || got != 8080 {
		t.Fatalf("read port = %d, %v", got, err)
	}
	changed, backup, err := setWEDebugPort(path, 17398)
	if err != nil {
		t.Fatal(err)
	}
	if !changed {
		t.Fatal("expected config to change")
	}
	if _, err := os.Stat(backup); err != nil {
		t.Fatalf("backup missing: %v", err)
	}
	if got, err := readWEDebugPort(path); err != nil || got != 17398 {
		t.Fatalf("read updated port = %d, %v", got, err)
	}
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	var root map[string]any
	if err := json.Unmarshal(data, &root); err != nil {
		t.Fatal(err)
	}
	for _, key := range []string{"DISPLAY#1", "DISPLAY#2"} {
		user := root[key].(map[string]any)["general"].(map[string]any)["user"].(map[string]any)
		if got := jsonPort(user["cefdevtoolsport"]); got != 17398 {
			t.Fatalf("%s port = %d", key, got)
		}
	}
	changed, _, err = setWEDebugPort(path, 17398)
	if err != nil || changed {
		t.Fatalf("idempotent set = changed %v, err %v", changed, err)
	}
}

func TestWEDebugConfigMissingGeneralUser(t *testing.T) {
	path := filepath.Join(t.TempDir(), "config.json")
	if err := os.WriteFile(path, []byte(`{"DISPLAY#1":{"general":{}}}`), 0o644); err != nil {
		t.Fatal(err)
	}
	if _, _, err := setWEDebugPort(path, 17398); err == nil {
		t.Fatal("expected missing general.user error")
	}
}

func TestProbeWEDebugPort(t *testing.T) {
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	port := listener.Addr().(*net.TCPAddr).Port
	server := &http.Server{Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(`{"Browser":"CEF"}`))
	})}
	go func() { _ = server.Serve(listener) }()
	defer server.Close()

	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		if probeWEDebugPort(port, 300*time.Millisecond) {
			return
		}
		time.Sleep(50 * time.Millisecond)
	}
	t.Fatal("debug port did not become ready")
}
