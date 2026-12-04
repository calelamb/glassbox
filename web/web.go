// Package web serves the bundled graphical companion.
package web

import (
	"embed"
	"io/fs"
	"net/http"
	"os"
)

//go:embed assets
var bundled embed.FS

func Handler(assets string) http.Handler {
	if assets != "" {
		return http.FileServer(http.Dir(assets))
	}
	files, _ := fs.Sub(bundled, "assets")
	if _, err := fs.Stat(files, "index.html"); os.IsNotExist(err) {
		return nil
	}
	return http.FileServer(http.FS(files))
}
