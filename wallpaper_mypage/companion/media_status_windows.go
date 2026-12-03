//go:build windows

package main

import (
	_ "embed"
	"encoding/base64"
	"encoding/binary"
	"os"
	"os/exec"
	"strconv"
	"strings"
	"unicode/utf16"
)

//go:embed media_status_windows.ps1
var mediaStatusScript string

func mediaStatusCommand() (*exec.Cmd, error) {
	script := strings.ReplaceAll(mediaStatusScript, "__PARENT_PID__", strconv.Itoa(os.Getpid()))
	encoded := encodePowerShellCommand(script)
	return hideCommand(exec.Command("powershell.exe",
		"-NoLogo",
		"-NoProfile",
		"-NonInteractive",
		"-ExecutionPolicy", "Bypass",
		"-EncodedCommand", encoded,
	)), nil
}

func encodePowerShellCommand(script string) string {
	units := utf16.Encode([]rune(script))
	buf := make([]byte, len(units)*2)
	for i, unit := range units {
		binary.LittleEndian.PutUint16(buf[i*2:], unit)
	}
	return base64.StdEncoding.EncodeToString(buf)
}
