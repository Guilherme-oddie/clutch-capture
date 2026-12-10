# Roadmap

## Implemented

- [x] A separate capture renderer, created per session and destroyed after stopping.
- [x] Direct TrackProcessor input, retaining one frame per source and closing superseded frames.
- [x] WebGL composition with reusable textures, uploads only for new input, and bounded GPU work.
- [x] Fragmented H.264/AAC capture when available, copy buffering, and a VP8 fallback.
- [x] A real NVENC driver probe, precise export trimming, and x264 fallback.
- [x] Explicit CPU compatibility mode.
- [x] Local 720p preview at up to 12 FPS, paused when unfocused, minimized, or hidden.
- [x] Consolidate pending Dota/CS2 multikills at the highest tier and preserve late CS2 upgrades after earlier clips start exporting.
- [x] Independent system/microphone volume controls, device selection, and audio meters.
- [x] Single and batch deletion with confirmation and the Windows Recycle Bin.
- [x] Library refresh to reconcile videos removed manually from disk.
- [x] English interface, messages, documentation, and contributor guidance.
- [x] Tray operation, independent opt-in Windows startup and automatic game-window capture, and pause/resume controls.
- [x] A per-user NSIS installer, portable directory ZIP, and checksummed release workflow gated on a validated main version change.
- [x] Shared in-flight window discovery, 15-second idle scans, bounded retries, and three-second recording-presence checks.
- [x] Suspend audio-meter analysis with the inactive dashboard without interrupting the recorded mix.
- [x] Optional deferred highlight export with bounded requests, selective retention and main-owned finalization after capture stops.

## Evidence collected

- [x] Install GSI configuration in verified Dota 2 and CS2 installations.
- [x] Inspect actual Dota-demo clips; investigate reported echo and slow webcam motion.
- [x] Verify short C270 TrackProcessor probes near 30 FPS at 640 × 480 and 320 × 240 while hidden-video callbacks can fall near 1 FPS.
- [x] Test NVENC on the RTX 5060 Ti and confirm Chromium's hardware H.264 path separately.
- [x] Compare Canvas2D and WebGL through the complete pipeline with a synthetic WGC window, physical camera, and real audio devices.
- [x] Verify shader orientation, crop, mirroring, and movement using synthetic sources, TrackProcessor, and WebGL1.
- [x] Verify fine frame timestamps through CPU/NVENC export and reproduce the earlier rounding loss on the same source segment.
- [x] Validate the packaged application's UI, recording, restart, hidden-dashboard behavior, and library actions with isolated synthetic media.
- [x] Record the user's confirmation of good audio/webcam quality in the tested setup after version 0.4.

## Validation still needed

- [ ] Long recording sessions with a physical webcam, tracking source, composition, encoded-output, and preview rates separately.
- [ ] Controlled foreground-game FPS/frametime, CPU/GPU, memory, and disk measurements at 1080p60, including stop/restart and concurrent exports.
- [ ] Extended synchronization and exact before/after coverage across segment boundaries, including a cold buffer.
- [ ] Real-match checks of overlay exclusion and visibility, especially exclusive fullscreen.
- [ ] Non-NVIDIA systems, driver-failure fallback, and additional cameras/audio devices.
- [ ] Guided subjective checks of game/Discord/microphone audio under different routing setups.

Synthetic probes and short runs establish specific behaviors. They do not certify game FPS, echo-free operation in every setup, multi-hour stability, or every display mode. See [Validation](validation.md) for the evidence and its limits.

## Further improvements

- [ ] Dedicated AMF and Quick Sync selection with real probes and fallback.
- [ ] A guided audio test to isolate echo between loopback, microphone, and other apps.
- [ ] Position the overlay on the game's monitor and make its placement adjustable.
- [ ] Actual thumbnails, an integrated player, and clip organization.
- [ ] Free-space checks and recovery of temporary files after crashes.
- [ ] Automatic updates and code signing.

## Future detection

- [ ] Configurable minimum kills and event types per game.
- [ ] CS2 headshots, opening kills, and clutch rules when sufficient data exists.
- [ ] Dota survival, teamfight, and objective events when supported by available signals.
- [ ] Local visual detection of notable plays using user-defined criteria.
- [ ] Vertical export for short-form video, captions, and presets.
