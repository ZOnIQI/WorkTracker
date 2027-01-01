# Work Tracker v2.7

A fast, lightweight, self-hosted time & earnings tracker with Pomodoro support, live multi-currency conversion, **AES-256-GCM encrypted backups (`.wtbak`)**, and native-feel Windows System Tray launchers.

Runs with a **single dependency (`express`)**, stores everything in a clean local JSON database, and works either as a **Standalone Windows Desktop App** or a **Self-Hosted Server + Ultra-Light Windows Tray Client**.

---

<p align="center">
  <img src="screenshots/dashboard.png" alt="Work Tracker Dashboard" width="100%" />
</p>

<p align="center">
  <img src="screenshots/appearance.png" alt="Appearance &amp; Themes" width="48%" />
  <img src="screenshots/backup.png" alt="Encrypted Backups" width="48%" />
</p>
## Key Features

- **Live Timer, Pomodoro & Session Management**: Start, pause, resume, adjust, split, merge, rename, or manually add sessions with real-time Server-Sent Events (SSE) sync across desktop and phone.
- **Global Currency Support**: Default USD billing with optional live secondary currency conversion (`EGP`, `EUR`, `GBP`, `SAR`, `AED`, `CAD`, `AUD`, `INR`, `TRY`, `BRL`, `JPY`, `CHF`) and manual override.
- **Clean 4-Tab Settings UI**: Organized into **General**, **Currency**, **Layout** (including optional `Reported / Unreported` tracking toggle), and **Backup & Security**.
- **Bitwarden-Grade Encrypted Backups (`.wtbak`)**:
  - Uses Node.js native `crypto` (**AES-256-GCM** + **`scrypt`** key derivation, zero external dependencies).
  - Export or import encrypted `.wtbak` archives from the UI, or configure an automatic encrypted backup folder (`backupDir` + `backupPassword` or `WT_BACKUP_PASSWORD` env var).
  - Seamless 1-click import of legacy v1 `db.json` files with an automatic pre-restore safety snapshot.
- **Native-Feel Windows Experience**:
  - Dedicated standalone app window (Edge/Chrome `--app` mode with isolated profile) + custom icon + System Tray.
  - Closing the window leaves only the tiny tray icon running at near-zero CPU/RAM.
  - Optional **Start with Windows (Silent Tray)** and 1-click **Allow Phone on Wi-Fi (LAN)** toggle.

---

## Choose Your Setup

### Option 1: Standalone Windows Desktop App (No Server Needed)
Best if you want Work Tracker running locally on your PC with zero manual Node.js setup.

1. Download **`WorkTracker-Desktop-v2.7.5.zip`** and extract it to a permanent folder (e.g., `D:\Apps\WorkTracker`).
2. Double-click **`Start-WorkTracker.bat`** (or **`windows\Setup-WorkTracker.bat`**).
   - Automatically downloads portable Node.js LTS inside the app folder on first run (no system-wide install).
   - Installs `express` and creates a VBS-free **Work Tracker** Start Menu shortcut with a custom icon.
3. Launch **Work Tracker** anytime from the Start Menu or `Start-WorkTracker.bat`. Right-click the System Tray icon to enable **Start with Windows (Silent Tray)** or **Allow Phone on Wi-Fi (LAN)**.

> **Protected Data Storage & Easy Updates (v2.7.2+):** On Windows, Work Tracker automatically stores and migrates your live `db.json`, `config.json`, custom wallpaper, and `backups/` into **`%APPDATA%\WorkTracker`** (accessible anytime via right-click Tray → **Open Data & Backups Folder**). Even if you accidentally delete the application folder when updating, your data and backups remain 100% safe. *(Need a 100% self-contained USB stick folder instead? Create an empty `portable.mode` file next to `server.js`.)*

---

### Option 2: Self-Hosted Server + Ultra-Light Windows Client
Best if you already run a home server (Linux / Raspberry Pi / VPS) and want instant sync between your PC and phone.

#### A) Install or Upgrade on Linux (PM2)
```bash
git clone https://github.com/ZOnIQI/WorkTracker.git
cd WorkTracker
chmod +x server/install-server.sh
./server/install-server.sh ~/work-tracker
```
- Safely preserves your existing `db.json` and `config.json` and creates a timestamped pre-upgrade backup before updating.

#### B) Install with Docker
```bash
docker compose up -d
```
Set `WT_BACKUP_PASSWORD` in your environment or `.env` file to automatically encrypt scheduled/automatic backups into `./data/backups/*.wtbak`.

#### C) Connect from Windows with the Thin Tray Client (< 30 KB)
1. Download **`WorkTracker-ServerClient-v2.7.5.zip`** and extract it anywhere (e.g., `D:\Apps\WorkTracker-Client`).
2. Double-click **`Setup-ServerClient.bat`**, enter your server URL (e.g., `http://192.168.1.100:1234` or your Tailscale/domain URL), and click **Save & Connect**.
3. Zero Node.js, zero local server — opens your hosted Work Tracker in a dedicated app window with a System Tray icon and optional **Start with Windows (Silent Tray)**.

---

## Configuration (`config.json` or Environment Variables)

Environment variables override `config.json` values:

| Setting (`config.json`) | Env Var | Default | Description |
| --- | --- | --- | --- |
| `port` | `PORT` | `1234` | HTTP listening port |
| `host` | `HOST` | `127.0.0.1` (`0.0.0.0` if `lanAccess: true`) | Bind address |
| `lanAccess` | — | `false` | Bind to `0.0.0.0` so phones on the same Wi-Fi can connect |
| — | `WT_DATA_DIR` / `WT_DB_FILE` | `%APPDATA%\WorkTracker` (Win) / `./` (Linux) | Data folder or explicit JSON database path |
| `backupDir` | `WT_BACKUP_DIR` | `./backups` | Folder where automatic backups are saved |
| `backupPassword` | `WT_BACKUP_PASSWORD` | `""` | If set, automatic backups are AES-256-GCM encrypted (`.wtbak`) |

---

## Encrypted Backups & Migrating from v1

1. Open **Settings → Backup & Security**.
2. To **Export**: enter a strong passphrase (store it in Bitwarden or your password manager) and click **Download Encrypted Backup (`.wtbak`)**.
3. To **Import** (either a `.wtbak` file or a legacy v1 `db.json`): choose the file, enter the passphrase if encrypted, and click **Restore Backup**.
   - Work Tracker automatically saves a safety snapshot of your current database before restoring and migrates legacy v1 fields cleanly.

---

## Roadmap

- [x] Multi-Workspace profiles (separate freelance, study, and side-project logs inside one database) — *shipped in v2.1*
- [x] One-click Workflow Presets (Freelancer, Platform / AI Work, Focus & Study) — *shipped in v2.1*
- [x] Custom themes, accent color picker & UI density — *shipped in v2.1*
- [x] Saved named custom presets, printable client invoice/timesheet PDF, Up Next queue, Idle trim & project caps — *shipped in v2.6*

---

## Development Note

This project was built with AI assistance as a personal tool to replace heavier time trackers in my daily workflow. I've iterated on it, tested it extensively in daily use, and open-sourced it for free under the MIT license in case others find it useful. Bug reports, feedback, and PRs are always welcome.

---

## License

MIT — see [LICENSE](LICENSE).
