//go:build !windows

package main

import "fmt"

func runGUI(_ *Server, _ bool) error {
	return fmt.Errorf("原生 GUI 仅支持 Windows")
}

func activateExistingCompanion() bool { return false }

func hideCompanionWindow() {}
