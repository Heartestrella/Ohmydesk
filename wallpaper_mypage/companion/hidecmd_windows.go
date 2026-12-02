//go:build windows

package main

import (
	"os/exec"
	"syscall"
)

// hideCommand keeps helper processes (PowerShell / cmd / ffmpeg / wmic) from
// flashing a black console window when they are launched by the GUI-less
// companion. The companion itself is built with -H=windowsgui, but child
// processes still allocate their own console unless CREATE_NO_WINDOW is set.
func hideCommand(cmd *exec.Cmd) *exec.Cmd {
	if cmd == nil {
		return cmd
	}
	attr := &syscall.SysProcAttr{}
	if cmd.SysProcAttr != nil {
		*attr = *cmd.SysProcAttr
	}
	attr.HideWindow = true
	attr.CreationFlags |= 0x08000000 // CREATE_NO_WINDOW
	cmd.SysProcAttr = attr
	return cmd
}
