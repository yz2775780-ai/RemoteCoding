//go:build darwin || linux

package main

import (
	"os/exec"
	"syscall"
	"time"
)

func isolateGuard(cmd *exec.Cmd) { cmd.SysProcAttr = &syscall.SysProcAttr{Setsid: true} }
func isolateRuntime(cmd *exec.Cmd) error {
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	return nil
}
func cleanupGroup(pid int) {
	// The process group is created exclusively for this runtime.
	if syscall.Kill(-pid, syscall.SIGTERM) != nil {
		return
	}
	for i := 0; i < 20; i++ {
		if syscall.Kill(-pid, 0) == syscall.ESRCH {
			return
		}
		time.Sleep(50 * time.Millisecond)
	}
	syscall.Kill(-pid, syscall.SIGKILL)
}
