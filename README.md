# Clutch Capture

Save **Dota 2 and Counter-Strike 2 highlights** on Windows, automatically or with a shortcut. Capture stays local and includes the game window, system audio, microphone, and an optional webcam.

## Features

- Automatic multikill and **Possible knife kill** highlights through authenticated Game State Integration (GSI).
- Replay buffer with **20 seconds before and 10 seconds after** each event by default.
- MP4 / H.264 clips, up to 1080p with a requested 30/60 FPS.
- Separate audio controls, webcam placement, and a recording-status overlay.
- Tray operation, optional Windows startup, and automatic capture when a game opens.
- Optional highlight export after capture stops, reducing concurrent conversion during play.
- Batch deletion to the Recycle Bin and library refresh after manual file removal.

## Install

Requires **64-bit Windows 10/11**. [Download the latest release](https://github.com/Guilherme-oddie/clutch-capture/releases/latest).

- **Installer:** installs for your Windows account and creates desktop/Start menu shortcuts.
- **ZIP:** extract the entire archive to a stable folder and run `ClutchCapture.exe`.

The app is unsigned and updates are manual. Uninstalling preserves settings and saved highlights. [Installation details and checksums](docs/releases.md).

## Quick start

1. Open Clutch Capture and select **Dota 2** or **CS2**.
2. In **Integration**, use **Check integration**, then **Connect game** or **Repair configuration**.
3. For **Dota 2**, add `-gamestateintegration` to its Steam launch options.
4. Restart the game in **borderless windowed** mode; in CS2, select **Fullscreen Windowed**.
5. Refresh **GAME WINDOW**, select the game, and click **Start capture**. Let the buffer fill before expecting the full replay length.

Automatic highlights require configured GSI and active capture. CS2 counts kills within the same round, including late higher tiers; Dota groups multikills within its detection window. Other plays can be saved manually. Only the selected game window is captured.

After upgrading from **1.0.0**, repair the CS2 integration and restart the game to enable [knife-kill estimates](docs/user-guide.md#cs2-knife-candidates).

## Background capture

In **Settings → Background capture**, enable either or both options, which are **off by default**:

- **Start with Windows:** opens the installed app in the tray when you sign in.
- **Start capture automatically:** records a supported game window using your saved preferences. Clutch Capture must already be running.

Closing **X** keeps the app in the tray. Manual **Stop** pauses automatic starts until you resume or close/reopen the game. Turning automatic starts off leaves a current recording running; use **Pause and stop capture** to stop it. Tray **Exit** finalizes available highlights and quits.

While waiting, automatic discovery checks every 15 seconds. Under **Video quality → Save highlights**, **During capture** remains the default. **After capture stops** queues up to 12 highlights; stop capture to save the videos. The queue uses temporary disk space and rejects new marks while full. See [capture and performance](docs/user-guide.md#capture-and-performance).

## Shortcuts and files

| Action             | Shortcut        |
| ------------------ | --------------- |
| Save a highlight   | `Ctrl+Shift+F8` |
| Toggle the overlay | `Ctrl+Shift+F9` |

Highlights are saved in your Windows **Videos → Clutch Capture** folder. The webcam is off by default. Actual video FPS depends on the game, devices, and system load.

## Development

Built with JavaScript/JSX, Electron, React, and FFmpeg. Requires Node.js 24 LTS or newer.

```powershell
npm ci
npm run dev
```

Checks and packaging:

```powershell
npm run check
npm test
npm run build
npm run dist:win
```

## Documentation

[User guide](docs/user-guide.md) · [Architecture](docs/architecture.md) · [Validation](docs/validation.md) · [Release process](docs/releases.md) · [Changelog](CHANGELOG.md) · [Roadmap](docs/roadmap.md)
