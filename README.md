<div align="center">

<img src="docs/logo.png" width="96" alt="ModelVault">

# ModelVault

**A desktop library manager for 3D printing models, with 3D preview, print pricing, orders and filament stock.**

[![Tests](https://github.com/K-Ptak/ModelVault/actions/workflows/ci.yml/badge.svg)](https://github.com/K-Ptak/ModelVault/actions/workflows/ci.yml)
![Version](https://img.shields.io/badge/version-1.0.0-f2a03d)
![Status](https://img.shields.io/badge/status-in%20development-6aa7ff)
[![License: MIT](https://img.shields.io/badge/license-MIT-5ec48a)](LICENSE)
![Platform](https://img.shields.io/badge/platform-Windows%20%C2%B7%20Linux%20%C2%B7%20macOS-0078d4)
![Languages](https://img.shields.io/badge/languages-EN%20%C2%B7%20PL%20%C2%B7%20DE-9b7bea)
![Electron](https://img.shields.io/badge/Electron-45-47848f?logo=electron&logoColor=white)
![three.js](https://img.shields.io/badge/three.js-r187-000000?logo=three.js&logoColor=white)

<img src="docs/screenshots/library.png" alt="Model library with a 3D preview and pricing for a multicolour model" width="100%">

</div>

---

ModelVault turns an ordinary folder of STL, 3MF and G-code files into an organised library.
You get a 3D preview, categories and tags, and a price for every print that covers filament,
electricity, printer wear and your own time. **Your files stay where they are.** Folders are categories,
so everything keeps working in File Explorer, and the app picks up changes as they happen.

> **Status:** version 1.0 is in active development and has not been released yet.

## Contents
- [Features](#features)
- [Screenshots](#screenshots)
- [Supported formats](#supported-formats)
- [How pricing works](#how-pricing-works)
- [Installation](#installation)
- [Server version (self-hosting)](#server-version-self-hosting)
- [How it works](#how-it-works)
- [Development](#development)
- [License](#license)

## Features

### 📁 Library
- **A folder is your library.** Subfolders are categories, and drag-and-drop moves the real files.
- **Tags, favourites and statuses** ("to print", "printed"), plus notes and a source link (Printables, MakerWorld, Thingiverse).
- **Collections:** virtual groups such as "Christmas gifts" that don't move any files.
- **Search** by name, path, tags and notes, with a format filter and sorting.
- **Duplicate detection:** finds files with identical content, even when their names differ.
- **"To sort" inbox:** new models from your Downloads folder land in the library, and ZIP archives are extracted automatically.

### 🧊 3D preview
- **Live preview** with orbit controls, a print bed grid, wireframe mode and G-code toolpaths.
- **Thumbnails:** embedded by the slicer, taken from an image next to the model, or rendered. You can set the camera angle or use a photo of the finished print.
- **Multicolour models:** reads filament assignments and painting from 3MF files (Bambu Studio, OrcaSlicer, PrusaSlicer) and T0…Tn tools from G-code. Each colour is shown separately.
- **Multiple plates in one file:** detects plates in Bambu Studio / MakerWorld exports, previews a single plate and shows each plate's dimensions.
- **Build volume check:** pick your printers from a built-in library of 34 models (Bambu Lab, Prusa, Creality, Elegoo, Anycubic, Qidi, Voron…) or enter the bed size yourself. Models that don't fit any of your printers get a ⤢ badge, plates are checked one by one, a 90° rotation on the bed is taken into account, and the 3D preview draws the build volume outline.
- **AMS and other multi-material systems:** mark whether a printer has an AMS, AMS lite, AMS 2 Pro, AMS HT, Prusa MMU3, Prusa XL tool heads, Creality CFS, Anycubic ACE Pro, QIDI Box or another system, including several units (e.g. P1S with 2× AMS = 8 slots). Models with more colours than your printers can change automatically get a warning, and typical purge and colour-change values are filled in for pricing.
- **Damaged files are handled gracefully:** empty, truncated or corrupted STL / 3MF / OBJ / PLY / G-code files get a ! badge and a clear explanation (e.g. "contains 58 of 5,184 triangles — interrupted download?") instead of breaking the app.

### 💰 Pricing
- **The full cost of a print:** filament, electricity (including warm-up energy), printer depreciation and servicing, your time, a buffer for failed prints, margin and price rounding.
- **Slicer data:** grams and time from G-code (PrusaSlicer, OrcaSlicer, Bambu Studio, Cura) and from sliced 3MF files, per filament and including purge. Without slicer data, an estimate is made from the model's volume.
- **Several spools per model:** one spool per colour, matched automatically to the colours in the file. Colour changes, purge and change time are estimated.
- **Order quotes** combining many models and manual items, with CSV export and a copyable summary.
- **Batches – many pieces on one plate:** set e.g. 30 pieces per plate and ModelVault sums filament, time and cost (handling and warm-up are counted once per plate, so a batch is cheaper than separate prints) and works out how many pieces fit on your printer's bed with a configurable spacing. If you ask for more than fits (e.g. 40 when only 32 fit), you get a red warning with the number of plates needed and a one-click split into equal prints. The 3D preview shows the layout on the bed, with the overflow on a red second plate.

### 📦 Orders, clients and stock
- **Order history:** numbering, statuses (quoted → printing → delivered), the price agreed with the client, and notes.
- **Client list** with order count, revenue and profit for each client.
- **PDF quote:** a document with thumbnails, materials and item prices, ready to send to a client.
- **Print queue:** a schedule of orders with estimated finish times based on your number of printers and working hours, plus a Gantt chart and deadline tracking.
- **Statistics:** revenue, cost and profit over 12 months, profit by category, and filament usage.
- **Calendar:** order due dates, scheduled prints and estimated print finish times from the queue in a month view with a 14-day agenda. Click a day to schedule a print (optionally linked to an order, models and a printer), drag entries to reschedule.
- **Notifications:** system notifications before and on the due date, daily reminders for overdue orders, a warning when the queue says an order won't make its due date, and reminders for scheduled prints. A bell in the toolbar lists what needs attention. ModelVault can keep running in the system tray and start with Windows so reminders arrive even when the window is closed.
- **Filament stock:** spool levels, the value of filament in stock, low-spool warnings, and automatic deduction of usage that you can undo.

### ⚙️ Convenience
- **First-run wizard:** set up your folder, slicer, printers (with AMS), prices and margin, with an example quote that updates live.
- **Slicer integration:** detects installed slicers and opens a model in your chosen one with a single click. Only slicers you actually have are shown.
- **Backups:** an automatic daily backup, plus export and import of settings, orders, clients and library metadata.
  If the settings or library metadata file gets corrupted, ModelVault restores it from the latest backup and keeps the damaged copy instead of overwriting it.
- **Languages:** English, Polish and German. The language is picked from your system and can be changed in the wizard or in Settings → Appearance.

## Screenshots

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/quote.png" alt="Order quote"><p align="center"><sub><b>Order quote</b>: many models, many spools, stock warnings</sub></p></td>
    <td width="50%"><img src="docs/screenshots/plates.png" alt="Multiple plates in one file"><p align="center"><sub><b>Multiple plates and build volume</b>: each plate is priced and checked against your printers</sub></p></td>
  </tr>
  <tr>
    <td><img src="docs/screenshots/orders.png" alt="Orders and statistics"><p align="center"><sub><b>Orders and statistics</b>: revenue, cost, profit</sub></p></td>
    <td><img src="docs/screenshots/stock.png" alt="Filament stock"><p align="center"><sub><b>Filament stock</b>: spool levels and usage history</sub></p></td>
  </tr>
  <tr>
    <td colspan="2"><img src="docs/screenshots/calendar.png" alt="Calendar"><p align="center"><sub><b>Calendar and notifications</b>: due dates, scheduled prints, queue estimates</sub></p></td>
  </tr>
  <tr>
    <td><img src="docs/screenshots/queue.png" alt="Print queue"><p align="center"><sub><b>Print queue</b>: schedule and deadlines</sub></p></td>
    <td><img src="docs/screenshots/wizard.png" alt="Setup wizard"><p align="center"><sub><b>Setup wizard</b>: the example quote updates live</sub></p></td>
  </tr>
</table>

<details>
<summary><b>Sample PDF quote</b></summary>
<br>
<img src="docs/screenshots/offer.png" alt="PDF quote" width="520">
</details>

## Supported formats

| Format | 3D preview | Colours | Plates | Pricing data |
|---|:---:|:---:|:---:|---|
| **3MF** (Bambu Studio, OrcaSlicer) | ✅ | ✅ parts, painting | ✅ from the file | grams per filament and time (sliced project) |
| **3MF** (PrusaSlicer) | ✅ | ✅ parts, MMU painting | | estimate |
| **3MF** (core, e.g. Fusion 360) | ✅ | ✅ materials | ✅ detected | estimate |
| **G-code** | ✅ toolpaths | ✅ tools T0…Tn | | grams per filament, time, colour changes |
| **STL** | ✅ | | ✅ detected | estimate from volume |
| **OBJ** | ✅ | ✅ materials (`usemtl`) | ✅ detected | estimate from volume |
| **PLY** | ✅ | ✅ vertex colours | | estimate from volume |
| STEP, SCAD, F3D, BLEND, AMF, GLB… | — | | | listed, with tags and notes |

## How pricing works

| Component | Formula |
|---|---|
| Filament | grams ÷ 1000 × price per kg (separately for each spool) |
| Electricity | (print time × printer power + number of prints × warm-up energy) × price per kWh |
| Printer | print time × (printer price ÷ lifetime + servicing per hour) |
| Your time | (number of prints × time per print + time per order) × hourly rate |
| Buffer | (filament + electricity + printer) × failed-print percentage |
| **Cost** | sum of the above |
| **Client price** | cost × (1 + margin), optionally rounded up |

Each plate in a multi-plate file counts as a separate print. Every parameter can be changed in Settings, and the currency is up to you.

## Installation

> The first release is being prepared. Once it is published, packages will appear under
> [Releases](https://github.com/K-Ptak/ModelVault/releases). Until then you can run the app from source (see [Development](#development)).

| System | File | Updates |
|---|---|---|
| **Windows** | `ModelVault-Setup-x.y.z.exe` – installer | automatic |
| | `ModelVault-x.y.z-win-x64.zip` – portable, no installation | notification + download page |
| **Linux** | `ModelVault-x.y.z-linux-x86_64.AppImage` – runs on any distribution (`chmod +x`, then start it) | automatic |
| | `ModelVault-x.y.z-linux-amd64.deb` – Ubuntu, Debian, Mint (`sudo apt install ./ModelVault-….deb`) | notification + download page |
| **macOS** | `ModelVault-x.y.z-mac-arm64.dmg` – Apple Silicon (M1–M4) | notification + download page |
| | `ModelVault-x.y.z-mac-x64.dmg` – Intel | notification + download page |

**Unsigned builds.** ModelVault is a free hobby project and is not signed with paid certificates:
- *Windows* may show a SmartScreen warning – click **More info → Run anyway**.
- *macOS* blocks apps from unidentified developers – right-click the app → **Open**, or run
  `xattr -cr /Applications/ModelVault.app` in Terminal once.

## Server version (self-hosting)

ModelVault can also run as a server – for example on a homelab or a Raspberry Pi – and be used from a browser
at `http://<server-ip>:8080`. It is the same app with the same features, plus accounts for several people.

**Accounts.** Nothing is visible without signing in. The first visit creates the first account; more people are added
in *Settings → Accounts*. Every account has full access. Shared by everyone: the library, orders, clients, filaments,
stock, printers, calendar and print queue. Personal to each account: appearance, language, pricing (rate, margin…),
the details printed on quotes and invoices, slicers and notifications. Changes made by others show up live, and two
people editing at the same time do not overwrite each other's orders or clients.

**Network security is up to you.** The server does not force VPN, IP allow-lists or HTTPS – control access with your
firewall, VPN or reverse proxy. HTTPS can be added with a reverse proxy or the `TLS_CERT` / `TLS_KEY` variables.

### Docker (recommended)

```yaml
# docker-compose.yml
services:
  modelvault:
    image: ghcr.io/k-ptak/modelvault:latest   # amd64 and arm64
    restart: unless-stopped
    ports: ["8080:8080"]
    volumes:
      - ./data:/data              # accounts, settings, orders, thumbnails, backups, trash
      - /srv/3d-models:/library   # your model folder
```

```bash
docker compose up -d
```

The full example with all options is in [`docker-compose.yml`](docker-compose.yml). `:latest` follows releases, `:edge` follows the `dev` branch.

### Without Docker

Node.js 20 or newer:

```bash
git clone https://github.com/K-Ptak/ModelVault.git && cd ModelVault
ELECTRON_SKIP_BINARY_DOWNLOAD=1 npm ci     # the server does not need Electron itself
MV_LIBRARY_ROOTS=/srv/3d-models MV_DATA=./data npm run server
```

### Settings (environment variables)

| Variable | Default | Meaning |
|---|---|---|
| `PORT` / `HOST` | `8080` / `0.0.0.0` | Address the server listens on |
| `MV_DATA` | `/data` (Docker), `./data` | Accounts, settings, thumbnails, backups, trash |
| `MV_LIBRARY_ROOTS` | `/library` | Folders the app may use as libraries, separated by `:` (the folder picker shows only these) |
| `MV_INBOX` | `$MV_DATA/inbox` | "Downloads" inbox: files put here are moved into the library |
| `MV_ADMIN_USER`, `MV_ADMIN_PASSWORD` | – | Create the first account on start instead of in the browser |
| `TLS_CERT`, `TLS_KEY` | – | Serve HTTPS directly (paths to PEM files) |
| `MV_MAX_UPLOAD_MB` | `1024` | Largest file that can be uploaded from the browser |

### Differences from the desktop app

- **Adding models:** drag files onto the window to upload them, or copy them into the library folder on the server.
- **Slicers:** "Open in Bambu Studio / OrcaSlicer / PrusaSlicer" hands the slicer a one-time download link to the file;
  other slicers – download the file.
- **PDF quotes** open the browser's print dialog – choose *Save as PDF*.
- **Notifications** come from the browser while ModelVault is open in a tab. Browsers allow them only over HTTPS or on `localhost`.
- **Deleting** moves items to `$MV_DATA/trash/<date>/` on the server.
- **Backups** contain the shared data and every account's preferences; accounts and passwords are not part of a backup.
- Forgotten password: another account can set a new one in *Settings → Accounts*.

## How it works

- **Your files are never converted.** The library is a folder on disk, and actions such as moving,
  renaming or deleting (to the Recycle Bin) work on the real files.
- **Library metadata** (tags, notes, statuses, collections, assigned spools) is stored in `.modelvault.json`
  in the library's root folder, so it travels with the library: to a USB stick, OneDrive or a NAS.
  If you move a file in File Explorer, its metadata is matched again by name and size.
- **App settings** (filaments, stock, clients, orders, printers) are stored in `%APPDATA%\ModelVault`,
  together with the daily backups.
- **ZIP archives** from the Downloads inbox are extracted with limits on total size and file count,
  and entries that try to escape the target folder are skipped.

<details>
<summary><b>Keyboard shortcuts</b></summary>

| Shortcut | Action |
|---|---|
| Click / Ctrl+click / Shift+click | select / add to selection / select range |
| Arrow keys | move around the grid |
| Double-click / Enter | open in the default slicer |
| F2 | rename |
| Del | move to the Recycle Bin |
| F | favourite |
| Ctrl+F | search |
| Ctrl+A | select all |
| Ctrl+, | settings |
| Right-click | context menu |

</details>

## Development

**Requirements:** Node.js 22+. Packages for a system are built on that system (CI builds all three).

```bash
git clone https://github.com/K-Ptak/ModelVault.git
cd ModelVault
npm install      # dependencies + copies the required three.js modules to renderer/vendor
npm start        # run the app
npm test         # tests: pricing, multicolour files, plates, damaged files, printers, calendar, translations
npm run dist     # build packages for the current system (dist/ folder); also dist:win / dist:linux / dist:mac
```

To run the tests against your own files: `MV_REAL_DIR=path/to/folder npm test`.

### Translations

UI text is written in Polish in the source and wrapped in `T('…')`. That Polish text is the key into
`renderer/locales/en.js` and `renderer/locales/de.js`. To add a language:
1. Copy `en.js` to a new file such as `fr.js` and translate the values. Keep `{0}`, `{1}`… placeholders.
2. Register it in `renderer/i18n.js` (`LANGS`, `DICTS`, `LOCALES`).

`npm test` fails if any key is missing or a placeholder doesn't match.

### Project structure

```
├── main.js               # desktop host: window, tray, updates, PDF (uses core/backend.js)
├── preload.js            # secure IPC bridge between the window and the main process
├── core/backend.js       # shared core: library, metadata, settings, backups, inbox, slicers
├── core/safe.js          # safe loading of data files, ZIP extraction limits
├── server/               # server version: HTTP API, accounts, per-user settings, login page
├── Dockerfile            # server image (amd64 + arm64)
├── renderer/
│   ├── index.html        # UI
│   ├── app.js            # UI logic: library, pricing, orders, stock, wizard
│   ├── web-api.js        # browser version of the app API (server version only)
│   ├── viewer.js         # 3D preview and thumbnails (three.js)
│   ├── mc.js             # multicolour parsers: 3MF, G-code toolpaths
│   ├── plates.js         # detection of multiple plates in one file
│   ├── pricing.js        # pricing and reading slicer data
│   ├── printers.js       # printer library, AMS systems, build volume check
│   ├── calendar.js       # calendar events and notification rules
│   ├── i18n.js           # language selection and translation helper
│   ├── locales/          # translations (en, de)
│   └── styles.css
├── test/                 # tests (node:test) and test files
├── scripts/vendor.js     # copies the required three.js modules
└── .github/              # CI and release workflows, issue/PR templates, Dependabot
```

### Branch strategy

| Branch | Purpose |
|---|---|
| `main` | released code only – every release is a tag `vX.Y.Z` on `main` |
| `dev` | integration branch – the next release is assembled here |
| `feature/…`, `fix/…` | short-lived branches off `dev`, merged back with a pull request |
| `hotfix/…` | urgent fixes for a released version, off `main`, merged into `main` and `dev` |

Commits follow [Conventional Commits](https://www.conventionalcommits.org/) (`feat:`, `fix:`, `docs:` …) and versions follow
[semantic versioning](https://semver.org/). Tests run on every push to `main` and `dev` and on every pull request;
both branches are protected. Details, translation rules and the pull request checklist are in **[CONTRIBUTING.md](CONTRIBUTING.md)**.

### CI/CD

| Workflow | Runs on | What it does |
|---|---|---|
| `ci.yml` | push to `main` / `dev`, pull requests | installs dependencies and runs all tests |
| `release.yml` | tag `v*` | tests → draft release → builds on Windows, Linux and macOS in parallel → publishes the release with generated notes once all builds succeed |
| `build.yml` | pull requests into `main`, manual run | test builds for all three systems without publishing; packages are downloadable as run artifacts |
| Dependabot | weekly | pull requests into `dev` with dependency updates |

### Releasing a new version
1. Merge `dev` into `main`, move the `Unreleased` entries in [CHANGELOG.md](CHANGELOG.md) under the new version and set `version` in `package.json`.
2. `git tag v1.0.0 && git push origin v1.0.0`
3. GitHub Actions does the rest (the tag must match the version in `package.json`). Installed copies of the app will offer the update.

### Built with
[Electron](https://www.electronjs.org/) · [three.js](https://threejs.org/) · [fflate](https://github.com/101arrowz/fflate) ·
[electron-builder](https://www.electron.build/) · [electron-updater](https://www.electron.build/auto-update)

## License

ModelVault is released under the [MIT](LICENSE) license. You may use, modify and distribute it,
including commercially, as long as you keep the copyright notice and the license text.

© 2026 K-Ptak
