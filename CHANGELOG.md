# Changelog

## 1.4.3

- Save standalone **Possible Zeus kill** highlights in CS2. The same kill can also contribute to a Double, Triple, 4K, or Ace in the round.
- If an older CS2 integration lacks weapon data, the warning now applies to both knife and Zeus highlights.

See [1.4.3 release notes](docs/releases/v1.4.3.md).

## 1.4.2

- Use **Previous clip** and **Next clip** to move through saved highlights and gameplay recordings inside the player.
- The CS2 integration panel warns when an older configuration lacks weapon data for **Possible knife kill** highlights. Choose **Repair configuration** and restart CS2 to enable it.

See [1.4.2 release notes](docs/releases/v1.4.2.md).

## 1.4.1

- Use **Next clip** to move through saved highlights or gameplay recordings without closing the player.
- Use **Show in folder** to select the current video in Windows File Explorer.

See [1.4.1 release notes](docs/releases/v1.4.1.md).

## 1.4.0

- Hold **View / Select** and press **RT** on an XInput-compatible Windows controller to mark a highlight during replay capture or full gameplay recording.
- Find the controller shortcut alongside the keyboard shortcut in **Settings → Shortcuts**.

See [1.4.0 release notes](docs/releases/v1.4.0.md).

## 1.3.0

- Choose a game window or explicitly select a monitor in **Other games**. Both sources support replay capture, full gameplay sessions, and the quick capture test.
- Find **Gameplays** directly after **Overview**. Move one recording or several selected recordings to the Recycle Bin from the app.
- Find playable recordings in the library when their metadata is missing.

See [1.3.0 release notes](docs/releases/v1.3.0.md).

## 1.2.0

- Record complete gameplay sessions from the selected window, with highlights marked during play and exported after capture stops.
- Review and seek through recordings and replay clips inside the app.
- Run a 10-second capture test with the current camera, audio, and video settings. The temporary result shows output resolution, video frame rate, and audio-track presence.

See [1.2.0 release notes](docs/releases/v1.2.0.md).

## 1.1.2

- Add **Other games** for manual capture from a selected game window. Save replay highlights with **Save highlight** or **Ctrl+Shift+F8** using your existing capture settings.
- Show the selected window title on new **Other games** clips in the library.
- Pause automatic starts in **Other games** and restore the saved preference when returning to **Dota 2** or **CS2**.

See [1.1.2 release notes](docs/releases/v1.1.2.md).

## 1.0.2

- Share concurrent dashboard/automatic window enumeration and check for games every 15 seconds while idle. Keep three-second recording-presence checks, manual pause semantics, and bounded startup retries.
- Suspend audio-meter analysis with the inactive dashboard while keeping the recorded audio mix connected.
- Add opt-in **After capture stops** highlight export. Queue up to 12 requests, retain their required source intervals, and finalize videos sequentially on stop. Live export remains the default.
- Release capture inputs and the worker independently of deferred conversion, while the main process waits for all queued exports before shutdown completes.

## 1.0.1

- Save standalone **Possible knife kill** CS2 highlights from a fresh local kill increase while the same knife is active in consecutive trusted GSI snapshots. This is an estimate, not confirmation of the killing weapon; delayed grenade damage can also match.
- Request CS2 weapon state through `player_weapons`. Existing integrations must be repaired and CS2 restarted to receive the new data. Multikill consolidation and recording quality are preserved.
- Replace the sidebar's Beta badge with the running application version and remove Desktop Beta from the footer.

## 1.0.0

- Keep capture running in the tray when the dashboard is closed, with status, open, pause/resume, and exit actions.
- Add separate opt-in **Start with Windows** and **Start capture automatically** preferences. Both are off by default; Windows startup opens the app in the tray for the current user.
- Discover Dota 2 and CS2 windows for automatic capture with saved recording preferences. Ambiguous windows require a manual choice; a manual stop prevents immediate restart in the same game session.
- Package a stable per-user Windows installer and an x64 portable directory ZIP, with a shared executable/tray icon. Installation does not launch the app; uninstall preserves settings and saved clips.
- Build, test, package, verify bundled native dependencies, and stage checksummed release assets in Windows CI. Publish `v1.0.0` only from the validated version change merged into `main`, using the workflow's `GITHUB_TOKEN`.
- Preserve the 0.6.8 late-CS2 fixes, existing capture quality, audio/video settings, and live-export pacing. No compositor or recording-quality change is included.

See [1.0.0 release notes](docs/releases/v1.0.0.md) and [validation history](docs/validation.md) for scope and limits.

## 0.6.8

- Preserve higher CS2 kill tiers within the same logical round after briefly unavailable player data or a final round-counter transition.
- Save a distinct higher-tier follow-up when an earlier CS2 highlight is already exporting or saved, while retaining that earlier clip and ignoring duplicate snapshots.
- Cover both authenticated GSI-to-MP4 flows using isolated synthetic media and full decode checks.

## 0.6.7

- Pace highlight-export input at twice real time while capture is active to spread concurrent export work; keep the existing encoding quality and precise frame/audio timing.
- Leave later jobs and encoder retries unrestricted once recording stops. An export already running keeps its original pacing.

## Earlier versions

The English interface, library refresh/batch deletion, independent capture process, WebGL compositor, H.264/AAC buffer path, fine export timestamps, and associated measurements are documented in [Validation](docs/validation.md). Historical evidence remains separate from current-release claims.
