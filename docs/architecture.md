# Architecture — version 1.0.0

The interface and documentation use English; personal data, device names and existing labels keep their original language without migration.

## Processes and responsibilities

- The React interface manages preferences, the library and commands. During recording, it does not own media sources or the compositor; it receives JSON diagnostics and a JPEG preview capped at 12 FPS. Its renderer allows normal Chromium throttling when minimized or hidden, while the separate capture window retains `backgroundThrottling: false`.
- A separate capture renderer, created on demand by `capture-host.js`, owns `capture-session.js`, devices, Web Audio, the compositor and MediaRecorder. Its window stays hidden, with sandboxing and context isolation. It is destroyed after the session stops to release renderer resources.
- The Electron main process authorizes the game window, validates IPC senders and coordinates startup/shutdown, FFmpeg, files, shortcuts, the overlay and two GSI endpoints.
- When an explicit audio output is selected, a disposable Node process opens only that playback endpoint as a WASAPI loopback source. The `audify` addon runs in this process, separate from the main process and renderer. The service waits for confirmed helper exit before releasing the session; a shutdown failure retains ownership and blocks restart.
- `src/core` contains settings, format selection and event detection independent of the interface. Application code remains JavaScript/JSX.

## Background lifecycle

The main process owns the tray, the single-instance lock, login registration, and `auto-capture.js`; the dashboard does not need to remain visible. Closing its window hides it, and tray actions restore it or coordinate pause/resume/exit. The capture host still owns the media session. Exit waits for capture cleanup and pending highlights rather than relying on a visible renderer.

`startWithWindows` and `autoCaptureEnabled` are independent booleans defaulting to false. `login-startup.js` registers the packaged executable with `--background` for the current Windows user and reads the actual OS startup status. It does not register source/development runs or silently restore a choice disabled in Windows. The installed executable has a stable path; ZIP users must keep their extracted directory in place or reapply the preference after moving it.

The automatic coordinator receives narrow list/start/stop/state callbacks. It serializes scans, filters supported game-window IDs, refuses ambiguous choices, respects capture/busy/shutdown state, and bounds retries. A manual stop pauses new automatic starts for that game session. Resume or the game window disappearing and reopening releases the pause. Turning automatic starts off does not stop an active recording. Starts use the same source validation, saved device preferences, worker, and engine as a manual capture; no monitor fallback or automatic media-quality change is added.

Unit tests inject clocks, source lists, and start/stop operations. The hidden background smoke uses app-owned synthetic media, isolated settings, and a real tray. Ordinary source-mode smoke runs keep Windows startup changes disabled. On disposable Windows CI, an additional fixture is registered, read, and removed through Electron's native current-user login API; that fixture is never launched. Publication requires the smoke and a separate installer lifecycle check in Windows CI. These checks do not test an interactive Windows sign-in, physical-device quality, or game performance. The [release process](releases.md) describes packaging and publication guards.

## Sources and composition

`source-refresh.js` shares one enumeration across simultaneous focus/visibility events and repeats the search for the current game if the selection changes during a request. The controller blocks dashboard searches during capture, preparation, camera testing, settings changes or integration work, and discards results that arrive after a state change. The separate opt-in automatic-capture coordinator can enumerate supported windows in the background. An authenticated CS2 connection without a capturable window receives explicit guidance to use Fullscreen Windowed; title filtering and the prohibition on monitor fallback remain in place.

1. The user chooses a Dota/CS2 window. `getDisplayMedia` receives only the approved window; there is no silent fallback to a monitor. Microphone and webcam sources are opened separately through `getUserMedia`, according to preferences.
2. With the webcam enabled, `video-frame-source.js` uses `MediaStreamTrackProcessor` on a cloned track from each source. The app retains at most the latest `VideoFrame` from each source, closes the previous frame when replacing it, and closes frames and clones on stop. The requested processor queue size is 1. Statistics use fixed-size counters without image history.
3. `webgl-compositor.js` is the default compositor. It uses one canvas and WebGL context per session, two textures and a shader to combine the game image, 16:9 camera crop, mirroring, corner placement and camera border. It uploads an image only when the source frame changes: `texImage2D` allocates the texture initially or when resolution changes; `texSubImage2D` updates the existing storage for subsequent frames. It draws at the requested 30/60 FPS cadence without CPU pixel readback. Input counts are independent of display callbacks from hidden video elements. A video-element fallback is available if TrackProcessor is unavailable. Without a webcam, the pipeline can use the game window's video directly.
4. The pipeline mixes computer loopback audio and microphone input. Only microphone input receives the echo cancellation and noise suppression preferences. Per-source gains and meters precede a limiter; output ends at `MediaStreamDestination`, without audible playback of the mix by the app.

When `systemAudioDeviceKey` is empty, computer audio continues to use Electron loopback. An explicit output disables that loopback and uses the corresponding WASAPI PCM stream, avoiding duplicate capture of the same track. The persisted key derives from the normalized output name and channel count; numeric enumeration IDs are not persisted. Duplicate names are rejected. An absent or disconnected output ends capture without selecting another device.

The helper sends stereo Float32 PCM at 48 kHz in blocks of up to 960 frames. It retains at most 200 ms and one unacknowledged IPC packet. The capture renderer feeds an AudioWorklet with a fixed 200 ms ring buffer and 40 ms preroll; it acknowledges each packet only after the packet enters the ring. IPC sender, capture generation, key and session are validated. This path produces a silent MediaStream track for the existing mixer without connecting to the context's audible output. The microphone retains its independent path.

The webcam defaults to Smooth mode, up to 640 × 480/30 FPS, with optional HD. The compositor applies cropping, placement and mirroring defined by `webcam-layout.js`. Capture still requests up to 1080p60, but input FPS, canvas submission FPS and actual encoded FPS are different measurements. The C270 delivered approximately 15–30 FPS in testing; the requested nominal rate does not eliminate the effects of lighting, autoexposure and device conditions.

In WebGL2, a FIFO of up to two fences limits pending GPU draws. The timer checks fences without blocking; when both are occupied, it drops the attempt before uploading new textures. `flush()` explicitly submits commands in the hidden renderer, which uses a timer instead of `requestAnimationFrame`. Fences are also released on stop or context loss. WebGL1 flushes but does not have this fence-based control. The limit keeps the queue small when the game occupies the GPU; during those periods, the effective recording rate may fall below the requested rate.

The Canvas2D path remains only for development comparisons. An A/B test through the complete app used the same synthetic window via WGC, a real C270, computer loopback audio and microphone, with the preview disabled. It reproduced Canvas2D memory growth and observed a memory plateau with WebGL. The final two-minute run included preview toggling and highlight export. This does not measure the impact on foreground Dota FPS or certify long matches; see the limits and measurements in [validation](validation.md).

Composition skips redraws when the game and camera retain the same frames, after checking pending fences. The shader calculates and samples the camera only in the region it occupies. `videoResolution` caps output at 1080p or 720p while preserving aspect ratio and even dimensions, without upscaling smaller sources. The Windows request already applies this limit; if the source ignores it, the compositor resizes even without a camera, in both modes. Unknown dimensions also go through the compositor's check. Without a camera and with the source already within the limit, video passes through directly. Existing 1080p60 preferences are preserved.

## Format and buffer

Automatic mode prefers MediaRecorder H.264/AAC in fragmented MP4 when supported, requesting keyframes every two seconds. This alone does not guarantee hardware encoding: Chromium selects the MediaRecorder encoder. The `H264Hw` path was confirmed through additional diagnostics on the machine with an RTX 5060 Ti; that evidence does not certify other devices.

In the `mp4-h264` path, FFmpeg receives the continuous MP4 container and uses `-c:v copy` and, when audio is present, `-c:a copy` to build the buffer. This stage does not scale, change FPS or re-encode. Segment boundaries follow actual source keyframes; the CSV records their timestamps.

The explicit CPU compatibility mode forces MediaRecorder VP8 and software x264. VP8/WebM is also the fallback when MP4 is unavailable. In the legacy path, FFmpeg transcodes VP8 to H.264 and Opus to AAC; Automatic mode can use NVENC for that transcoding if the driver test passes.

All MediaRecorder bytes are sent in order, including the initial headers. Each IPC message contains up to 1 MiB, with backpressure and a pending-byte limit. Retaining only blobs near the event or restarting the container for every chunk is not valid.

Capture preparation completes the cached FFmpeg encoder probe before the worker opens media sources or starts MediaRecorder. This avoids running the first NVENC probe alongside live composition/encoding and accumulating chunks while that probe finishes. Source selection is validated before the probe and capture generation is checked again afterward, including the synthetic test path. Backend startup still checks the same cache for callers that use the engine directly.

`recordingStartedAt` anchors events to the actual MediaRecorder start, even when backend preparation finishes later. The main process and engine validate this timestamp. Stopping during an engine startup probe cancels startup and waits for cleanup, preventing an encoder from running without a producer.

## Export and cleanup

The queue accepts at most 12 pending requests. `HIGHLIGHT_QUEUE_FULL` rejects a new mark and produces a notice limited to once every five seconds; it neither sends a fatal error to the worker nor stops capture. Higher tiers of an already-pending group are still accepted. New groups can enter again as soon as an export frees space.

An event defines a pre/post-event window. A higher tier from the same sequence updates a request that has not started exporting, including its reference time. For CS2, a strictly higher tier arriving after export starts or completes receives a new pending token, clip ID and file; the previous clip is preserved. Same/lower tiers remain deduplicated. Each accepted group's tier and closure state are retained, and an older export completion can update that group only if its token still matches. Queue capacity is checked before accepting another tier, and unusable buffer requests release only their own group marker. The new clip is anchored to the newer event and clamped to the surviving buffer, rather than relabeling the earlier video. Dota's single-clip consolidation remains unchanged.

The exporter waits for the sequence to close and for the necessary post-event segments; it concatenates complete files and re-encodes the exact trim into one MP4. Manual marks are not grouped. Only one export runs at a time.

While capture is active, each new export reads its concat input at up to twice real time (`-readrate 2`). This spreads decoding and encoding work over time instead of exporting at unrestricted speed. It does not change recording resolution, frame-rate preferences, source timestamps, encoder quality, or trim boundaries. A typical 30-second clip therefore needs roughly 15 seconds plus overhead to export, retaining its source segments and export slot longer. This reduces export bursts; it does not address the base cost of window capture or webcam composition.

The pacing condition is evaluated for each encoder attempt. Jobs and software retries started after shutdown begins run without input pacing. An export already running keeps its existing pacing until it finishes, including after Stop is clicked. The live replay-buffer process is never paced, and pending-request limits and cleanup remain unchanged.

`video-encoder.js` tests NVENC with a small real synthetic encode, with a timeout, and caches the result per FFmpeg executable path. Exports use NVENC when this test passes and retry with x264 if NVENC fails. Selecting software skips the probe. Export preserves the source's variable cadence, avoiding artificial padding of a VFR MP4 with duplicate frames at the container's nominal rate. `-enc_time_base:v -1` preserves the precision of the input clock; `-fps_mode vfr` alone still rounded fine timestamps to the encoder's nominal rate. Final audio remains AAC.

Active status and clip metadata record `captureCodec`, `captureMode` and `exportEncoder` under `encoding`. A copy-based buffer does not imply that the final trim is also copied; trimming remains precise.

On stop, the renderer emits the final Blob, releases the camera, microphone, compositor and preview, drains the byte queue, and waits for the backend to finish the clips. The compositor removes timers, closes its cloned sources, stops its output, and releases textures, buffers, the program and the WebGL context. The capture window is destroyed only after this shutdown, or after a failure/timeout with cleanup by the main process. Restarting requires the previous session to finish. Sources returned after cancellation have their tracks stopped immediately.

The rolling buffer deletes old segments that are no longer in use. Segments selected for an export are not deleted while that export is active. Temporary files omit `faststart`, avoiding index relocation for every segment; final MP4 files retain `+faststart`. The export decoder uses two threads and the FFmpeg process receives below-normal priority. An operating system refusal to apply that priority does not interrupt saving. This does not change capture priority or guarantee any amount of recovered game FPS. Destroying the renderer releases its resources; Chromium/driver caches can persist in other processes, so this does not promise an immediate return of all memory to its initial level.

## Preview and interface

The main preview samples the composed stream through `VideoFrameSource` and uses 1280 × 720 JPEGs at quality 0.85, up to 12 times per second. It retains one frame and one JPEG/IPC operation in flight, without a conversion queue; each message is limited to 384 KiB. Transmission pauses and releases its sources when the interface loses focus, is minimized or is hidden. The image component updates independently and revokes replaced URLs, without rendering the dashboard for every frame. These JPEGs travel only over local IPC and are not clip files. This size corrects the excessive enlargement of the previous 384 × 216 preview.

The preview limit does not reduce the recorder's 30/60 FPS request. The preview still shows less temporal detail than the final file. The dashboard receives no periodic state updates while minimized or hidden; showing or restoring its window immediately publishes the current state. Clips and events use immutable collections and are included in IPC only when they change. Reloading resets this synchronization. The overlay receives only the game, recording status, whole buffer seconds and pending count, with duplicate summaries suppressed. The worker retains notifications independent of interface visibility. Separating processes also prevents heavy composition from occupying the interface's event loop; it does not eliminate shared use of the computer's CPU, GPU and memory. The main process coordinates stopping and closing directly with the worker, without relying on an acknowledgment from the interface renderer. If that renderer fails, the main process also ends capture.

## Events and GSI

`game-installation.js` discovers Steam through the registry and `libraryfolders.vdf`/`appmanifest` files, verifies the executable under `game/bin/win64`, and accepts an independent manual selection per game. Inspection compares the CFG's URI, fields and credential without exposing the credential. Installation atomically writes only Clutch's CFG under a validated root; paths that escape through junctions are rejected. The Dota flag is inspected only in an identifiable Steam profile, without changing launch options.

The panel uses `integration-status.js` to distinguish the installed file, receiver, most recent authenticated packet, player data, capture/buffer and clip delivery. Configuration on disk or an open listener does not mean the connection is confirmed. Authentication rejection immediately removes readiness, even if a previous snapshot is still within the 30-second window. The main process keeps bounded per-game telemetry for recent events, marks, save failures and automatic clips; it does not record payloads or unbounded history. Manual clips and clips from previous captures do not confirm saving in the current session. Displayed activity is filtered by the selected game.

Game → authenticated loopback HTTP POST → size/format/provider validation → detector → event → engine.

The first trusted snapshot establishes a baseline. The detector rejects observer data and old packets; an actual match/round/local-identity change or a counter decrease establishes a fresh baseline. Dota generally does not provide SteamID in the provider: flat local snapshots are accepted, while spectator structures require an explicit identity.

CS2 tracks a logical round separately from the raw round counter. With the same proven local player and compatible map/match, a single adjacent raw round increment in an `over` snapshot can carry the previous round's final kill. That terminal raw value is latched; further increments cannot keep extending the old round. Optional match identification enriches the context instead of replacing a map-name key. A subsequent live round, freeze time, counter reset, incompatible context or disconnection starts over.

Temporarily unavailable CS2 player/counter/context data closes an existing pending sequence, but its last validated round state can be quarantined for up to 30 seconds since the last fully trusted snapshot. Such packets do not generate highlights or renew that trust deadline. Only a fresh, proven local-player snapshot in the same logical round with a nondecreasing counter may recover a higher tier. Identity checks, activity checks, stale-packet ordering, counter validation and the trust expiry still apply. A closed recoverable sequence stays closed and can emit a higher tier without issuing another close callback.

Each sequence receives an opaque UUID. Dota renews its window after every kill: a complete fight can last more than 18 seconds. The sequence closes after 18 seconds without a kill or on reaching Rampage. Starting recording creates a new Dota chain while preserving the counter already read, avoiding inheritance of a Rampage closed while the app was idle. CS2 closes at round end or Ace, without an artificial deadline while the game remains connected. The one-second timer also checks for GSI disconnection after 30 seconds without a packet. Context changes, disconnection and stopping close sequences and release pending requests. The video buffer stays on disk; long rounds can extend retention until consolidation.

Status distinguishes an HTTP connection from detection readiness. The interface reports when player data is available and how many kills were read. Application logs do not record GSI payloads or credentials.

The server also publishes the most recent request/acceptance times and a fixed rejection reason, without credential values or the HTTP body. Repeated results have notifications limited to once every 500 ms; changes and recovery are immediate. The panel distinguishes outdated configuration, an invalid packet and missing data.

Activity and clip triggering are separate: `onPlayerActivity` publishes kills that did not raise a tier, such as the first kill in each group. These events have `capture: false`. The return value of `ingest()` remains reserved for capturable tiers. After a Dota Rampage, the next actual counter increase starts another group with a new UUID, without requiring 18 seconds without a kill. Heartbeats neither reopen groups nor reuse the previous five kills; a grouped delta does not invent multiple events. CS2 remains bounded by the validated logical round/Ace, with distinct follow-up clips only when a higher tier can no longer update the earlier export.

GSI requires neither reading game memory nor injecting into the process. The overlay is a separate, transparent, non-focusable visual window. Exclusive fullscreen remains a validation limitation, not a guarantee.

## Local data and limits

`clip-library.js` reconciles the library's MP4/JSON pairs in batches of up to 16 metadata reads. A refresh requested through the interface removes only missing/invalid entries from the list and preserves orphaned files on disk. Refresh and deletion share a queue; clips exported while reads await I/O are incorporated into the resulting list. The interface retains selection by ID and prunes it when a highlight leaves the list.

Batch deletion accepts only IDs, removes duplicates and requests one confirmation showing the known count. Each item uses the same ownership and metadata checks as single deletion. Successful items leave the library; failures remain selected for retry, with a visible error. Cancelling moves no files. Refresh and deletion channels are restricted to the main renderer.

- Settings and token: `app.getPath('userData')/settings.json`.
- Clips and JSON: `app.getPath('videos')/Clutch Capture`.
- Buffer: `app.getPath('temp')/clutch-capture-buffer/capture-*`.
- The app uses no uploads or remote service.

Deletion resolves only highlight files within the library, rejects symbolic links and verifies metadata before invoking the system Recycle Bin. The interface sends the ID; it does not choose deletion paths.

Capture requests a quality level, not a guaranteed game FPS. Hardware use, fallback, display mode and long-term synchronization require validation in the real environment. After version 0.4, the user confirmed that camera and audio were good in the recording; this validates that environment, not other audio paths. See [validation](validation.md).
