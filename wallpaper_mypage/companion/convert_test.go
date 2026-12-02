package main

import (
	"strings"
	"testing"
)

func TestDefaultOutputPathAvoidsOverwrite(t *testing.T) {
	cases := []struct {
		input string
		ext   string
		want  string
	}{
		{"/tmp/a.mp4", "webm", "/tmp/a.webm"},
		{"/tmp/a.webm", "webm", "/tmp/a-converted.webm"},
		{"/tmp/a.mov", "mp4", "/tmp/a.mp4"},
		{"/tmp/a", "mp3", "/tmp/a.mp3"},
	}
	for _, tc := range cases {
		if got := DefaultOutputPath(tc.input, tc.ext); got != tc.want {
			t.Fatalf("DefaultOutputPath(%q, %q)=%q, want %q", tc.input, tc.ext, got, tc.want)
		}
	}
}

func TestFindTargetFormat(t *testing.T) {
	for _, want := range []string{"mp4", "webm", "mp3", "flac", "gif", "png", "webp"} {
		if _, ok := FindTargetFormat(want); !ok {
			t.Fatalf("missing target format %q", want)
		}
	}
	if _, ok := FindTargetFormat("jpeg"); !ok {
		t.Fatal("jpeg should alias jpg")
	}
	if _, ok := FindTargetFormat("nope"); ok {
		t.Fatal("unexpected unsupported format")
	}
}

func TestBuildConvertArgsSoftwareAndHardware(t *testing.T) {
	f, _ := FindTargetFormat("mp4")
	args, hardware := buildConvertArgs("/tmp/in.mp4", "/tmp/out.mp4", f, QualityBalanced, GPUInfo{}, false)
	joined := strings.Join(args, " ")
	if hardware || !strings.Contains(joined, "-c:v libx264") {
		t.Fatalf("software args=%s hardware=%v", joined, hardware)
	}
	gpu := GPUInfo{Preferred: "nvenc", Encoders: []string{"h264_nvenc"}}
	args, hardware = buildConvertArgs("/tmp/in.mp4", "/tmp/out.mp4", f, QualityBalanced, gpu, true)
	joined = strings.Join(args, " ")
	if !hardware || !strings.Contains(joined, "-c:v h264_nvenc") {
		t.Fatalf("hardware args=%s hardware=%v", joined, hardware)
	}
}

func TestAudioArgsDropVideo(t *testing.T) {
	f, _ := FindTargetFormat("mp3")
	args, _ := buildConvertArgs("/tmp/in.mp4", "/tmp/out.mp3", f, QualityBalanced, GPUInfo{}, false)
	joined := strings.Join(args, " ")
	if !strings.Contains(joined, "-vn") || !strings.Contains(joined, "-c:a libmp3lame") {
		t.Fatalf("audio args=%s", joined)
	}
}
