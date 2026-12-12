# Changelog

All notable changes to ModelVault are listed here.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses [semantic versioning](https://semver.org/).

## [Unreleased]

### Added
- Server version for self-hosting (homelab, Raspberry Pi): the same app in a browser, with accounts for several people.
  Shared library, orders, clients, filaments and stock; personal appearance, language, pricing, quote and invoice details,
  slicers and notifications. Live updates between people, merging of simultaneous edits, upload by drag and drop,
  slicer links, browser notifications. Docker image for amd64 and arm64 on GitHub Container Registry.
- Filament locations: name your own storage levels (e.g. Cabinet → Shelf unit → Slot, or Dresser → Drawer), set where each spool lies, search the stock by location, and see where to take the filament from in quotes and the model panel.
- Batches: many pieces on one plate, with summed filament, time and cost, a bed capacity check, a one-click split and a 3D layout preview.
- Builds for Linux (AppImage, .deb) and macOS (Apple Silicon and Intel) next to Windows.
- Contributing guide, issue and pull request templates, branch strategy.

### Changed
- The main process logic moved to a shared core (`core/backend.js`) used by both the desktop app and the server.
- On Linux and macOS, file-manager and trash wording follows the system (Finder, Trash…).
- Update check on macOS, `.deb` and portable versions: ModelVault tells you about a new version and opens the download page.

## [1.0.0] – unreleased

First version: model library, 3D preview, multicolour files, pricing, orders, clients, filament stock, print queue,
calendar and notifications, printer library with build volume and AMS, PDF quotes, backups, PL/EN/DE.
