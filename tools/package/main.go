// User-scoped installer. The program directory is separate from user state.
package main

import (
	"bytes"
	"compress/gzip"
	"crypto/sha256"
	"embed"
	"fmt"
	"io"
	"io/fs"
	"log"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"syscall"
)

//go:embed payload
var assets embed.FS

const marker = ".installed-by-remotecoding"

//go:embed node.sha256
var nodeDigest string

func verifyRuntime(path string) {
	info, err := os.Lstat(path)
	check(err)
	if !info.Mode().IsRegular() {
		log.Fatal("Invalid runtime file")
	}
	f, err := os.Open(path)
	check(err)
	defer f.Close()
	hash := sha256.New()
	_, err = io.Copy(hash, f)
	check(err)
	if fmt.Sprintf("%x", hash.Sum(nil)) != nodeDigest {
		log.Fatal("Bundled runtime integrity check failed")
	}
}

func check(err error) {
	if err != nil {
		log.Fatal(err)
	}
}
func current(path string) bool {
	st, err := os.Lstat(path)
	if os.IsNotExist(err) {
		return false
	}
	check(err)
	if !st.IsDir() {
		log.Fatal("Unsupported installation directory")
	}
	data, err := os.ReadFile(filepath.Join(path, marker))
	if err != nil || !strings.HasPrefix(string(data), "RemoteCoding-Free/") {
		log.Fatal("Unmanaged installation directory")
	}
	return true
}

func install(base, dir string) {
	hash := sha256.New()
	check(fs.WalkDir(assets, "payload", func(name string, entry fs.DirEntry, err error) error {
		if err != nil || entry.IsDir() {
			return err
		}
		data, err := assets.ReadFile(name)
		if err != nil {
			return err
		}
		fmt.Fprintf(hash, "%s:%x", name, sha256.Sum256(data))
		return nil
	}))
	id := fmt.Sprintf("RemoteCoding-Free/%x", hash.Sum(nil))
	if current(dir) {
		data, err := os.ReadFile(filepath.Join(dir, marker))
		check(err)
		if string(data) != id {
			log.Fatal("Stop the previous version and run uninstall before upgrading. Settings will be retained.")
		}
		fmt.Println("Already installed")
		return
	}
	stage, err := os.MkdirTemp(base, ".install-")
	check(err)
	err = fs.WalkDir(assets, "payload", func(name string, entry fs.DirEntry, err error) error {
		if err != nil || entry.IsDir() {
			return err
		}
		data, err := assets.ReadFile(name)
		if err != nil {
			return err
		}
		r, err := gzip.NewReader(bytes.NewReader(data))
		if err != nil {
			return err
		}
		defer r.Close()
		content, err := io.ReadAll(r)
		if err != nil {
			return err
		}
		path := filepath.Join(stage, filepath.FromSlash(strings.TrimSuffix(strings.TrimPrefix(name, "payload/"), ".gz")))
		if err = os.MkdirAll(filepath.Dir(path), 0700); err != nil {
			return err
		}
		mode := os.FileMode(0600)
		if strings.HasPrefix(name, "payload/runtime/") {
			mode = 0700
		}
		return os.WriteFile(path, content, mode)
	})
	if err == nil {
		var self string
		self, err = os.Executable()
		if err == nil {
			var data []byte
			data, err = os.ReadFile(self)
			if err == nil {
				name := "RemoteCoding"
				if runtime.GOOS == "windows" {
					name += ".exe"
				}
				err = os.WriteFile(filepath.Join(stage, name), data, 0700)
			}
		}
	}
	if err == nil {
		err = os.WriteFile(filepath.Join(stage, marker), []byte(id), 0600)
	}
	if err == nil {
		err = os.Rename(stage, dir)
	}
	if err != nil {
		os.RemoveAll(stage)
		check(err)
	}
	fmt.Println("RemoteCoding installed. Run start to open your local workspace.")
}

func main() {
	log.SetFlags(0)
	action := "start"
	if len(os.Args) > 1 {
		action = os.Args[1]
	}
	background := os.Args[len(os.Args)-1] == "--background"
	guardian := action == "--guard" && len(os.Args) >= 3
	if guardian {
		action = os.Args[2]
		if action != "workbench" && action != "relay" && action != "web" {
			log.Fatal("Invalid service")
		}
	} else {
		if action == "--background" {
			action = "start"
		}
		switch action {
		case "install", "uninstall", "start", "web", "relay":
		default:
			fmt.Println("RemoteCoding: install | start | web | relay | uninstall")
			return
		}
	}
	home, err := os.UserHomeDir()
	check(err)
	base := filepath.Join(home, ".rc-free")
	dir := filepath.Join(base, "app")
	check(os.MkdirAll(base, 0700))
	info, err := os.Lstat(base)
	check(err)
	if !info.IsDir() {
		log.Fatal("Invalid user directory")
	}
	if action == "uninstall" {
		for _, arg := range []string{"workbench", "web", "relay"} {
			data, err := os.ReadFile(filepath.Join(dir, arg+".running"))
			if err == nil {
				pid, err := strconv.Atoi(string(data))
				check(err)
				if pid <= 0 {
					log.Fatal("Invalid PID")
				}
				proc, err := os.FindProcess(pid)
				if err == nil && (runtime.GOOS == "windows" || proc.Signal(syscall.Signal(0)) == nil) {
					log.Fatal("Stop all services before uninstalling")
				}
			} else if !os.IsNotExist(err) {
				check(err)
			}
		}
		config, err := os.UserConfigDir()
		check(err)
		for _, login := range []string{filepath.Join(home, "Library/LaunchAgents/org.remotecoding.free.plist"), filepath.Join(config, "autostart/org.remotecoding.free.desktop"), filepath.Join(config, "Microsoft/Windows/Start Menu/Programs/Startup/RemoteCoding-Free.lnk")} {
			if _, err := os.Lstat(login); err == nil {
				log.Fatal("Disable login startup in the admin panel before uninstalling")
			}
		}
		if current(dir) {
			check(os.RemoveAll(dir))
		}
		fmt.Println("Removed application files. User settings and device trust retained.")
		return
	}
	if !guardian {
		install(base, dir)
		if action != "install" {
			if action == "start" {
				action = "workbench"
			}
			check(supervise(dir, action, background))
			return
		}
	}
	runtimeDir := filepath.Join(dir, "runtime")
	node := filepath.Join(runtimeDir, "node")
	if runtime.GOOS == "windows" {
		node += ".exe"
	}
	verifyRuntime(node)
	if action == "install" {
		return
	}
	path := []string{runtimeDir, os.Getenv("PATH")}
	if runtime.GOOS != "windows" {
		path = append(path, filepath.Join(home, ".local/bin"), "/opt/homebrew/bin", "/usr/local/bin")
	}
	check(os.Setenv("PATH", strings.Join(path, string(os.PathListSeparator))))
	for _, k := range []string{"NODE_OPTIONS", "NODE_PATH", "NODE_COMPILE_CACHE"} {
		check(os.Unsetenv(k))
	}
	check(guardRuntime(node, dir, action, background))
}
