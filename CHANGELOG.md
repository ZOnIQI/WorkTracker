# Changelog

All notable changes to Work Tracker are documented in this file.

## [2.1.0] - 2026-12-18

### Added
- **Multi-Workspace Profiles**: Separate freelance, study, and side-project logs inside one `db.json` file. Stays completely hidden until you add a second workspace in **Settings → General**.
- **One-Click Workflow Presets**: Quickly configure the UI for **Freelancer**, **Platform / AI Work**, or **Focus & Study**, with full manual override of every toggle.
- **Custom Themes & Appearance**: Added **Midnight Slate** theme alongside Dark, OLED Black, and Light, plus 6 accent color swatches, a custom Hex color picker, and **Comfortable / Compact** UI density.
- **Flexible Timer & Workflow Options**: Hide/show earnings & rates (`Focus & Study`), customize the status badge label (`Reported` / `Billed` / `Submitted`), toggle Pomodoro alert chime sound, and choose your week start day (`Saturday`, `Sunday`, or `Monday`).

## [2.0.0] - 2026-12-18

### Added
- **AES-256-GCM + `scrypt` Encrypted Backups (`.wtbak`)** with manual export/import and optional automatic encrypted daily backups.
- **Global Dual-Currency Support**: Default USD billing with live FX conversion for 12 local currencies.
- **4-Tab Settings UI** (`General`, `Currency`, `Layout`, `Backup & Security`) and 100% English interface.
- **Windows Desktop Portable Edition** (auto-downloads portable Node.js LTS, System Tray, standalone app window, optional LAN phone access) and **Ultra-Light Windows Server Client** (< 50 KB).
- **Docker & Linux PM2 Deployment** (`Dockerfile`, `docker-compose.yml`, `server/install-server.sh`) with safe v1 `db.json` migration.
