# Clutch Capture

A Windows desktop app built with **JavaScript, Electron, and React**. Save Dota 2 and Counter-Strike 2 highlights as MP4 files with system audio, a microphone, and an optional webcam.

Clutch Capture keeps a rolling replay buffer, detects supported multikills through authenticated Game State Integration (GSI), and lets you mark a highlight with a global shortcut. Videos and settings stay on your computer.

## Getting started

Requires 64-bit Windows 10/11. Download version 1.0.0 from [GitHub Releases](https://github.com/Guilherme-oddie/clutch-capture/releases).

- **Installer:** run `ClutchCapture-Setup-1.0.0-x64.exe`. It installs for your Windows account, creates desktop/Start menu shortcuts, and does not launch the app automatically. The default directory is `%LOCALAPPDATA%\Programs\ClutchCapture` (or your configured per-user Programs directory). Administrator access is not required.
- **ZIP:** extract all of `ClutchCapture-1.0.0-win-x64.zip` into a stable folder and open `ClutchCapture.exe`. Keep the companion files together. Moving the folder after enabling Windows startup requires disabling and enabling that preference again from the new location.

Both distributions use the same Windows user settings and highlight library. The ZIP is a portable application directory; settings still use the Windows user profile. Uninstalling the installed app preserves those settings and saved highlights. Release assets include `SHA256SUMS.txt`, source commit information, and release notes. The app is not code-signed and does not install updates automatically.

To run from source, install Node.js 24 LTS or newer:

```powershell
npm install
npm run dev
```

To run the compiled interface:

```powershell
npm run build
npm start
```

`npm run dev:ui` opens only the browser preview. Recording, global shortcuts, and game integration require the Electron application.

## First-time setup

1. Select Dota 2 or CS2. In **Integration**, click **Check integration**. The app locates Steam libraries and the game executable, including installations on other drives. Use the executable picker if needed.
2. Click **Connect game** or **Repair configuration** to install only `gamestate_integration_clutch_capture.cfg`. **View configuration** also lets you export a copy manually:
   - Dota 2: `game/dota/cfg/gamestate_integration/`.
   - CS2: `game/csgo/cfg/`.
3. For Dota 2, add `-gamestateintegration` to the game's Steam launch options.
4. Restart the game and use **borderless windowed** mode. Under **GAME WINDOW**, click **Refresh**, select its window, and click **Start capture**.
5. **Automatic highlights active** requires recent authenticated game data, local-player kills, and active recording. Let the buffer accumulate context. Supported multikills then create highlights automatically; `Ctrl+Shift+F8` marks a play manually.

Installing through the panel writes the configuration into the verified game installation. Exporting saves a copy to a location you choose. Restart the game after installing or repairing it. The local endpoints are `127.0.0.1:27654` for Dota and `127.0.0.1:27655` for CS2. Configuration files contain a local authentication token; do not publish them.

If the window list is empty, check the selected game and keep its window open rather than minimized. Exclusive fullscreen can remove a window from the list when you switch to the app. Window enumeration does not capture thumbnails and reports its loading/empty state.

In CS2, choose **Settings → Video → Display Mode → Fullscreen Windowed**. Exclusive fullscreen may minimize the game when you switch to Clutch Capture. The list refreshes when the app regains focus; simultaneous focus/visibility events share one request. Enumeration pauses during capture, preparation, and camera tests. If authenticated CS2 data arrives without a capturable window, the panel explains the display-mode setting.

An installed executable and a capturable window are separate checks. Finding `cs2.exe` verifies the installation; its window must also be open. The integration panel distinguishes installed configuration, authenticated data, local kills, buffer readiness, and delivery of an automatic highlight. Manual clips and clips from previous sessions do not prove that automatic highlights work in the current session. Authentication failures, a full queue, and export errors are visible. Detection uses game-provided data without reading game memory or injecting code.

## Default settings

| Setting          | Default                                                                |
| ---------------- | ---------------------------------------------------------------------- |
| Video            | Selected game window only, up to 1920 × 1080, requested 60 FPS         |
| Audio            | Selectable system output and microphone, with separate volume controls |
| Microphone       | Echo cancellation/noise reduction on; automatic gain control off       |
| Webcam           | Smooth mode, up to 640 × 480/30 FPS, four corners and mirroring        |
| Highlight        | 20 seconds before and 10 seconds after the event                       |
| Format           | MP4 / H.264 / AAC                                                      |
| Encoder          | Automatic, with an explicit CPU compatibility mode                     |
| Manual highlight | `Ctrl+Shift+F8`                                                        |
| Toggle overlay   | `Ctrl+Shift+F9`                                                        |
| Destination      | Windows Videos folder → `Clutch Capture`                               |
| Windows startup  | Off                                                                    |
| Automatic starts | Off                                                                    |

The app accesses game video and audio when recording starts. The webcam opens only when starting a recording with it enabled or clicking **Test camera**. Video buffering uses rotating temporary files, cleaned up after a normal stop. Forced termination may leave temporary session files in the Windows temporary directory. Permanent files are the selected highlights and their JSON metadata.

## Background capture

In **Settings → Background capture**, two independent options are off by default:

- **Start with Windows** opens the packaged app in the tray when you sign in. Enabling it registers only the current Windows user. The source/development app does not change Windows startup.
- **Start capture automatically** watches for Dota 2 or Counter-Strike 2 and starts the matching game window using your saved video, audio, and webcam preferences. It does not enable disabled audio/camera devices. Authenticated GSI setup is still required for automatic multikill highlights.

Closing the dashboard with **X** keeps the app in the tray and lets active capture continue. Double-click its tray icon or choose **Open Clutch Capture** to restore it. The tray shows capture status, the automatic-start preference, **Pause and stop capture** / **Resume automatic capture**, and **Exit**. Exit stops capture and finalizes available highlights before quitting.

Stopping capture manually pauses automatic starts for the current game session, so it does not immediately start again. Resume explicitly, or close and reopen the game. Turning the automatic-start preference off prevents new starts; it does not stop a recording already in progress. An active capture keeps its current game. When both games are open, the selected game is preferred; if its window cannot be selected unambiguously, choose it manually. It never substitutes monitor capture for a missing game window.

## Webcam in highlights

1. Enable the webcam option and select a device, or use the Windows default.
2. Click **Test camera**. Closing the preview releases the device without recording.
3. Pick a corner, choose a size from 10–35% of the video width, and set mirroring.
4. Start capture. The main preview samples the composition recorded in the MP4.

**Smooth** requests up to 640 × 480/30 FPS; **HD** requests up to 1280 × 720/30 FPS. Both are cropped to 16:9 in the selected corner. The app displays the camera's reported dimensions/frame rate and the rate of frames actually received during capture.

Requesting 30 FPS does not guarantee that every device delivers it under every condition. Lighting and automatic exposure affected the C270, which delivered approximately 15–30 FPS in physical-device tests. The game video keeps the selected 30/60 FPS request.

Camera controls are locked during recording. Stop and restart capture to change position, size, or quality. Disconnecting the camera or an audio source ends capture while preserving available context. The webcam is off by default in new settings. Images are not uploaded to external services.

## Capture and performance

Recording runs in a separate capture process. The dashboard receives **720p JPEG previews at up to 12 FPS**, paused when its window loses focus, is minimized, or is hidden. Preview FPS does not change the recording's requested **30/60 FPS**. Camera input, game input, composition, and encoded output are distinct measurements.

Choose **720p** and **30 FPS** under video quality to reduce recording load. Existing 1080p60 preferences are preserved. The compositor enforces the selected 720p/1080p ceiling if Windows provides a larger image, including recordings without a webcam. Smaller sources are not enlarged. This reduces unnecessary composition/encoding work but does not promise a particular increase in game FPS.

**Automatic** prefers MediaRecorder H.264/AAC in fragmented MP4 when available. FFmpeg copies those tracks into the buffer, avoiding a second continuous encode. Highlight export trims precisely with NVENC if a small real driver test succeeds, with x264 as the software fallback.

MIME support alone does not prove hardware acceleration. Additional Chromium diagnostics confirmed `H264Hw` on the tested RTX 5060 Ti system; other systems may choose a different path. **CPU compatibility** forces VP8 in MediaRecorder and x264 in FFmpeg. VP8/WebM is also the fallback if MP4/H.264 is unavailable.

The default **WebGL** compositor reuses game/camera textures. When available, `MediaStreamTrackProcessor` supplies frames directly; only the latest frame from each source is retained, and superseded frames are closed. Textures are updated and the canvas redrawn only when input changes. GPU work is limited to two pending draws, and camera sampling is restricted to its visible region.

Stopping releases devices, frames, compositor, and preview before finalizing clips, then destroys the capture renderer. Chromium/driver caches may outlive a session, so process memory need not return immediately to its initial level.

Full-pipeline comparisons reproduced the previous Canvas2D memory growth and observed stable WebGL memory in the controlled scenario. The final two-minute run alternated preview visibility and exported an NVENC highlight using a **synthetic WGC-captured window**, a physical C270, and real audio devices. These results do not measure foreground Dota FPS or certify long matches. See the measurements and limitations in [Validation](docs/validation.md).

## Audio and echo

Choose your headset microphone explicitly under **MICROPHONE**. An explicit selection does not silently switch to another device. System/microphone volume controls and meters are independent; echo cancellation and noise reduction apply only to the microphone. The application does not audibly monitor the mixed output.

**SYSTEM AUDIO OUTPUT** selects the headset or another playback endpoint. WASAPI captures sound sent to that endpoint while the microphone keeps its separate processing path. The automatic Windows-default option uses Electron's loopback path. If a selected output disappears, the app reports the error and stops capture instead of changing devices.

System capture was checked with a HyperX output and audio present in the exported file. The user confirmed good camera/audio after version 0.4 in their environment. Subjective quality and echo still require listening under the actual routing/device configuration; these checks do not certify other setups.

## Automatic multikill highlights

Double → triple → ultra → rampage produces **one Rampage highlight**, with the default 20 seconds before and 10 seconds after the final tier. Dota waits up to 18 seconds without a new kill to finalize a lower tier; Rampage closes the sequence immediately. A kill after Rampage starts a fresh group, including uninterrupted hero-demo kills, without counting the preceding five again.

CS2 counts local-player kills in the same round, without a short multikill timer. While a highlight is still waiting, a higher tier updates that request. If a lower tier is already exporting or saved, a later valid higher tier creates another clip: a saved Double kill no longer blocks a Triple kill from the same round. Duplicate snapshots do not create duplicate clips. Briefly unavailable player data and the final round transition are handled without treating the next valid local counter as unrelated history.

Each follow-up uses the configured before/after window around the newer kill. Earlier kills may be outside that window if they were far apart. Stopping capture or losing integration finalizes pending sequences with available context. Manual marks remain independent, and only one export runs at a time.

## Managing highlights

Click **Delete** on a card in Overview or **My highlights**. After confirmation, the MP4 and its metadata move to the Windows **Recycle Bin**. Canceling preserves the clip; a video deletion failure keeps its library entry.

To delete several clips, open **My highlights**, check the cards or choose **Select all**, then click **Delete selected (N)**. One confirmation lists the count. Files that cannot be deleted remain selected for another attempt; successful deletions are reported separately.

After deleting videos directly in the folder, click **Refresh library** in **My highlights**, or **Refresh** beside **Latest highlights** in Overview. The app rereads the folder, removes entries whose videos are missing, and loads valid clip pairs it finds. Refreshing does not delete files from disk.

## Current release and limitations

Version **1.0.0** adds tray operation, opt-in Windows startup, opt-in game-window capture, a per-user installer, and a portable directory ZIP. Both new preferences default to off. It retains version 0.6.8's late CS2 multikill upgrades, including a final kill reported during the round transition and a higher tier arriving after an earlier clip starts exporting.

Recording quality/settings and version 0.6.7's paced exports are preserved. A 30-second clip may take roughly 15 seconds plus overhead to finish saving during capture. An export already running remains paced after Stop; later jobs and retries run unrestricted. The English interface, batch deletion/disk refresh, bounded resolution/UI work, and precise frame timestamps are retained. Background operation adds no claim of improved game FPS or lower capture load. See [Changelog](CHANGELOG.md) and [release notes](docs/releases/v1.0.0.md).

The dashboard sleeps while hidden/minimized and catches up when restored. Library/activity collections are sent only when changed; the overlay receives a small capture summary. Export decoding uses two threads and requests below-normal CPU priority. Temporary MP4 segments skip progressive-playback index relocation; final clips keep it.

- Dota multikills are inferred from kill-count increases in an 18-second window. This heuristic may differ from the game's official announcement.
- CS2 detects double/triple/4K/Ace from local-player kills in the current round.
- Other notable plays require the manual shortcut. Visual recognition and clutch-specific rules are not implemented.
- Capture requests up to 1080p60; Windows, the game, hardware, and load determine actual frames. NVENC is tested at runtime; dedicated AMF/Quick Sync selection is not implemented.
- The overlay appears on the primary monitor and uses Windows capture exclusion. Exclusive-fullscreen visibility and exclusion across every capture API are not certified.
- Minimized/exclusive-fullscreen game windows may freeze or turn black depending on the game and driver.
- GSI snapshots can group kills or miss transitions. Only valid local-player data generates events; late higher CS2 tiers may create an additional clip after an earlier tier is already processing or saved.
- Clips are shorter if the buffer has not warmed up or capture stops before the requested post-event period ends.

## Development

```powershell
npm run check
npm test
npm run test:desktop
npm run test:capture
npm run test:webcam
npm run test:worker
npm run test:background
npm run build
npm run pack:win
npm run dist:win
```

`pack:win` creates the Windows executable directory at `release/win-unpacked`. `dist:win` also builds the x64 NSIS installer and ZIP. Dependencies and native binaries remain pinned by `package-lock.json`; packaging leaves Audify's native module/DLLs and FFmpeg outside ASAR and skips native rebuilding. See the [release process](docs/releases.md) for publication and source/checksum verification.

The historical Canvas2D benchmark uses fully synthetic sources:

```powershell
node scripts/profile-capture.mjs --variant=current --seconds=60 --sample=10
```

It does not measure the default WebGL compositor or the complete application. Private committed memory and working set are reported separately; adding working sets double-counts shared pages and does not measure exclusive physical RAM. The benchmark opens no physical camera/microphone, captures no game, and excludes FFmpeg.

The `node:test` suite covers event detection, authenticated GSI, capture-host lifecycle, bounded/disposed frames, library reconciliation/deletion, and real FFmpeg with synthetic video. Encoder tests cover fragmented MP4/AAC, copy buffering, precise cuts, variable cadence, multikill consolidation, and software fallback. NVENC tests use the available driver; software tests work without an NVIDIA GPU.

`test:desktop` checks Electron startup and IPC. `test:capture` records only an app-owned synthetic window, without audio, and validates its MP4. `test:webcam` composes synthetic game/camera/audio sources, exports an MP4, and checks pixels, mirroring, and movement while minimized. `test:worker` exercises the separate capture process and real UI/IPC, including library actions with isolated fixtures and a fake Recycle Bin. Tests use separate temporary data and do not open physical input devices.

`test:background` exercises tray and background lifecycle in a hidden Electron instance using synthetic sources and isolated settings. It does not register a real Windows login entry or open physical audio/video devices. Windows CI runs it before a release can be published; it does not replace real gameplay or installation testing.

See [Architecture](docs/architecture.md), [Validation](docs/validation.md), and [Roadmap](docs/roadmap.md).

## Technical references

- [Electron desktop capture](https://www.electronjs.org/docs/latest/api/desktop-capturer)
- [Loopback audio and capture authorization](https://www.electronjs.org/docs/latest/api/session#sessetdisplaymediarequesthandlerhandler-opts)
- [Overlay content protection](https://www.electronjs.org/docs/latest/api/browser-window#winsetcontentprotectionenable)
- [FFmpeg segmentation](https://ffmpeg.org/ffmpeg-formats.html#segment_002c-stream_005fsegment_002c-ssegment)
- [Counter-Strike GSI format](https://developer.valvesoftware.com/wiki/Counter-Strike:_Global_Offensive_Game_State_Integration)
- [Dota 2 GSI](https://github.com/antonpup/Dota2GSI) and [CS2 GSI](https://github.com/antonpup/CounterStrike2GSI)

Application code remains JavaScript/JSX. Media processing uses the FFmpeg executable distributed by `ffmpeg-static`.
