//go:build !windows

package main

import (
	"errors"
	"os/exec"
)

func mediaStatusCommand() (*exec.Cmd, error) {
	return nil, errors.New("SMTC reader is only available on Windows")
}
