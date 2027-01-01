# Changelog

All notable changes to Work Tracker are documented in this file.

## [2.7.6] - 2026-12-29

### Fixed
- **Per-Instance Multi-Day Task Tracking (`chainId`)**: Fixed `Billed so far` / `Reported so far` on **On Hold** cards and cumulative `limitMins` caps summing older historical sessions from previous weeks/months that happened to share the same `Project: Task` name. Each multi-day task instance now carries its own unique `chainId` across `Hold`, `Resume`, `Continue`, and `Report So Far & Hold`.

## [2.7.5] - 2026-12-28

### Improved (Windows Server Thin Client)
- **Default Windows Startup Registration & Repair (`WorkTracker-ServerClient`)**: `Setup-ServerClient.bat` now includes a checked-by-default **Start automatically with Windows (Silent System Tray)** option creating a clean Startup-folder `.lnk` shortcut (visible by name and icon in Windows Task Manager / Startup managers instead of `wscript.exe`), alongside `Fix-ServerClient-Shortcut.bat` for 1-click Startup & Start Menu registration without re-entering your server URL.
- **Protected `%APPDATA%\WorkTrackerClient` Config & Reachability Check**: Automatically migrates and stores `config.json` and the isolated app-window profile in `%APPDATA%\WorkTrackerClient` (safe across client folder updates/deletions), plus adds **Check Server Connection** and **Open Client Config Folder** to the tray menu.

## [2.7.4] - 2026-12-28

### Fixed
- **Windows 11 24H2 Instant Tray Launch (`TcpClient` Health Check & Explicit Window Visibility)**: Replaced `Invoke-RestMethod` health polling in `windows/tray.ps1` (which could fail silently when the legacy IE parsing engine is absent on Windows 11 24H2, preventing `Open-AppWindow` from firing) with a pure `.NET` `TcpClient` socket check, added `-WindowStyle Normal` when launching Edge/Chrome `--app` windows from a hidden tray host, and added multi-path Node detection (`node\node.exe`, `runtime\node\node.exe`, or system `node.exe`).

## [2.7.3] - 2026-12-28

### Fixed & Improved
- **Self-Elevating Start Menu Cleaner & Repair Tool (`Fix-WorkTracker-Shortcut.bat`)**: Added a 1-click repair utility (and built-in `setup.ps1` handling) that removes stubborn Admin/ACL-locked or All-Users (`%ProgramData%`) Start Menu shortcuts from older versions via UAC elevation (`takeown` + universal SID `icacls`), prevents setup from aborting if an antivirus shield holds a lock on a legacy `.lnk`, and configures silent Windows Startup auto-launch automatically.

## [2.7.2] - 2026-12-26

### Added
- **Protected Windows `%APPDATA%\WorkTracker` Storage + Auto-Migration**: Windows Desktop builds now automatically store and migrate `db.json`, `config.json`, custom wallpapers, and daily backups into `%APPDATA%\WorkTracker` outside the application folder—preventing accidental data loss if a user deletes the app folder during an update (with optional `portable.mode` file override for USB drives, and unchanged `./db.json` behavior on Linux/Docker).
- **1-Click Local Snapshot Browser & Storage Status (`Settings → Backup & Security`)**: View live database and backup paths with 1-click Copy, see external storage protection status, and browse, download, or restore recent automatic snapshots (plain `.json` or encrypted `.wtbak`) directly inside the UI.
- **Tray Data Folder Shortcut & Background Server Watchdog**: Added **Open Data & Backups Folder** to the Windows System Tray menu, a 15-second health watchdog that revives `node.exe` if terminated unexpectedly, and clean Windows logoff/shutdown flushing.

### Improved
- **Crash-Proof `fsync` Writes & Self-Healing Corruption Recovery**: Database writes now flush physically via `fsyncSync` with Windows AV/indexer lock retry, maintain a rolling `db.json.bak` shadow copy, quarantine damaged files (`db.corrupt-*.json`) instead of overwriting with an empty state, and automatically recover from `db.json.bak` or the newest snapshot after hard power cuts.
- **Intraday Auto-Backup Refresh**: Daily automatic snapshots (`db_backup_YYYY-MM-DD`) now refresh every 15 minutes of active edits rather than capturing only the first save of the day.

## [2.7.1] - 2026-12-26

### Fixed
- **Antivirus False-Positive Fix (Eliminated `.vbs` Launchers)**: Removed `launch-tray.vbs`, `Open-WorkTracker.vbs`, and `launch-client.vbs` completely in favor of transparent `.bat` + PowerShell launchers (`Start-WorkTracker.bat`, `windows/launch.ps1`, `windows-client/Start-ServerClient.bat`) and native minimized Start Menu `.lnk` shortcuts—preventing Bitdefender and strict AV suites from heuristically quarantining VBScript wrappers.
- **Registry-Free Windows Auto-Start**: Replaced `HKCU\Software\Microsoft\Windows\CurrentVersion\Run` registry writes with standard user Startup-folder `.lnk` shortcuts (visible in Windows Task Manager → Startup Apps) and automatic cleanup of legacy `wscript.exe` autorun entries.
- **Portable Node & Browser Path Resolution**: Fixed path escaping for `node\node.exe` and Brave Browser detection in `windows/tray.ps1` and `windows-client/client-tray.ps1`, plus added automatic in-place server/tray restart during `Setup-WorkTracker.bat` upgrades.

## [2.7.0] - 2026-12-26

### Added
- **Multi-Day Task Deadlines & Cumulative Caps**: Added multi-day deadline presets (`+1d`, `+2d`, `+3d`, `+5d`, `+7d`), an exact **Due Date & Time** picker, multi-day countdown display (`4d 18h left`), and cumulative multi-day task time caps (up to `100h` across sessions).
- **Daily Checkpoint Reporting (`Report So Far & Hold`)**: Report today's worked hours on a multi-day task in one click (automatically copying newly reported minutes to clipboard) while keeping the task pinned in **On Hold** at `00:00` with its multi-day deadline, Task ID/notes, rate, and time cap intact for tomorrow.
- **Edit-Safe Session Separation**: Daily checkpoints are saved as independent locked `Reported` records while subsequent days start fresh `00:00` unreported sessions—so editing or trimming new work never corrupts previously reported hours.

### Fixed
- **Same-Day Continue on Reported Tasks**: Clicking **Continue (`▶`)** on an already-reported session from earlier today now starts a fresh `00:00` unreported session (carrying over notes, rate, and deadline) instead of merging into and un-reporting the submitted record.

## [2.6.0] - 2026-12-26

### Added
- **Smart Idle / AFK Trim**: Detects when you return to the app after prolonged inactivity while a timer is running (configurable threshold, default `25m`, `0 = Off`) and offers a one-click idle-time trim with Undo.
- **`Up Next` Quick Task Queue**: Plan upcoming tasks per workspace with optional hourly rate and relative deadline (`+1h` to `+4h`) and launch the next task in a single click.
- **Printable Client Invoice & Timesheet Generator**: Filter by project and period (`Pending / Un-billed`, `This Month`, `Last Month`, `This Week`, or `All`), preview hours and totals, copy as Markdown, or print / save directly as a clean PDF.
- **Saved Named Custom Presets**: Save your exact combination of theme, blurred wallpaper, density, and UI visibility toggles under custom preset names in **Settings → General**.
- **Per-Project Hour & Budget Caps**: Set an optional hour or USD budget cap on any project header (`🎯`) to display a live usage pill and progress bar with 80% warning and 100% over-cap highlights.

## [2.5.0] - 2026-12-26

### Improved & Fixed
- **Streamlined Single-Row Top Stats Bar**: Removed the redundant `Copy List`, `Table`, and `Dashboard` button cluster from the top bar and switched the stats strip to a full-width responsive row (`Today`, `Unreported`/`Un-billed`, `On Hold`, `Streak`) so cards never wrap awkwardly onto an orphaned second row.
- **`Today Only` Filter vs. `Week` / `Month` Views**: Switching to **Week** or **Month** view now automatically clears `Today Only` filtering so past weeks and months always display their full logged sessions.
- **Interactive Day Drill-Down in `Week` & `Month` Views**: Click any active day bar in **Week** or **Month** view to expand the exact tasks and durations worked on that day.
- **Glass & Label Consistency**: Restored the search bar magnifying-glass icon above frosted inputs, unified frosted-glass styling across `Week`, `Month`, and empty-state cards, and synced custom status labels (e.g. `Billed` / `Un-billed`) across filters, section dividers, and task chips.

## [2.4.0] - 2026-12-26

### Added
- **Midnight Glass Theme & Blurred Scenic Wallpapers**: Added a frosted-glass **Midnight Glass** theme (`backdrop-filter` translucent panels with high-contrast legible typography) alongside built-in blurred atmospheric scenes (**Midnight Water**, **North Star Dunes**, **Abyssal Aurora**, or **None**), live **Blur (`px`)** and **Backdrop Dim (`%`)** sliders, and **1-Click Custom Wallpaper Upload** in **Settings → Appearance**.
- **Top Stats Bar `On Hold` Indicator**: Paused and parked tasks now appear directly in the top stats bar (`📌 On Hold` with accumulated time or live deadline warnings) and scroll/pulse to your On-Hold tray when clicked.

### Improved & Fixed
- **Cleaner Top Stats & Insights Typography**: Removed redundant parenthetical minute duplicates (e.g. `(421m)`) from `Today`, `Unreported`, `This Week`, and `Best Day` displays while keeping one-tap exact-minute clipboard copy.
- **Theme Toggle Persistence**: Clicking the header theme button now saves `themeBase` to the server so periodic refreshes never revert your chosen theme.
- **Workspace Timer Isolation**: Switching workspaces while a timer is active now automatically parks the running task onto that workspace's **On Hold** tray so timers never bleed across workspaces.
- **Dynamic Heatmap Week Start**: The 28-week Activity Heatmap and weekday labels now align dynamically to your **Week Starts On** setting (`Saturday`, `Sunday`, or `Monday`).
- **Light Theme & Accent Token Fixes**: Defined missing `--accent`, `--bg-elevated`, and `--text-main` CSS variables across all themes and restored committed appearance settings when closing Settings without saving.
- **Workspace-Aware CSV Export**: Added a `Workspace` column and active-workspace filtering to CSV exports.

## [2.3.0] - 2026-12-26

### Added
- **Smart Pause Flow & On-Hold Tasks (`📌 Hold Task & Switch`)**: Clicking **Pause** now reveals a one-click **Hold Task & Switch to Another** action that parks the current task (preserving its exact elapsed time, notes, rate, time cap, and live deadline) and frees the timer to start a different task.
- **On-Hold Multi-Tasking Tray**: Parked tasks stay visible inside the timer card with live wall-clock deadline countdowns, background 15-minute/overdue alerts, one-click **Swap / Resume**, direct **Complete & Log (`✓`)**, and **Discard with Undo**.
- **Persistent Task Deadlines**: Deadlines and time caps are now saved in `db.json` across logged sessions, automatically restored when clicking **Continue (`▶`)** or restarting an unreported task with an active deadline, and displayed as due-time badges on unreported sessions.

## [2.2.0] - 2026-12-25

### Added
- **Task Deadlines (Wall-Clock Cutoff)**: Set an optional real-time deadline for any task either **before pressing Start** or **while the timer is running** — using quick relative presets (`+30m`, `+1h`, `+2h`, `+3h`, `+4h`), custom duration (`Xh Ym`), or an exact clock time (`HH:MM`, automatically rolling to tomorrow if already past today).
- **Live Real-Clock Countdown & Alerts**: Counts down in real wall-clock time even while paused, with an amber 15-minute warning chime/notification and a red overdue alert banner when the deadline passes (without auto-stopping your work timer).

## [2.1.1] - 2026-12-18

### Fixed
- **Workspace Session Saving**: Fixed timed sessions, manual logs, split sessions, continued sessions, and merged sessions so they always save to the currently active workspace instead of falling back to the default `Work` workspace.
- **Workspace Switcher Dropdown Glitch**: Prevented periodic UI re-renders from rebuilding the `<select>` DOM while open, making workspace switching instant and stutter-free.
- **Instant Workspace Persistence**: Adding or removing a workspace in **Settings → General** now saves immediately without requiring a separate Save click.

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
