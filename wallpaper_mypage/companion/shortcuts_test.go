package main

import (
	"encoding/json"
	"strings"
	"testing"
)

func TestShortcutPathUnmarshalAndPublicCopy(t *testing.T) {
	raw := []byte(`[{"id":"abc","name":"Test","path":"C:\\Users\\u\\Desktop\\Test.lnk","target":"C:\\App\\app.exe"}]`)
	var items []Shortcut
	if err := json.Unmarshal(raw, &items); err != nil {
		t.Fatalf("unmarshal shortcut: %v", err)
	}
	if len(items) != 1 || items[0].Path == "" {
		t.Fatalf("path was not unmarshaled: %#v", items)
	}
	public := publicShortcuts(items)
	if len(public) != 1 || public[0].Path != "" {
		t.Fatalf("public copy still has path: %#v", public)
	}
	if items[0].Path == "" {
		t.Fatal("publicShortcuts mutated the server snapshot")
	}
	body, err := json.Marshal(public[0])
	if err != nil {
		t.Fatalf("marshal public shortcut: %v", err)
	}
	if strings.Contains(string(body), "path") {
		t.Fatalf("public JSON leaked path: %s", body)
	}
	if !strings.Contains(string(body), `"id":"abc"`) {
		t.Fatalf("public JSON lost id: %s", body)
	}
}
