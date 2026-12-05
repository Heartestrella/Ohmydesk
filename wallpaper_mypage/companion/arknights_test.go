package main

import (
	"encoding/json"
	"testing"
	"time"
)

func TestNormalizeArknightsToken(t *testing.T) {
	cases := map[string]string{
		"plain-token":                            "plain-token",
		"ACCOUNT_TOKEN=abc123":                   "abc123",
		"ACCOUNT_TOKEN=abc123; other=1":          "abc123",
		`"ACCOUNT_TOKEN=abc123"`:                 "abc123",
		"  cookie=1; ACCOUNT_TOKEN=xyz;\r\n_y=2": "xyz",
	}
	for raw, want := range cases {
		if got := normalizeArknightsToken(raw); got != want {
			t.Fatalf("normalizeArknightsToken(%q) = %q, want %q", raw, got, want)
		}
	}
	if got := normalizeArknightsToken("   "); got != "" {
		t.Fatalf("空白应当返回空串，得到 %q", got)
	}
}

func TestSameArknightsDayUsesServerZone(t *testing.T) {
	// 2026-12-05 00:30 UTC+8 与 2026-12-05 23:30 UTC+8 同一天。
	early := time.Date(2026, 12, 4, 16, 30, 0, 0, time.UTC).Unix()
	late := time.Date(2026, 12, 5, 15, 30, 0, 0, time.UTC).Unix()
	if !sameArknightsDay(early, late) {
		t.Fatal("东八区同一天应当判为同一天")
	}
	// 2026-12-06 00:10 UTC+8 已跨日，尽管 UTC 仍是 12-05。
	next := time.Date(2026, 12, 5, 16, 10, 0, 0, time.UTC).Unix()
	if sameArknightsDay(early, next) {
		t.Fatal("东八区跨日后不应判为同一天")
	}
	if sameArknightsDay(0, late) {
		t.Fatal("无效时间戳应返回 false")
	}
}

func TestSklandPlayerEnvelopeKeepsUnknownFields(t *testing.T) {
	raw := `{"code":0,"data":{"currentTs":1764000000,"status":{"uid":"1","name":"博士","level":120,"ap":{"current":45,"max":135},"mainStageProgress":"11-1","registerTs":1600000000,"avatar":{"id":"x"}}}}`
	var env sklandPlayerEnvelope
	if err := json.Unmarshal([]byte(raw), &env); err != nil {
		t.Fatalf("解析失败：%v", err)
	}
	status := env.statusMap()
	if got, _ := numberValue(status["level"]); got != 120 {
		t.Fatalf("level = %v, want 120", got)
	}
	extras := arknightsStatusExtras(status)
	if extras["mainStageProgress"] != "11-1" {
		t.Fatalf("主线进度丢失：%v", extras)
	}
	if _, ok := extras["name"]; ok {
		t.Fatal("name 已在角色行展示，不应重复进入 extras")
	}
	if _, ok := extras["avatar"]; ok {
		t.Fatal("对象字段不应透传")
	}
	if _, ok := extras["ap"]; ok {
		t.Fatal("ap 单独走理智字段，不应重复")
	}
}

func TestArknightsStatusExtrasEmpty(t *testing.T) {
	if got := arknightsStatusExtras(map[string]any{"ap": map[string]any{"current": 1.0}}); got != nil {
		t.Fatalf("没有可用字段时应返回 nil，得到 %v", got)
	}
}
