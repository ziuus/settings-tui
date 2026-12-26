<div align="center">

# ⚙️ Settings TUI (`settings-tui`)

### The Missing Native Control Center for Linux Power Users

[![CI](https://github.com/ziuus/settings-tui/actions/workflows/ci.yml/badge.svg)](https://github.com/ziuus/settings-tui/actions/workflows/ci.yml)
[![GitHub stars](https://img.shields.io/github/stars/ziuus/settings-tui.svg?style=flat&color=yellow)](https://github.com/ziuus/settings-tui/stargazers)
[![AUR version](https://img.shields.io/aur/version/settings-tui-bin?color=1793d1&logo=arch-linux&logoColor=white)](https://aur.archlinux.org/packages/settings-tui-bin)
[![Crates.io](https://img.shields.io/crates/v/settings-tui.svg?style=flat&color=fc8c34)](https://crates.io/crates/settings-tui)
[![Crates.io Downloads](https://img.shields.io/crates/d/settings-tui.svg?style=flat&color=fc8c34)](https://crates.io/crates/settings-tui)
[![npm downloads](https://img.shields.io/npm/dt/settings-tui.svg?style=flat&color=CB3837)](https://www.npmjs.com/package/settings-tui)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE-MIT)
[![Rust](https://img.shields.io/badge/Rust-1.75+-dea584.svg)](https://www.rust-lang.org)
[![Platform: Linux](https://img.shields.io/badge/Platform-Linux-orange.svg)]()

<br/>

![Settings TUI](assets/screenshot.png)

<br/>

**Stop juggling 10 different command-line utilities.**  
`settings-tui` brings the full functionality and polish of modern graphical control centers (GNOME Settings, KDE System Settings) straight to your terminal. Control your network, audio, displays, power, Bluetooth, systemd units, and desktop themes through a unified, keyboard-driven interface.

[Quick Start](#-quick-start) • [Why settings-tui?](#-why-settings-tui) • [Features](#-subsystem-breakdown) • [Keybindings](#-keyboard-navigation) • [Contributing](CONTRIBUTING.md)

</div>

> Building this in the open — if it saves you time, a star helps others find it.
> Found a bug, or have an idea? [Open an issue](https://github.com/ziuus/settings-tui/issues).
> New here? Start with a [good first issue](https://github.com/ziuus/settings-tui/issues?q=is%3Aissue+is%3Aopen+label%3A%22good+first+issue%22).
> New subsystem coverage and distro bug reports welcome.

---

## 🪶 Hyper-Lightweight Performance

`settings-tui` is engineered specifically for minimalists, tiling window manager users, and performance purists who refuse to install heavy GUI toolkits just to change a setting.

* **Near 0% Resource Footprint**: Idles at essentially 0% CPU and consumes single-digit Megabytes of RAM.
* **Zero Background Daemons**: `settings-tui` only runs when you open it. It does not spawn background processes, run node runtimes, or leak memory.
* **<9 MB Binary**: Compiles down to a tiny, statically linked executable (when stripped) with zero dynamic dependencies on heavy frameworks like GTK, Qt, or Electron.
* **Instant Sub-15ms Boot**: Launches instantly and immediately populates real-time system data using asynchronous Linux APIs (D-Bus, sysfs).

---

## ⚡ Why settings-tui?

| Pain Point with Existing Setup | With `settings-tui` |
|---|---|
| Memorizing syntax for `nmcli`, `bluetoothctl`, `wpctl`, `brightnessctl`, `hyprctl`, and `systemctl` | **One unified TUI** covering all system settings |
| Heavy Electron apps or GNOME/KDE control centers requiring 500MB+ dependencies on minimal window managers | **Pure Rust binary**, sub-15ms startup, **near 0% idle CPU & RAM usage**, zero desktop environment lock-in |
| Shell scripts that blindly run commands and assume they worked | **Transactional engine** (`READ -> MUTATE -> READBACK -> VERIFY`) ensuring state changes actually succeeded |
| Clunky network connection prompts popping up outside your terminal | **Interactive masked password dialogs**, Wi-Fi frequency & security inspection built-in |
| Hidden or broken features failing silently on different distros | **Transparent Capability Matrix** with honest badges (`[~]`, `[*]`, `[R]`) so you know what is supported |

---

## 🚀 Quick Start
 
### 1. Cargo (Crates.io)
```bash
# Fast prebuilt binary install:
cargo binstall settings-tui

# Or compile from source:
cargo install settings-tui
```

### 2. Arch Linux (AUR)
```bash
# Using yay:
yay -S settings-tui-bin

# Or using paru:
paru -S settings-tui-bin
```

### 3. Instant Run via npx (Zero Install)
On Linux, the npm launcher recognizes native x64 and ARM64 executable headers and prefers a matching bundled or installed `settings-tui` binary. If neither is available, it attempts a local Cargo build. Automatic GitHub release recovery is currently limited to Linux x64 with a detectable GNU libc runtime, because the published artifact targets `x86_64-unknown-linux-gnu`. It requires the exact release's published `.sha256` file and a matching archive SHA-256 before extraction. Missing or invalid checksums, unsupported recovery runtimes, and mismatched binaries fail closed. A checksum from the same GitHub release is an integrity check, not an independent signature or a guarantee of runtime compatibility. If Linux rejects a matching executable before starting it (missing interpreter/`ENOENT` or exec-format rejection/`ENOEXEC`), the launcher tries the next candidate or native build. It preserves an actual child exit or permission error rather than rerunning a potentially state-changing command. Other platforms/architectures need a compatible native build.
```bash
npx settings-tui
```

### 4. Install Globally via npm
When npm runs the install script, it verifies a package-local executable by running only its exact-version command, not the settings interface. A working bundled binary skips Cargo. If needed, installation tries a locked native Cargo build and then the supported checksum-verified recovery path; if no package-local executable reports the matching version, npm installation fails rather than leaving a misleading success. Existing system installations do not satisfy npm’s install check. If lifecycle scripts are deliberately disabled, npm cannot perform this installation check; the normal runtime fallback remains available.

```bash
npm install -g settings-tui

# Launch anytime:
settings-tui
# Or simply:
settings
```

### 5. Homebrew (Linux)
```bash
brew install ziuus/tap/settings-tui
```

### 6. Build & Install from Source
```bash
git clone https://github.com/ziuus/settings-tui.git
cd settings-tui
cargo build --release
sudo make install
```

---

## 🧩 Subsystem Breakdown

### 🌐 Network & Connections
* **Real-time Wi-Fi Scanner**: Live discovery of access points with signal quality bars (`[████] 84%`), frequency band detection (`5 GHz` vs `2.4 GHz`), and security tags (`WPA2/WPA3`, `WEP`, `Open`).
* **Interactive Password Modal**: Built-in credential prompt for secured networks with masked entry (`••••••••`), `Tab` show/hide toggle, and `Esc` cancel.
* **Active Connection Card**: Live network interface device, local IPv4, default gateway, and nameserver DNS addresses parsed from `/etc/resolv.conf`.
* **Profile Management**: Instant connect for open/saved networks, disconnect for active connections, and `Backspace`/`Delete` confirmation to forget saved Wi-Fi profiles.

### 🔋 Power & Battery Telemetry
* **Live Energy Analytics**: Visual charge meter with real-time battery level percentage.
* **Deep Hardware Metrics**: Power draw in Watts (`5.79 W`), factory design Wh vs full capacity Wh, cycle count, terminal voltage, and cell model identity.
* **Power Profiles**: Live switching between `performance`, `balanced`, and `power-saver` via `power-profiles-daemon`.
* **Time Estimates**: Calculated time-to-full during AC charging and time-to-empty while discharging.

### 🔊 Sound & Streams
* **PipeWire & WirePlumber Integration**: Fast output sinks and input sources discovery with default device selection.
* **Volume Sliders**: Granular volume controls (`0–100%`) with mute toggling via `Space`.
* **Per-Application Mixing**: Monitor and adjust audio volume individually for running applications playing or recording audio.

### 🖥️ Display & Backlight
* **Monitor Management**: Enumerates active monitors and primary display detection under Hyprland / Wayland.
* **Resolution & Refresh Rate**: Select and apply supported screen resolutions and refresh rates with display scale preservation.
* **Backlight Slider**: Seamless screen brightness adjustment via `brightnessctl` and sysfs fallback.

### 📱 Bluetooth
* **BlueZ D-Bus Engine**: Live adapter power toggle (`[ ON ]` / `[ OFF ]`).
* **Device Operations**: Connect, disconnect, and forget peripherals with confirmation modals.

### ⚙️ Services & System
* **systemd Management**: Inspect active/substate unit statuses and safely toggle units with Polkit elevation support.
* **Host & Disk Telemetry**: Kernel release, OS distro, hostname, chassis type, memory utilization (RAM used/total), and visual storage partition bars.
* **Network Time (NTP)**: Live toggleable network time synchronization via `systemd-timedated`.
* **Protected Power Actions**: Suspend, Hibernate, Reboot, and Power Off with explicit safety confirmation dialogs.

### 🎨 Appearance & Applications
* **Theme Switching**: Dark / Light color scheme toggle via XDG Desktop Portal / gsettings.
* **App Launcher**: Parses standard system and user `.desktop` entries and Flatpak installations with category filtering and background execution.

---

## ⌨️ Keyboard Navigation

Designed from the ground up for keyboard power users. Supports standard arrows and Vim navigation (`hjkl`):

| Key | Context | Action |
|---|---|---|
| `↑` / `k`, `↓` / `j` | Any | Navigate list items or sidebar categories |
| `←` / `h` | Content | Return focus to sidebar categories |
| `→` / `l` / `Enter` | Sidebar | Enter content view for the selected category |
| `Enter` | Content | Activate setting / connect / confirm / launch |
| `Space` | Content | Toggle switches / mute audio device |
| `+` / `-` or `>` / `<` | Content | Increase / decrease volume, brightness, or cycle power profiles |
| `Backspace` / `Del` | Content | Forget saved Wi-Fi profile or paired Bluetooth device |
| `/` | Any | Open global fuzzy search across all categories |
| `Tab` | Password Dialog | Toggle password visibility (show / hide plaintext) |
| `Esc` | Modal / Search | Dismiss dialog or exit search mode |
| `q` | Top-level | Clean exit (terminal state completely restored) |

---

## 🔍 Global Search

Press `/` from anywhere to initiate global search. Type keywords like `wifi`, `volume`, `brightness`, `dark`, `ntp`, `power`, or `reboot` and hit `Enter` to navigate directly to that exact setting:

```
⚙ Settings  / bright█
  Screen Brightness            Display      Display > Screen Brightness
  Keyboard Backlight           Display      Display > Backlight
```

---

## 🛠️ CLI Options & Diagnostics

```
settings-tui [OPTIONS]

Options:
  -s, --section <NAME>   Jump directly to category (Network, Bluetooth, Sound, Power, Display, Appearance, Applications, Services, System)
  -q, --search <QUERY>   Launch directly with search query active
  -d, --diagnose         Output the Linux compatibility and capability matrix and exit
  -c, --config <FILE>    Custom path to config [default: ~/.config/settings-tui/config.json]
  -h, --help             Print help information
  -V, --version          Print version information
```

### Self-Diagnostics
Run `settings-tui --diagnose` to view your system's native capability matrix:
```bash
$ settings-tui --diagnose
Checking Linux platform and backend capabilities...

  Desktop:       Hyprland
  Session Type:  wayland
  Compositor:    Hyprland
  Init System:   systemd
  Network:       Wi-Fi scanning and connection supported (VPN/DNS unmanaged)
  Bluetooth:     Power toggle and device connect/forget supported (PIN pairing unmanaged)
  Power:         Mutable (Full)
  Sound:         Mutable (Full)
  Display:       Resolution and refresh rate mutable via hyprctl (scaling read-only)
  Appearance:    Color scheme toggle supported (font and icon themes read-only)
  Services:      Service state mutations require Polkit elevation
  System:        Power actions require active logind session / Polkit
```

---

## 🤝 Contributing & Community Roadmap

The npm launcher has isolated regression tests covering native binary selection, npm shim avoidance, subprocess failures, architecture selection, published checksum verification and staged archive extraction. Run `node --test tests/launcher.test.js tests/installer.test.js` from the repository; launcher tests use fake executable headers and stub commands, and installer tests exercise actual offline npm lifecycle operations with harmless compiled ELF fixtures, without launching settings or downloading files.

Contributions of all sizes are welcome! Please check out [CONTRIBUTING.md](CONTRIBUTING.md) for local dev setup, coding standards, and testing guidelines.

Looking for a place to start? We actively welcome PRs for:
* **Compositor Backends**: Sway/wlroots output management (`wlr-output-management-unstable-v1`), KDE Wayland, GNOME Mutter IPC.
* **Init Systems**: OpenRC / runit support for the Services page alongside systemd.
* **Network & VPN**: WireGuard quick-toggle support, `iwd` alternative backend for NetworkManager.
* **Audio & Profiles**: Bluetooth audio codec switching (LDAC, aptX) via WirePlumber.
* **Packaging**: Distro packages (AUR, Nixpkgs, Alpine APKBUILD, Debian/Ubuntu PPA).

For autonomous AI coding assistants, see [AGENTS.md](AGENTS.md) for architectural invariants, state patterns, and guidelines.

---

## 🧩 Ecosystem & Companion Tools

* **[orbit-tui](https://github.com/ziuus/orbit-tui)** — Extensible terminal workspace and system telemetry dashboard written in Rust (CPU, RAM, GPU, network, audio visualizer).

---

## 📄 License

This project is licensed under the [MIT License](LICENSE-MIT).
