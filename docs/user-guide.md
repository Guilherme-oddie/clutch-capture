# User guide

Detailed setup, capture, audio, webcam, and highlight-library instructions. For downloads and a quick start, see the [README](../README.md).

## Getting started

Requires 64-bit Windows 10/11. Download the latest stable version from [GitHub Releases](https://github.com/Guilherme-oddie/clutch-capture/releases/latest).

- **Installer:** run the release's `ClutchCapture-Setup-X.Y.Z-x64.exe`. It installs for your Windows account, creates desktop/Start menu shortcuts, and does not launch the app automatically. The default directory is `%LOCALAPPDATA%\Programs\ClutchCapture` (or your configured per-user Programs directory). Administrator access is not required.
- **ZIP:** extract all of `ClutchCapture-X.Y.Z-win-x64.zip` into a stable folder and open `ClutchCapture.exe`. Keep the companion files together. Moving the folder after enabling Windows startup requires disabling and enabling that preference again from the new location.

Both distributions use the same Windows user settings and highlight library. The ZIP is a portable application directory; settings still use the Windows user profile. Uninstalling the installed app preserves those settings and saved highlights. Release assets include `SHA256SUMS.txt`, source commit information, and release notes. The app is not code-signed and does not install updates automatically.

## Manual capture for other games

1. Open the game and choose **Other games** on the **Capture** page.
2. Select the game window, or choose **Screen** and select which monitor to record. Click **Refresh** if the source is missing.
3. Click **Start capture**. Let the buffer fill to capture the full time before your play.
4. Click **Save highlight** or press `Ctrl+Shift+F8` to save an MP4 using your before and after durations. The library shows the window title for each clip.

**Start capture** fills the rolling replay buffer. Only marked highlights are saved as videos. **Other games** uses manual capture and manual highlights. To use automatic capture or game events, switch to **Dota 2** or **CS2**.

Video comes from the chosen source. The same video quality, webcam, microphone, and system audio settings apply. Screen mode records what appears on the selected monitor, including visible apps and notifications. Window mode is the default. With default system audio, the recorded mix includes sound from the whole PC. If the game window is missing or the video is black, keep the window open and try borderless windowed mode. Capture availability depends on the game and display mode.

## Quick capture test

With capture stopped, select the game window on **Capture** and click **Quick capture test**. Clutch Capture records for about 10 seconds using the selected video, webcam, microphone, and system audio settings. Click **Watch test clip** to review the picture and sound and see the output resolution, average video frame rate, and whether the video has an audio track.

Use **Cancel test** to discard a test in progress. A finished sample is temporary and stays outside the highlights library. The next test or app exit clears it. The reported frame rate is for the video file.

## Record a complete gameplay session

1. With capture stopped, select your source in **Overview** and click **Record gameplay**.
2. Use **Save highlight** or press `Ctrl+Shift+F8` to mark clips during the recording. Supported automatic highlights also work with an active game integration. Up to 12 highlights can be queued for export.
3. Click **Stop and save** when you finish. Open **Gameplays** under **Your Studio** to play the saved MP4, seek through it, or open its folder. Marked highlights appear in **My highlights** as they finish saving.

Gameplay recordings keep the selected video, audio, and webcam settings. The app writes the recording to disk as you play and exports marked highlights after you stop. Recordings are stored in **Videos → Clutch Capture Recordings**. An hour at the requested rates takes about 2.8 GB at 720p/60 or 5.5 GB at 1080p/60. Actual sizes depend on the encoder and content. The app stops the recording and tries to save the captured portion if the recordings drive runs low on space.

In **Gameplays**, click **Delete** on a recording or select several and click **Delete selected**. Confirm to move the selected recordings and their matching metadata to the Windows Recycle Bin.

## First-time setup

Follow these steps for Dota 2 and CS2 event-based highlights.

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

## Controller shortcut

During replay capture or a gameplay recording, hold **View / Select** and press **RT** on an XInput-compatible Windows controller to mark a highlight. The shortcut works with the game focused and Clutch Capture in the tray. Release either control before marking another clip.

## Background capture

In **Settings → Background capture**, two independent options are off by default:

- **Start with Windows** opens the packaged app in the tray when you sign in. Enabling it registers only the current Windows user. The source/development app does not change Windows startup.
- **Start capture automatically** watches for Dota 2 or Counter-Strike 2 and starts the matching game window using your saved video, audio, and webcam preferences. Choosing **Other games** suspends automatic starts until you return to a supported integration mode. Authenticated GSI setup is required for automatic multikill highlights.

Closing the dashboard with **X** keeps the app in the tray and lets active capture continue. Double-click its tray icon or choose **Open Clutch Capture** to restore it. The tray shows capture status, the automatic-start preference, **Pause and stop capture** / **Resume automatic capture**, and **Exit**. Exit stops capture and finalizes available highlights before quitting.

Stopping capture manually pauses automatic starts for the current game session, so it does not immediately start again. Resume explicitly, or close and reopen the game. Turning the automatic-start preference off prevents new starts; it does not stop a recording already in progress. An active capture keeps its current game. When both games are open, the selected game is preferred; if its window cannot be selected unambiguously, choose it manually. It never substitutes monitor capture for a missing game window.

Automatic discovery checks every 15 seconds while waiting for a game. When a search finds a suitable window, it starts capture immediately. Failed starts have bounded retries at least 15 seconds apart; repeated GSI packets do not accelerate discovery. During capture, window presence is checked every three seconds, and confirmed disappearance stops capture. Dashboard refresh and automatic discovery share simultaneous native queries; manual Refresh always requests current data after a completed query.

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

Audio-level analysis follows the same active-dashboard state. Hidden or inactive meters stop their timer and detach from the mix; computer/microphone recording and volume settings continue normally. Returning to the capture dashboard resumes the meters.

Under **Video quality → Save highlights**, choose:

- **During capture** (default): save videos while capture continues, with one paced export at a time.
- **After capture stops**: keep up to 12 marked highlights in the temporary buffer, without final conversion during play. Stop capture, close the game window, or use tray Exit to finalize the queued MP4 files sequentially. The interface shows pending work; allow saving to finish before ending the process. Closing X only hides the dashboard and does not finalize the queue.

Deferred exports preserve only the required highlight intervals and the recent replay buffer, rather than every intervening minute of a match. They still require additional temporary disk space, and a full queue rejects new marks until capture stops and pending jobs finish. Unexpected termination can lose pending highlights; recovery after a crash is not implemented. This option changes when clips become available, not their resolution, requested frame rate, encoder quality, or before/after settings. It does not eliminate the base cost of capturing and encoding the live video.

Choose **720p** and **30 FPS** under video quality to reduce recording load. Existing 1080p60 preferences are preserved. The compositor enforces the selected 720p/1080p ceiling if Windows provides a larger image, including recordings without a webcam. Smaller sources are not enlarged. This reduces unnecessary composition/encoding work but does not promise a particular increase in game FPS.

**Automatic** prefers MediaRecorder H.264/AAC in fragmented MP4 when available. FFmpeg copies those tracks into the buffer, avoiding a second continuous encode. Highlight export trims precisely with NVENC if a small real driver test succeeds, with x264 as the software fallback.

MIME support alone does not prove hardware acceleration. Additional Chromium diagnostics confirmed `H264Hw` on the tested RTX 5060 Ti system; other systems may choose a different path. **CPU compatibility** forces VP8 in MediaRecorder and x264 in FFmpeg. VP8/WebM is also the fallback if MP4/H.264 is unavailable.

The default **WebGL** compositor reuses game/camera textures. When available, `MediaStreamTrackProcessor` supplies frames directly; only the latest frame from each source is retained, and superseded frames are closed. Textures are updated and the canvas redrawn only when input changes. GPU work is limited to two pending draws, and camera sampling is restricted to its visible region.

Stopping releases devices, frames, compositor, and preview before finalizing clips, then destroys the capture renderer. Chromium/driver caches may outlive a session, so process memory need not return immediately to its initial level.

Full-pipeline comparisons reproduced the previous Canvas2D memory growth and observed stable WebGL memory in the controlled scenario. The final two-minute run alternated preview visibility and exported an NVENC highlight using a **synthetic WGC-captured window**, a physical C270, and real audio devices. These results do not measure foreground Dota FPS or certify long matches. See the measurements and limitations in [Validation](validation.md).

## Audio and echo

Choose your headset microphone explicitly under **MICROPHONE**. An explicit selection does not silently switch to another device. System/microphone volume controls and meters are independent; echo cancellation and noise reduction apply only to the microphone. The application does not audibly monitor the mixed output.

**SYSTEM AUDIO OUTPUT** selects the headset or another playback endpoint. WASAPI captures sound sent to that endpoint while the microphone keeps its separate processing path. The automatic Windows-default option uses Electron's loopback path. If a selected output disappears, the app reports the error and stops capture instead of changing devices.

System capture was checked with a HyperX output and audio present in the exported file. The user confirmed good camera/audio after version 0.4 in their environment. Subjective quality and echo still require listening under the actual routing/device configuration; these checks do not certify other setups.

## Automatic multikill highlights

Double → triple → ultra → rampage produces **one Rampage highlight**, with the default 20 seconds before and 10 seconds after the final tier. Dota waits up to 18 seconds without a new kill to finalize a lower tier; Rampage closes the sequence immediately. A kill after Rampage starts a fresh group, including uninterrupted hero-demo kills, without counting the preceding five again.

CS2 counts local-player kills in the same round, without a short multikill timer. While a highlight is still waiting, a higher tier updates that request. If a lower tier is already exporting or saved, a later valid higher tier creates another clip: a saved Double kill no longer blocks a Triple kill from the same round. Duplicate snapshots do not create duplicate clips. Briefly unavailable player data and the final round transition are handled without treating the next valid local counter as unrelated history.

Each follow-up uses the configured before/after window around the newer kill. Earlier kills may be outside that window if they were far apart. Stopping capture or losing integration finalizes pending sequences with available context. Manual marks remain independent, and only one export runs at a time.

## CS2 knife candidates

Clutch Capture can save **Possible knife kill** clips independently of Double/Triple/Ace highlights. If the integration panel reports **CS2 knife highlights unavailable**, choose **Repair configuration** and restart CS2. The repair enables the `player_weapons` field needed for the estimate.

The estimate requires exactly one new local kill and the same, uniquely active knife in consecutive trusted snapshots no more than six seconds apart. Missing weapon data, a weapon switch, spectator data, grouped kill updates, or an interrupted source do not produce a candidate. These conservative checks can miss real knife kills.

GSI weapon state identifies what you are holding, not what caused the kill. A grenade that kills while you hold the knife can still produce a candidate. The label remains **Possible knife kill**, and no image recognition or game-process access is used.

## Managing highlights

Click **Play** on a clip in Overview or **My highlights** to watch and seek through it inside Clutch Capture. Use **Previous clip** and **Next clip** to move through the list you opened. Use **Show in folder** to select the current file in Windows File Explorer. These controls are also available for saved gameplay recordings.

Click **Delete** on a card in Overview or **My highlights**. After confirmation, the MP4 and its metadata move to the Windows **Recycle Bin**. Canceling preserves the clip; a video deletion failure keeps its library entry.

To delete several clips, open **My highlights**, check the cards or choose **Select all**, then click **Delete selected (N)**. One confirmation lists the count. Files that cannot be deleted remain selected for another attempt; successful deletions are reported separately.

After deleting videos directly in the folder, click **Refresh library** in **My highlights**, or **Refresh** beside **Latest highlights** in Overview. The app rereads the folder, removes entries whose videos are missing, and loads valid clip pairs it finds. Refreshing does not delete files from disk.

## Limitations

- Dota multikills are inferred from kill-count increases in an 18-second window. This heuristic may differ from the game's official announcement.
- CS2 detects double/triple/4K/Ace from local-player kills in the current round.
- Other notable plays require the manual shortcut. Visual recognition and clutch-specific rules are not implemented.
- Capture requests up to 1080p60; Windows, the game, hardware, and load determine actual frames. NVENC is tested at runtime; dedicated AMF/Quick Sync selection is not implemented.
- The overlay appears on the primary monitor and uses Windows capture exclusion. Exclusive-fullscreen visibility and exclusion across every capture API are not certified.
- Minimized/exclusive-fullscreen game windows may freeze or turn black depending on the game and driver.
- GSI snapshots can group kills or miss transitions. Only valid local-player data generates events; late higher CS2 tiers may create an additional clip after an earlier tier is already processing or saved.
- Clips are shorter if the buffer has not warmed up or capture stops before the requested post-event period ends.

## Further reading

[Architecture](architecture.md) · [Validation](validation.md) · [Release process](releases.md) · [Changelog](../CHANGELOG.md) · [Roadmap](roadmap.md)
