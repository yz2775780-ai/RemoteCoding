package main

import (
	"errors"
	"io"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"strconv"
	"syscall"
	"time"
)

// The only writer of the guardian's stdin is this launcher. A crash or
// force-quit closes that writer even when the launcher can't run defers.
func supervise(dir, action string, background bool) error {
	self, err := os.Executable()
	if err != nil {
		return err
	}
	args := []string{"--guard", action}
	if background {
		args = append(args, "--background")
	}
	guard := exec.Command(self, args...)
	guard.Dir = dir
	guard.Stdout = os.Stdout
	guard.Stderr = os.Stderr
	isolateGuard(guard)
	pipe, err := guard.StdinPipe()
	if err != nil {
		return err
	}
	defer pipe.Close()
	signals := make(chan os.Signal, 2)
	signal.Notify(signals, os.Interrupt, syscall.SIGTERM, syscall.SIGHUP)
	defer signal.Stop(signals)
	if err = guard.Start(); err != nil {
		return err
	}
	done := make(chan error, 1)
	go func() { done <- guard.Wait() }()
	select {
	case err = <-done:
		return err
	case <-signals:
		pipe.Close()
		return <-done
	}
}

func guardRuntime(node, dir, action string, background bool) error {
	args := []string{filepath.Join(dir, action+".cjs")}
	if background {
		args = append(args, "--background")
	}
	cmd := exec.Command(node, args...)
	cmd.Dir = dir
	cmd.Stdout = os.Stdout
	cmd.Stderr = os.Stderr
	cmd.Env = append(os.Environ(), "RC_SUPERVISED=1")
	if err := isolateRuntime(cmd); err != nil {
		return err
	}
	pipe, err := cmd.StdinPipe()
	if err != nil {
		return err
	}
	defer pipe.Close()
	if err = cmd.Start(); err != nil {
		return err
	}
	pid := cmd.Process.Pid
	markerPath := filepath.Join(dir, action+".running")
	defer func() {
		cleanupGroup(pid)
		if b, e := os.ReadFile(markerPath); e == nil && string(b) == strconv.Itoa(pid) {
			os.Remove(markerPath)
		}
	}()
	parentGone := make(chan struct{})
	go func() { io.Copy(io.Discard, os.Stdin); close(parentGone) }()
	done := make(chan error, 1)
	go func() { done <- cmd.Wait() }()
	select {
	case err = <-done:
		return err
	case <-parentGone:
		pipe.Close()
		select {
		case <-done:
			return nil
		case <-time.After(6 * time.Second):
			if err = cmd.Process.Kill(); err != nil && !errors.Is(err, os.ErrProcessDone) {
				return err
			}
			<-done
			return nil
		}
	}
}
