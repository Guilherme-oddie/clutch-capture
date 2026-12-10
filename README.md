# Clutch Capture

Save gameplay and replay clips from a selected game window on Windows. **Other games** also lets you explicitly select a screen. Mark highlights manually, or use automatic highlights in **Dota 2** and **Counter-Strike 2**. Capture stays local and includes system audio, microphone, and an optional webcam.

[Official website and downloads](https://clutch-capture.vercel.app)

## Features

- Automatic Dota 2 and CS2 multikills, plus CS2 **Possible knife kill** and **Possible Zeus kill** highlights through authenticated Game State Integration (GSI).
- Replay buffer with **20 seconds before and 10 seconds after** each event by default.
- Full gameplay recording with in-app playback and highlight marking during the session.
- A 10-second capture test and an in-app player for saved highlights.
- MP4 / H.264 clips, up to 1080p with a requested 30/60 FPS.
- Separate audio controls, webcam placement, and a recording-status overlay.
- Tray operation, optional Windows startup, and automatic capture for Dota 2 and CS2.
- Optional highlight export after capture stops, reducing concurrent conversion during play.
- Individual and batch deletion to the Recycle Bin in **My highlights** and **Gameplays**.

## Install

Requires **64-bit Windows 10/11**. [Download the latest release](https://github.com/Guilherme-oddie/clutch-capture/releases/latest).

- **Installer:** installs for your Windows account and creates desktop/Start menu shortcuts.
- **ZIP:** extract the entire archive to a stable folder and run `ClutchCapture.exe`.

The app is unsigned and updates are manual. Uninstalling preserves settings and saved highlights. [Installation details and checksums](docs/releases.md).

## Quick start

1. Open your game. In **Capture**, choose **Other games**, **Dota 2**, or **CS2**.
2. Select the game window. In **Other games**, choose **Screen** to select a monitor. Click **Refresh** if the source is missing.
3. Click **Start capture** and let the replay buffer fill.
4. Click **Save highlight** or press `Ctrl+Shift+F8` to save an MP4 from the buffer. Clips in **Other games** use the selected window title in the library.

Video comes from the selected source. **Other games** uses manual start and manual highlights. For automatic event highlights in **Dota 2** or **CS2**, set up GSI and start capture. [Integration setup](docs/user-guide.md#first-time-setup)

After upgrading from **1.0.0**, repair the CS2 integration and restart the game to enable [knife and Zeus highlights](docs/user-guide.md#cs2-knife-candidates).

## Background capture

In **Settings → Background capture**, enable either or both options, which are **off by default**:

- **Start with Windows:** opens the installed app in the tray when you sign in.
- **Start capture automatically:** starts recording when it finds a Dota 2 or CS2 window while Clutch Capture is running in one of those modes. Choosing **Other games** pauses automatic starts until you switch back.

Closing **X** keeps the app in the tray. Manual **Stop** pauses automatic starts until you resume or close/reopen the game. Turning automatic starts off leaves a current recording running; use **Pause and stop capture** to stop it. Tray **Exit** finalizes available highlights and quits.

While waiting, automatic discovery checks every 15 seconds. Under **Video quality → Save highlights**, **During capture** remains the default. **After capture stops** queues up to 12 highlights; stop capture to save the videos. The queue uses temporary disk space and rejects new marks while full. See [capture and performance](docs/user-guide.md#capture-and-performance).

## Shortcuts and files

| Action             | Shortcut        |
| ------------------ | --------------- |
| Save a highlight   | `Ctrl+Shift+F8` |
| Toggle the overlay | `Ctrl+Shift+F9` |

On Windows, hold **View / Select** and press **RT** on an XInput-compatible controller to mark a highlight during capture.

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
