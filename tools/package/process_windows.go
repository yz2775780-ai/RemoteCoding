package main

import (
	"os/exec"
	"syscall"
	"unsafe"
)

func isolateGuard(cmd *exec.Cmd) {
	cmd.SysProcAttr = &syscall.SysProcAttr{CreationFlags: syscall.CREATE_NEW_PROCESS_GROUP, HideWindow: true}
}

// Put the guardian itself into a new non-inheritable kill-on-close job
// before spawning Node. Every descendant is assigned at process creation.
// The last handle closes when the guardian exits, even after TerminateProcess.
func isolateRuntime(cmd *exec.Cmd) error {
	kernel := syscall.NewLazyDLL("kernel32.dll")
	job, _, err := kernel.NewProc("CreateJobObjectW").Call(0, 0)
	if job == 0 {
		return err
	}
	// JOBOBJECT_EXTENDED_LIMIT_INFORMATION for supported 64-bit Windows targets.
	var limits struct {
		Times   [2]int64
		Flags   uint32
		Padding uint32
		Rest    [15]uint64
	}
	limits.Flags = 0x2000 // JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
	ok, _, err := kernel.NewProc("SetInformationJobObject").Call(job, 9, uintptr(unsafe.Pointer(&limits)), unsafe.Sizeof(limits))
	if ok == 0 {
		return err
	}
	self, err := syscall.GetCurrentProcess()
	if err != nil {
		return err
	}
	ok, _, err = kernel.NewProc("AssignProcessToJobObject").Call(job, uintptr(self))
	if ok == 0 {
		return err
	}
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true}
	return nil
}
func cleanupGroup(pid int) {}
