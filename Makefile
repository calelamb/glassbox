PREFIX ?= $(HOME)/.local
VERSION ?= 0.1.0

.PHONY: build viewer test test-browser install release

build: viewer
	mkdir -p bin
	CGO_ENABLED=0 go build -trimpath -ldflags="-s -w -X main.version=$(VERSION)" -o bin/glassbox ./cmd/glassbox

viewer:
	npm --prefix viewer ci
	npm --prefix viewer run build
	rm -rf web/assets/assets
	cp -r viewer/dist/. web/assets/

test:
	go test -race ./...
	npm --prefix viewer ci
	npm --prefix viewer test
	python3 -B -m unittest discover -s demos
	python3 -B -m unittest discover -s integrations/tests -p 'test_*.py'
	node --test integrations/tests/selection.test.js

test-browser:
	npm --prefix viewer run test:browser

install: build
	install -d "$(DESTDIR)$(PREFIX)/bin"
	install -m 755 bin/glassbox "$(DESTDIR)$(PREFIX)/bin/glassbox"

release: build
	./scripts/release.sh "$(VERSION)"
