# Initial baseline validation

Performed on Windows on October 23, 2026.

Historical UI labels and test-clip titles below are translated into English from the Portuguese text displayed by those builds. This does not imply that those builds used English or that existing clips have been renamed.

- `npm run check`: JavaScript syntax passed.
- `npm test`: 27 tests passed, with no skips.
- `npm run build`: React/Vite build passed.
- `npm run test:desktop`: Electron UI and preload/IPC loaded.
- `npm run test:capture`: actual capture of a dedicated synthetic window through `getDisplayMedia`, chunk delivery over IPC, FFmpeg, and a decodable final MP4. A 10-second clip (5 before/5 after) at 640 × 370 / 30 FPS, without audio.
- `npm run pack:win`: Windows executable generated. The same capture test also passed in the packaged executable, including access to FFmpeg outside the ASAR.

Engine tests also validate H.264 with/without AAC, a partial window at shutdown, export during recording, retention/cleanup in a 48-second synthetic session, and encoder startup failure.

Not validated in a real match: Dota 2/CS2, GSI sent by the installed game, 1080p60 capture under load, exclusive fullscreen, computer/microphone audio on the user's hardware, synchronization in extended sessions, or overlay exclusion across all capture APIs.

The Windows capture test used a test window with a matching title to exercise window selection; no game was opened or modified. No real audio was recorded.

## Webcam — version 0.2

- `npm test`: 35 tests passed, including size limits, positions, 16:9 cropping, and webcam settings.
- `npm run test:webcam`: actual composition → MediaRecorder → IPC → FFmpeg → MP4 pipeline, with entirely synthetic game, camera, and audio tone sources. No physical camera was opened.
- A 10-second H.264/AAC MP4, 640 × 360 at 30 FPS, decoded and inspected by pixel values.
- Four corners and camera-off mode verified in the compositor output. The MP4 passed checks for camera mirroring, preservation of the game background, and camera marker movement with the app minimized.
- Sources and video output stopped before export; closing the pipeline preserves ownership of its input sources.

The webcam test was separated from Windows window enumeration/capture after intermittent WGC failures when finding the synthetic window again. Recording a physical camera alongside a match and actual 1080p60 performance still require validation with Guilherme.

## Window selection — version 0.2.1

- `npm run check`, `npm test`, and `npm run build` passed: 42 tests, with no skips. The seven new tests verify enumeration without thumbnails, title and ID filtering, incomplete records, and error propagation.
- `npm run pack:win` passed, and the packaged executable's smoke test confirmed the UI and IPC bridge.
- Search now requests 0 × 0 thumbnails and does not access source images. The interface shows loading, an empty list, and a visible **Refresh** label. Starting capture is blocked while searching.
- With real Dota in exclusive fullscreen, enumeration found the foreground window and stopped finding it after it lost focus. Thumbnails at 480 × 270 also caused first-frame failures and slow searches.
- Guilherme switched to borderless windowed mode while keeping 1920 × 1080. After restoring the game and switching to the app without minimizing the game, he confirmed that Dota 2 appeared in the list. The updated executable's accessibility tree confirmed **GAME WINDOW: Dota 2**, an enabled **Start capture** button, and GSI **Connected**.

This check confirmed selection and event reception from the installed Dota. It did not start game capture or open physical audio or camera devices. Actual recording and overlay behavior during capture still require the user's test.

## Quality, grouping, and library — version 0.3

Real clips recorded by the user in Dota demo mode were inspected locally. The user confirmed double kills through Rampage and reported voice/game echo and a slow camera. The analyzed Rampage is 19 seconds long, with 1862 × 1080/60 FPS video and a single stereo AAC/48 kHz track. Frames of the moving face suggest roughly 15 updates per second in that section; this is an inference after compression, not a measurement of USB delivery. There are no two AAC tracks for the player to overlay. Small AAC discontinuities at segment boundaries do not alone explain continuous echo; the original sources were already mixed in the MP4.

- `npm run check`, `npm test`, and build passed: 74 tests, with no skips.
- Grouping validated with real FFmpeg and synthetic sources: double → triple → ultra → Rampage produces exactly one MP4 and one JSON with the final result during capture. Tests cover upgrades after the initial post-event window, Dota expiration, connected CS rounds beyond 180 seconds with a later Ace, disconnection, and stopping.
- Manual markers and separate sequences remain independent. Only one export can run at a time.
- Exact microphone selection and microphone-only processing were tested through constraints; no test call opened physical hardware.
- `npm run test:webcam` passed 15 checks: composed pipeline → MediaRecorder → IPC → FFmpeg → H.264/AAC; a mirrored synthetic camera, four corners, movement while minimized, and input release. The synthetic video is 10 seconds long at 640 × 360/30 FPS.
- Actual WebAudio regression with separate synthetic tones, PC/440 Hz and microphone/880 Hz: gains of 25%/75% produced an amplitude ratio of approximately 3. Muting one volume preserved the other tone and zeroed only its meter. The test consumes the stream with MediaRecorder and analyzes audio without playing the tones.
- Deletion tested with synthetic files and a Recycle Bin adapter: external paths and mismatched metadata are rejected, failure to move the video preserves the library, and a JSON-only failure returns a warning. No real highlight was deleted in these tests.

### Memory

`scripts/profile-capture.mjs` uses a synthetic 1080p60 game, a synthetic camera, VP8 MediaRecorder, and discarded blobs; it does not include WGC capture, audio, IPC, or FFmpeg. Private committed memory and working set are recorded separately. Adding working sets counts shared pages more than once and does not measure exclusive physical RAM.

| Run                                   | Camera       | Duration | Final private committed memory |
| ------------------------------------- | ------------ | -------- | ------------------------------ |
| Previous compositor                   | 720p30       | 60 s     | 462.6 MiB                      |
| Final compositor, same HD source      | 720p30       | 40 s     | 453.6 MiB                      |
| Final compositor, default Smooth mode | 640 × 480/30 | 40 s     | 449.1 MiB                      |

Manual canvas capture tested during the investigation increased memory use; the final version retains automatic capture and a desynchronized context. The compositor reuses geometry and removes per-frame blur. In the final run, GPU private memory stayed at approximately 238 MiB between 10 and 40 seconds, the JS heap fell from 4.66 to 3.45 MiB, and renderer private memory fell to 39.2 MiB after stopping. The composition counter reported 60 FPS; it does not measure frames encoded in the file.

These are single, short runs. The camera has a different workload in Smooth mode; a smaller media test ran concurrently during part of the runs. The measured improvement is small and does not establish that the multi-GB consumption observed during actual capture was resolved. Measurement must be repeated with Dota, a physical camera, and an extended session in the updated version. Hardware echo and smoothness also await that test; selecting the HyperX and enabling filters do not guarantee removal of duplication already present in the PC loopback.

### Windows delivery

The 0.3 executable was packaged, and its smoke test confirmed the UI and preload/IPC. On normal startup, the interface showed the five existing clips preserved, **Delete** buttons, Dota selected, GSI connected, and **Smooth** mode. Existing preferences and the local token were preserved. HyperX microphone selection was applied without starting capture. The **Clutch Capture** shortcut was created in the user's Start menu folder, and its target was verified as the existing executable.

The user interrupted UI automation with Esc after that configuration; no further UI actions were performed. Native deletion confirmation was not triggered with a real clip: deletion scenarios were validated with synthetic files and a Recycle Bin adapter.

## Capture, interface, and memory — version 0.4

The user authorized further local tests while away. Recording was moved to a disposable renderer separate from the interface. The preferred path records fragmented H.264/AAC and copies tracks to the buffer; only the final trim is re-encoded, using NVENC tested against the driver and an x264 fallback. The interface receives diagnostics and 384 × 216 JPEGs at up to 2 FPS. Closing the app finalizes capture through the main process without depending on an interface response.

### Diagnostics with installed Dota

- A local capture with Dota demo mode, C270, and HyperX produced a 30-second H.264/AAC MP4 at 1862 × 1080, with 1,704 frames (approximately 56.8 effective FPS). The entire file decoded. The library and return to the overview remained responsive during capture.
- The first candidate still used Canvas2D. In the complete app, GPU process private memory grew to several GiB, and the camera fell to 1–2 FPS. Stopping released the resources. Therefore, separating the interface and changing codecs alone did not resolve that consumption.
- The problem also occurred with preview explicitly disabled, overlay disabled, and no export pending. With the camera disabled but real PC audio, HyperX, IPC, and FFmpeg retained, a 30-second run stayed at approximately 252–295 MiB in the GPU process.
- Dota was minimized before the final comparison. The tool could not restore it; the final in-game FPS test remains pending. There was no fallback to monitor capture.

### Controlled compositor comparison

A dedicated animated window was captured through Windows WGC, selecting only its ID. The window requested 1920 × 1080; Windows limited it to the work area, resulting in 1920 × 1020 capture. C270, computer audio, HyperX, the main process, interface, IPC, FFmpeg buffer, and local profile were real. The game window in this comparison was synthetic; both variants used the same source.

| Compositor                             | Duration                         | GPU process private memory                              | Camera frames received        |
| -------------------------------------- | -------------------------------- | ------------------------------------------------------- | ----------------------------- |
| Canvas2D                               | About 20 s, stopped by the guard | Reached the limit of approximately 2 GiB                | Fell from about 15 to 1–2 FPS |
| WebGL, two reused textures             | 45 s                             | Peak of 664 MiB; approximately 648–659 MiB after warmup | About 13–16 stable FPS        |
| WebGL, toggled preview and real export | 120 s                            | Peak of 796.9 MiB; 647.8 MiB at the end                 | About 15 stable FPS           |

WebGL became the default. Only new frames are uploaded to textures; resolution changes determine reallocations. Discarded frames, clones, textures, and the context are released on stop. Canvas2D remains available only for internal development comparisons.

During the 120-second run, preview was toggled four times and delivered 120 JPEGs to the interface. A manual marker at 30 seconds generated a highlight through the real engine, with a 20-second buffer and 10 post-event seconds, during capture. Export briefly reduced capture input/submission rates, followed by recovery; those counters do not measure the game's internal FPS. The worker stopped, and local preferences were preserved. The run includes WGC and physical devices but uses the animated test window as the main image.

That MP4 decoded in full without warnings: 30 seconds, 1,780 frames, H.264 Main/stereo AAC at 48 kHz, 1920 × 1020, and approximately 59.33 average FPS. Only the test clip generated in this run was identified in the library as **Clutch Capture test**; previous highlights were preserved.

These figures are GPU process private committed memory, not an isolated reading of VRAM or exclusive physical RAM. Working sets and dedicated/shared memory counters overlap and must not be added together. Short runs do not certify a match lasting several hours.

The C270 delivered approximately 15–30 FPS in physical-device runs despite reporting 30 in its settings. Automatic exposure also varied; no global exposure control or Windows privacy setting was changed. The interface distinguishes reported FPS, received frames, preview, and the rate requested for the file.

### Media and lifecycle checks

- `npm run check`, `npm test`, and `npm run build` passed in the final version: 118 Node tests, with no skips. They also cover cancellation during the probe, IPC isolation, queue control, and WebGL texture reuse/release.

- The physical C270 probe counted approximately 30 frames/s through `MediaStreamTrackProcessor`, while presentation callbacks from a hidden video reported approximately 1/s. The compositor switched to consuming frames directly, retaining a single frame per source.
- The WebGL fixture checked orientation, four quadrants, 16:9 cropping, and mirroring with canvas, VideoFrame, TrackProcessor, and WebGL1: seven cases passed.
- The worker test uses entirely synthetic sources. It verifies a PID separate from the interface, actual process disposal, restart under another PID, input release before the backend, H.264/AAC, duration, movement and mirroring in the MP4, two audio tones, and interface heartbeat. It does not open physical hardware.
- The final worker smoke test passed 18 checks: a 10-second MP4 at 1920 × 1080, 33 JPEGs loaded in the interface under CSP, two terminated capture PIDs, and a maximum heartbeat interval of approximately 64 ms.
- The webcam regression with the WebGL compositor passed 15 checks, including four positions, camera-off mode, mirroring, movement while minimized, and independent audio controls. The Windows 0.4 executable also passed the 18 worker checks using its own FFmpeg outside the ASAR.
- MediaRecorder diagnostics confirmed hardware H.264 on this machine; format enumeration alone does not guarantee that on other computers. NVENC was also tested through an actual encoding operation.
- The reported game/voice echo was not considered resolved: mixing tests do not replace a new test with the user's voice and audio routes.

## Preview and Dota detection — version 0.4.1

After restarting the PC, the user confirmed that camera and audio were good in version 0.4 videos. He reported an unsmooth preview and missing automatic highlights in hero demo mode even though the app showed a connection. That confirmation supersedes the earlier audio/camera validation gap for his particular test; it does not certify other configurations or extended sessions.

- Preview increased from 2 to up to 12 FPS while retaining 384 × 216 and a single in-flight conversion/IPC operation. It updates only its image component. The synthetic-media smoke test passed 21 checks: approximately 10.39 FPS, 40.7 kB/s, 172 JPEGs loaded, no frames during pause, and confirmed resumption; maximum interface heartbeat interval of 65.5 ms. The video still requests 60 FPS.
- The Dota window now renews its count after every kill instead of discarding all kills older than 18 seconds. Tests cover a Rampage spread across 68 seconds with 17-second gaps and scheduling a single final clip.
- Starting recording resets the Dota sequence while preserving the counter and packet ordering. The regression shows that a Rampage recognized while the app was idle does not block a new capture or replay old kills. CS2 continues to follow the round.
- Status reports connection and player data availability separately, with a kill counter. The installed configuration was checked: matching token, active loopback, and real demo packets received. The flat local schema, with `matchid: "0"` and a provider without SteamID, was valid and did not require relaxing identity validation.
- A test with real Dota demo mode, C270, PC audio, and microphone automatically produced one **Rampage**, without a manual marker or separate Double/Triple/Ultra clips. Recording started with continuous kills, reproducing the idle-sequence case. The MP4 contains H.264/AAC, 1920 × 1080, and approximately 57.13 FPS, with 12.18 seconds available; the buffer was still warming up, so this does not verify the full 30-second window. The entire file decoded without errors; there was no human assessment of audio quality in that run.
- Node checks passed: 137 tests, with no skips; syntax, formatting, build, and packaging passed.
- The Windows executable's worker, with the fence FIFO, passed all 21 synthetic-media checks: approximately 10.38 preview FPS, 40.7 kB/s, 171 JPEGs loaded, no frames during pause, and resumption with five frames. Maximum heartbeat interval was 64.9 ms. The synthetic 10-second MP4 retained H.264/AAC at 1920 × 1080, a moving/mirrored camera, and both audio tones. Both test capture processes stopped.

### GPU diagnostics and queue limit

Before GPU queue protection, the automated full-app Dota test reached the 2 GiB GPU private-memory guard in about 15 seconds with preview disabled. Camera FPS fell. This happened at both 1280 × 720 and 640 × 480, with WebGL confirmed; reducing resolution did not resolve that run. Stopping terminated the worker, released inputs, and reduced memory. Preferences and the token were preserved.

The compositor now explicitly calls `flush()` in its timer loop and limits WebGL2 to two pending fences. The check does not block JavaScript; attempts that would exceed the queue are discarded before uploads. Tests cover FIFO order, 100 attempts while the GPU is busy, synchronization failures, and release of every fence.

With one fence, a new real 60-second run ended normally, peaking at 689.7 MiB and reaching about 647.7 MiB after stopping. The camera stayed around 15 FPS in HD, and an automatic Rampage produced a single 30-second H.264/AAC MP4 at 1920 × 1080, fully decoded without errors. This conservative variant produced video near 30 FPS.

The final two-fence variant also completed 60 seconds without triggering the guard: peak 704.5 MiB, approximately 677.2 MiB average, and 655.7 MiB after stopping. During the final 50 seconds, canvas submissions ranged from 31 to 54 FPS, averaging 41.2 FPS, with the camera near 15 FPS and game input near 52–57 FPS. These are capture counters, not a comparison of Dota's internal FPS. That final run contains no new clip: the attack command arrived after the observation window. Its event rule is the same as in the run that generated Rampage. Settings, the token, and the previous library were preserved.

Thus, 1080p60 remains the requested target; the effective rate may fall to limit the queue and consumption when the GPU is busy. The interface explains this limit. Two one-minute runs do not certify an extended match. Measurements represent GPU process private committed memory, not isolated VRAM.

An additional A/B run, only in the development process and before the protection, disabled `MediaFoundationD3D11VideoCapture`: the camera stayed near 15 FPS in HD, but memory still reached the guard. This option was not applied to the delivered app, and no persistent preference was changed. Real-device runs used the diagnostic bootstrap.

## 720p preview, activity, and audio output — version 0.5.0

Validation on October 24, 2026. The user confirmed that the microphone was good but reported poor computer audio, missing activity in demo mode, and lost preview clarity.

### Activity in real Dota

The open instance showed **Waiting for game** despite capturing its image. A temporary diagnostic receiver received 52 real demo packets: JSON POST, provider 570, authentication matching the current configuration, a valid local player, `matchid: "0"`, and a kill counter. Reopening the app restored **Detection ready**. The internal cause of the previous instance's condition could not be determined retrospectively; the installed token was not changed.

A separate issue was reproduced: after Rampage, continuous kills left the panel without new events until 18 seconds passed without a kill. Version 0.5 publishes those kills as activity without capture. Video triggers remain consolidated at the highest tier; there is no new clip for every kill.

In the packaged app, a 60-second observation with Dota demo mode, C270, HyperX, and native audio recorded the counter increasing from 15 to 44: four tiers, 25 kill activities, and a single automatic Rampage. The new MP4 is 30 seconds long, H.264/stereo AAC at 48 kHz, 1920 × 1080, and approximately 29.70 effective FPS; it decoded completely without errors. Capture requested 60 FPS while retaining the GPU queue limit. The two previous manual clips were preserved. The test clip was identified in the library as **Rampage · HyperX test**.

The GPU process peaked at approximately 689.9 MiB of private memory during this observation. There was no capture error; the session and audio helper terminated on stop. This does not certify a match lasting several hours or compare Dota's internal FPS before/after.

### Per-output audio

- The app enumerates playback outputs only. The HyperX output was selected using a key derived from its name/channels, without persisting its transient numeric ID or changing the Windows default device. The microphone, its filters, and gain were preserved; PC volume stayed at 60%, matching the user's observed configuration.
- The native service was verified in Electron and the packaged executable: imports inside the ASAR, a fork of the EXE itself in Node mode, unpacked addon/DLLs, 250 blocks and 240,000 frames in five seconds, no errors or sequence gaps, and a normal helper exit. PCM was zero in this silent probe; it proves opening, clocking, and shutdown, not audible quality.
- Repeating the probe in the final package retained the same 250 blocks/240,000 frames, a continuous sequence, zero errors, exit code 0, and a signal with an approximate peak of 0.0358. The native session ended normally.
- During the Dota observation, all 60 active records had the HyperX output and PC signal above 0.001 on the meter. Capture did not use Chromium loopback simultaneously. The file contains the final AAC mix; sources remain independent until the mixer.
- A separate, entirely synthetic probe passed nine frontend checks: file-based CSP/AudioWorklet, 261 blocks/ACKs, approximately 5.21 seconds of MediaRecorder output, stereo at 48 kHz, 440 Hz on the left and 660 Hz on the right, interference below 0.0003, track/context/subscription cleanup, and failure propagation. Instrumentation blocked connections to the context's audible output: no attempts were recorded.
- Helper ownership is retained until confirmed `exit`, including after requesting a kill. Tests cover delayed exit and a process that does not confirm shutdown; the latter rejects stopping and continues to block restarting.

Judging echo/quality in the new audio still requires listening to and comparing the clip in the user's environment. The technical test was not treated as subjective confirmation of that correction.

### Clarity and transport

Preview now uses 1280 × 720 JPEGs at quality 0.85, up to 12 FPS, and 384 KiB per frame. It retains one in-flight operation and pauses when the interface loses focus. The executable smoke test passed 23 checks: approximately 10.17 FPS, 246 kB/s, 167 JPEGs decoded in 720p, and 32 out of 32 three-pixel bars distinguishable. Maximum heartbeat interval was 64.7 ms, with no frames during pause and confirmed resumption. The synthetic MP4 preserved 1080p, H.264/AAC, a moving/mirrored camera, and both audio tones.

The GSI server reports only timestamps and fixed rejection reasons, without storing bodies, credentials, or names in logs. Tests cover authentication, JSON, provider, recovery, rate limiting, and privacy. The interface distinguishes a missing game, outdated configuration, and invalid data.

In the final version, syntax, formatting, 160 Node tests, build, and Windows packaging passed. The synthetic capture bridge passed 23 checks in the executable; the packaged WASAPI service also passed its physical-device probe. The existing Start menu shortcut still points to the same updated executable.

## Continuous sequences and capture load — version 0.5.1

The user clarified that missing clips occurred in hero demo mode while killing continuously. The previous version closed the group at Rampage and only opened another after 18 seconds without kills; each new kill renewed that wait. The next actual counter increase now starts a new group, preserving the baseline without replaying old kills. The same sequence remains consolidated at its highest result. CS2 retains round-based grouping.

Synthetic snapshots and scheduling validated 15 continuous kills as three Rampage groups, without final Double, Triple, or Ultra requests. They also covered starting capture after an idle Rampage/Double and grouped counter deltas. A burst of 70 kills in seven seconds kept the queue at 12 requests; excess requests generated a rate-limited notice without a fatal error or stop. After draining, the 12 groups were each processed once, and a new group was accepted again. This scheduling test does not generate MP4s for every group; existing media tests use actual FFmpeg with synthetic sources.

The compositor skips redraws when neither source changes while continuing to drain fences. A test with 30 FPS sources and a 60 FPS timer went from 61 to 31 draws in one second, including the initial draw. This measures compositor submissions, not game FPS. The shader limits webcam calculations to its box; 48 actual WebGL1/2 pixel comparisons across four positions, three sizes, and mirroring had zero maximum difference.

The explicit **720p · lower load** option limits both the Windows request and compositor output, with or without a camera. It preserves aspect ratio, does not upscale smaller sources, and retains existing 1080p60 preferences. The Electron smoke test with synthetic sources confirmed 1280 × 720/30 tracks from a 1920 × 1080 source that deliberately ignores constraints, including no camera opening in the webcam-free session. The main regression recording remained a 1920 × 1080 H.264/AAC MP4 with movement, mirroring, audio from both sources, and release of all three workers. No physical microphone or webcam was opened by those tests.

Syntax, formatting, build, and **169 Node tests** passed without failures or skips. The integrated smoke test passed **27 checks**. The installed Dota and CS2 files match the local token/URI, and Steam already contains `-gamestateintegration`; no game configuration was changed in this run.

Window control was interrupted with Esc and was not resumed. Dota was not open at the initial observation; there was no new comparison of its in-game FPS. The reported loss of approximately 40 FPS still requires an in-game comparison after reopening the update. The optimizations and 720p/30 option were not treated as a guarantee of recovering that amount. The microphone and its preferences were preserved.

The Windows 0.5.1 package passed the same 27 worker checks without stderr, and its 29 application/bundle files were checked against the final sources. The synthetic 10-second MP4 decoded in H.264/AAC 1080p, preview stayed near 10 FPS, and maximum heartbeat interval was 64.6 ms. Because the previous version was open and window control had been interrupted, the new executable was prepared in `release/0.5.1/win-unpacked/`, and the Start menu shortcut was updated to point to it. Activation requires closing the previous instance and reopening through the shortcut; no user process was forcibly terminated.

## Integration confirmation and game discovery — version 0.6.0

Validation on October 27, 2026. The user reported that automatic saving still did not work after enabling Dota, requested visible confirmation, and could not find the CS2 executable. Another development instance was open in VS Code. Changes were made in another worktree/branch without editing the original tree, controlling VS Code, starting games, or stopping existing processes.

A read-only inspection found actual Dota and CS2 executables in the Steam libraries at `D:\Steam`, including `Counter-Strike Global Offensive/game/bin/win64/cs2.exe`. Local CFGs match the URI, fields, and current credential; the Dota flag was also confirmed in the identifiable Steam profile. Finding the executable does not prove that its window is open or that data is arriving. No real configuration was rewritten in this run.

The panel now separates configuration, authenticated data, local kills, capture/buffer, and clip delivery. It includes timestamps for the last signal/event/automatic MP4, the executable found, and the reason preventing readiness. The summary stays compact when ready; diagnostics open for warnings or errors. On-disk configuration and an open listener do not turn it green by themselves; manual clips or clips from another session do not confirm the current automatic path. Export errors and a full queue are explicit. The version appears in the footer.

A demonstrated defect in the previous indicator was fixed: it could remain ready after a 401 rejection while the last accepted snapshot was still within 30 seconds. No other defect in kill-based detection was reproduced during this run. The user's report was not considered resolved merely by finding a correct CFG; the new confirmation requires real game data and active capture.

**200 Node tests passed**, without failures/skips. The new authenticated HTTP GSI → actual detector → actual engine/FFmpeg x264 test exported a single Rampage MP4 with synthetic video, rejected invalid authentication, and recovered after a valid request. Installation tests cover libraries on other drives, manifests, manual executable selection, preservation of other CFGs, outdated configuration, and rejection of external junctions. Main-process guards prevent concurrent mutations, switching games/starting capture during installation, and publishing an outdated inspection after changing the executable.

The full smoke test passed **36 checks**: it found fixture executables through the IPC bridge, installed both CFGs only in isolated temporary directories, displayed GSI confirmation, cleared the green state on a 401, recovered, read five kills, and created one Rampage request. The MP4 was saved while capture remained active, without a manual marker or depending on stopping; the save receipt reached the interface. The file decoded in H.264/AAC 1080p with a mirrored/moving webcam and both audio tones. The 720p outputs with/without a webcam and release of all three workers also passed.

All images, kills, identities, and audio sources in those tests are synthetic, and receivers use random ports. Tests did not open physical devices, send packets to production endpoints, or certify a real Dota/CS2 match. At the initial observation of this run, Clutch, Dota, and CS2 were not running. Confirmation of the specific reported scenario depends on the user's next test with the new panel.

The Windows 0.6.0 executable repeated all 36 checks without stderr: a 10-second synthetic MP4, preview near 10.44 FPS, and a maximum heartbeat interval of 64.1 ms. The 31 application/bundle files were checked against the final sources. The delivery copy was placed in `release/integration-0.6.0/win-unpacked` in the original tree, only within the ignored artifact directory; its ASAR was also checked. The Start menu shortcut points to that executable, and version 0.6.0 was verified. Code remains on branch `codex/integration-status`, preserving the `main` checkout used by the other environment.

## Window and real CS2 test — version 0.6.1

On October 27, 2026, the user confirmed that Dota worked and authorized using the open instances to test CS2. The executable, **Counter-Strike 2** title, and GSI were correct; the active mode was **Fullscreen**, minimizing on focus loss. The game interface was used to apply **Fullscreen Windowed** while retaining 1920 × 1080. The active file changed to `fullscreen=0`, `coop_fullscreen=1`, `nowindowborder=1`, and `fullscreen_min_on_focus_loss=0`. After refreshing in Clutch, the window appeared, and actual capture started. The filter did not need expansion.

Local practice on Dust2 used stationary bots and practice commands only on the local server, without starting an online match or sending synthetic data to production GSI. Two real AWP kills in the same round were recognized and automatically generated a **30-second Double kill**, without clicking save or relying on stopping capture. Sequence context closed when opening the console/switching focus (`player-unavailable` in the metadata), before the round ended. Thus, this run verifies the real path for that closure; other round/Ace closures remain covered by synthetic tests.

The MP4 decoded in full with FFmpeg exit code 0: H.264 Main, 1920 × 1080, approximately 29.50 effective FPS, stereo AAC/48 kHz, and 30 seconds long. The physical webcam and HyperX audio were active. The two kills were spaced apart while preparing targets; the buffer retains the 20 seconds before the final trigger, not the entire round. Only the clip created in this test was identified as **Double kill · CS2 test**. The three previous Dota clips were preserved. Capture was then stopped, devices released, and the local server disconnected, leaving CS2 at its menu in windowed mode.

An immediate panel reading after regaining focus initially showed the old state; after the next repaint, preview and activity showed practice and **Kill**. This was not treated as a detector defect: console/Alt+Tab can also produce `activity != playing`. No identity, activity, or counter rule was relaxed.

The interface now highlights the display adjustment when CS2 sends valid data but no capturable window is available. Returning to Clutch automatically refreshes the list without concurrent searches or enumeration during capture. Four new tests verify event bursts, changing games during a search, failure recovery, and listener cleanup. Syntax, build, and **204 Node tests** passed. The 0.6.1 executable repeated the **36 synthetic recording checks** without stderr, with a maximum heartbeat interval of 64.1 ms and preview near 10.42 FPS. Its 31 application/bundle files were checked. There was no comparable measurement of CS2's internal FPS before/after or validation of an extended online match.

When the delivered build reopened, the **Counter-Strike 2** window was selected without using Refresh, but the receiver rejected authentication. The local preference contained a valid key different from the key shared by the two existing CFGs. The source of the mismatch was not identified; persistence code did not change in this version. With the app closed and a local copy of preferences preserved, only that preference was aligned with both games, without editing their CFGs or recording keys in the repository.

The same check revealed that a historical clip could turn the Automatic highlights stage green after relaunching the app without starting capture. That claim now requires a valid capture start timestamp; the latest clip remains visible as history. A regression test covers missing, null, or invalid start times.

After those changes, **205 Node tests** passed. The final package repeated the **36 checks** without stderr (maximum heartbeat interval 64 ms and synthetic preview 10.50 FPS), and the 31 files were also verified in the delivery copy. The shortcut points to the 0.6.1 executable. On normal startup without test flags, **Counter-Strike 2** was selected automatically, and the panel again received real authenticated packets, with the first two stages green and the old clip correctly treated as history. Capture remained stopped, and the game stayed at its menu. Both CFGs still use the same key as the preferences; no key appears in these validation logs.

## Video cadence — version 0.6.2 investigation

The user's two latest CS2 clips had approximately 30 effective FPS despite a 1080p60 preference. Two already-closed buffer segments were copied only for local analysis: both contained 60 frames in approximately two seconds. Therefore, recording was already near 30 FPS before export. No previous video was modified.

An isolated run with a synthetic 60 FPS source generated by `MediaStreamTrackGenerator`, a synthetic 30 FPS camera, and the original WebGL compositor produced about 59.3 encoded FPS. Switching to manual canvas capture brought no gain in that run. Both contexts already used the RTX 5060 Ti; requesting `powerPreference: high-performance` did not change the adapter. After authorization to pause capture, a physical-device run limited to WGC/CS2, C270 HD, and silent AAC produced 56.66 FPS with the original compositor and 56.22 FPS with manual capture. The manual variant's higher memory use also did not justify adopting it alone. Those runs do not include the complete loopback/microphone/buffer path or measure the game's internal FPS.

Export had an additional defect: `-fps_mode vfr` still rounded frame timestamps to the encoder's nominal clock, potentially discarding frames that landed at the same rounded instant. `-enc_time_base:v -1` retains source-clock precision, as documented in the [FFmpeg options](https://ffmpeg.org/ffmpeg.html#Advanced-Video-options). The regression generates H.264/AAC with fine timestamps at 1/30000 and paired intervals of 10/56.67 ms, applies a nonzero trim, and requires every frame and interval to be preserved with less than 1 ms error, along with AAC duration. Libx264 and NVENC pass. The previous engine loses one of the 30 frames in the CPU run. The test isolates a trim within one segment: audio durations at concatenation boundaries can still introduce small shifts and were not considered resolved by this adjustment.

The same complete app code, started through the development `electron.exe`, produced about 55 FPS before and after without reproducing the drop. Therefore, the next validation used the **actual installed executables** at their respective delivery paths, with temporary loopback-only diagnostics and only the app's public APIs. The user authorized pausing capture; Clutch was minimized through its interface, and CS2 remained in the foreground. Both 36-second sessions requested 1080p60 and used real C270 HD, HyperX WASAPI audio, microphone, and buffer, with a manual 20-second clip in each version matching the user's current 10 + 10 seconds.

| Measurement                        | Executable 0.6.1 | Executable 0.6.2 |
| ---------------------------------- | ---------------: | ---------------: |
| Frames in the 20-second clip       |              600 |              906 |
| Effective MP4 FPS                  |            30.00 |            45.32 |
| Measured window input              |        32.16 FPS |        32.06 FPS |
| Compositor submission              |        46.19 FPS |        46.77 FPS |
| Peak GPU process private memory    |        712.9 MiB |        679.6 MiB |
| Normalized average app-process CPU |            6.13% |            6.09% |

Input and submission rates stayed similar; the gain came from preserving frames during export. Composition can also update only the camera while retaining the game frame, so MP4 FPS and window-motion FPS are not equivalent measurements. CPU figures include the Clutch processes found, normalized by processor count, and exclude FFmpeg and the collector. Memory peaks represent GPU process private committed memory, not isolated VRAM. There was no controlled comparison of CS2's internal FPS or an extended online match; these figures do not promise sustained 60 FPS.

An additional causal comparison used **exactly the same closed real segment**: 94 frames, 46.63 FPS, and timestamps at 1/30000. The old libx264 export retained 62 frames/30 FPS; the corrected export preserved 94 out of 94 frames/46.63 FPS and every interval, with a maximum relative error of 0 ms. Only the encoder clock changed, without `-r`, image duplication, or source changes. This confirms the cause of the gain without depending on scenes from two different sessions.

A candidate with more frequent fence queries was discarded: although it improved a run with 35 ms simulated GPU latency, it worsened the 40 ms scenario. The compositor and its two-fence limit remained unchanged in the delivered build. The dashboard now allows normal Chromium throttling while minimized/hidden; the separate capture renderer remains unthrottled. The two real clips were identified as **FPS test · 0.6.1** and **FPS test · 0.6.2**. Preferences, CFGs, local credentials, and the six previous clips were preserved. Diagnostic sessions shut down normally, and their debug receivers terminated with the apps.

In the final delivery, syntax, formatting, build, and **207 Node tests** passed. The executable repeated **40 synthetic checks** with empty stderr. The new stage natively minimized the dashboard for 2.8 seconds: the same worker continued recording, advanced 164 game frames and 86 camera frames, and the end of the FFmpeg segments advanced from 6.003 to 8.036 seconds. No JPEG was sent during the pause; five arrived after restoring. The interface heartbeat excluded the minimized period and had a maximum interval of 63.6 ms while active. Synthetic H.264/AAC 1080p recording, both audio tones, moving/mirrored camera, automatic GSI, and 720p variants passed. The 31 application/bundle files were also checked in the delivery copy at `release/performance-0.6.2/win-unpacked`; the Start menu shortcut was updated. The isolated branch is `codex/video-fps`, without source changes in the tree used by VS Code.

Finally, the delivered executable was opened normally without debugging flags: version 0.6.2, CS2 selected, authenticated data, and both comparison clips visible in the library. Normal capture resumed with C270 HD, HyperX, and preserved preferences; Clutch remained minimized, and CS2 received focus. Process inspection confirmed an active audio helper and no debugging flags.

## Reduced work during capture — version 0.6.3

Validation on November 30, 2026. The resolution limit now also covers sources larger than 1080p without a webcam. The dashboard receives library/activity deltas and pauses state delivery while hidden or minimized; the overlay receives only the summary it displays. Export uses below-normal CPU priority and two threads to decode its input. Temporary segments no longer use `faststart`; the final MP4 retains it.

- JavaScript syntax, formatting, and build passed. The Node suite ran **225 tests: 224 passed and one was blocked by the environment**, with no tests disabled. The existing junction test in `game-installation.test.js` received `EPERM` when creating its own linked directory, before reaching product assertions. No code in that integration was changed.
- New resolution regressions exercise the WebGL compositor with mocked sources, including 4K → 1080p, portrait, ultrawide, 720p, unknown dimensions, and direct passthrough for already-bounded sources. State regressions cover library preservation with deltas, addition/deletion, pause, restore, and reload. With a thousand synthetic clips, the periodic message without collections was below 1% of this fixture's initial snapshot; this is not an app CPU or FPS measurement.
- FFmpeg tests with synthetic media passed for segment concatenation, trims, AAC, buffer retention, and fine VFR timestamps using libx264 and NVENC. Priority was verified on a real child process without changing the capture process's priority. MP4 structure confirms the index at the end of temporary files and at the start of the final clip.
- The packaged **0.6.3 executable passed 42 synthetic-media checks**, with exit code zero and empty stderr. They include H.264/AAC 1080p, both audio tones, camera movement/mirroring, authenticated GSI generating one Rampage, worker restart/release, and 720p with and without a camera. No actual game, microphone, or webcam was opened by this test.
- During 2.8 minimized seconds, the same worker advanced 168 game frames and 90 camera frames, and the buffer advanced from 6.038 to 8.051 seconds. **Zero periodic states and zero JPEGs** were sent to the dashboard during the pause; on restore, state caught up to the current capture, and five JPEGs arrived again. Synthetic preview delivered approximately 10.01 FPS while active, and the interface heartbeat's maximum interval was 62.8 ms outside the pause.
- The smoke test now shows the dashboard without taking focus before testing minimization: a never-shown window must receive the same state pause that the product applies to hidden windows. The native test was started through a local validation launcher because the terminal's restricted token prevents Electron startup. Checks used the normal Chromium sandbox without flags to disable it.
- All **32 application/bundle files** were compared with the package using SHA256, with no differences; internal and executable versions are 0.6.3. Normal Windows startup loaded the existing library with eight highlights. Desktop and Start menu shortcuts were updated to the new delivery.

There was no new real-match FPS or frametime comparison. Window input near 32 FPS observed in the historical 0.6.2 run remains a point to investigate under load; the synthetic results above do not establish that it is fixed or demonstrate a specific FPS gain in CS2/Dota.

## Multiple selection and library refresh — version 0.6.4

Validation on November 30, 2026. The library gained per-card selection, select all, clear, and delete selected with one confirmation per batch. The **Refresh library** and **Refresh** buttons check existing video/metadata pairs on disk to reflect manual deletions.

- Syntax, formatting, and build passed. The Node suite ran **236 tests: 235 passed and the same existing junction test was blocked by environment `EPERM`**, before its assertions. No test was disabled. New regressions cover manually removed files, preserved orphans, invalid/duplicate/unknown IDs, cancellation, partial failures, and concurrency between refresh, export, and deletion.
- The packaged **0.6.4 executable passed 50 checks** with synthetic media, exit code zero, and empty stderr. Eight new checks exercise the real interface and IPC: importing discovered clips, selecting all/clearing, deleting a video directly from its folder and refreshing the list, pruning only the missing selection, cancelling a batch while retaining files/selection, confirming only once, retaining a failed item, and retrying only the remainder.
- Smoke-test deletions use three temporary copies of a synthetic video in an isolated library with fake confirmation and Recycle Bin adapters. Four test files were moved, corresponding to the two selected videos and their metadata. The orphan JSON for the manually removed video remained on disk. No replay in the user's library was deleted by the test.
- All **34 application/bundle files** were checked in the package using SHA256, with no differences; the package and executable report 0.6.4. Delivery preserves the 0.6.3 capture optimizations and validation. No new real-match FPS measurement was performed.

## English interface and repository — version 0.6.5

Validated on November 30, 2026. The interface, accessibility labels, error messages, overlay, repository documentation, contributor instructions, and package metadata now use English. The HTML language is `en`, and UI dates use `en-US`. Existing clip labels, settings, filesystem locations, and operating-system device names are not migrated or renamed.

- JavaScript syntax, formatting, and the production build passed. The Node suite ran **236 tests: 235 passed, with only the existing junction test blocked by sandbox `EPERM` before its product assertions**. English message expectations preserve the original assertions. A pre-existing export test race was made deterministic by waiting for both the clip and the pending queue to finish, rather than assuming that the clip callback had completed cleanup.
- The packaged **0.6.5 executable passed all 50 synthetic media/UI checks**, with exit code zero and empty stderr. These checks include the English library labels used by the actual interface, recording/audio/camera, hidden-dashboard pause/resume, batch selection/deletion, cancellation, partial failure, and refresh after a file is removed manually. The maximum active UI heartbeat gap in this run was approximately 62.2 ms.
- All **34 application/bundle files** matched the package by SHA256; internal and executable versions are 0.6.5. No physical game, webcam, or microphone was opened by the synthetic checks. No new gameplay FPS claim is made.

## Encoder preparation before live capture — version 0.6.6

Validated on November 30, 2026, after a report of CS2 FPS dropping as soon as capture starts. The first FFmpeg NVENC probe now completes during source preparation, before media devices, the compositor, and MediaRecorder start. Engine startup reuses the same cached result. This removes their overlap and the initial encoded-chunk backlog caused by waiting for that probe; it does not establish the cause of sustained gameplay slowdown. Existing 1080p60 and HD webcam preferences are preserved. One remaining chunk-size validation message was also translated to English.

- Syntax, formatting, and production build passed. The Node suite ran **236 tests: 235 passed, with the existing junction test blocked by sandbox `EPERM` before its product assertions**. Existing tests for cancellation during an unresolved encoder probe passed.
- The packaged **0.6.6 executable passed all 50 synthetic media/UI checks**, including the shared encoder-preparation path, capture/restart/release, H.264/AAC 1080p, camera movement/mirroring, independent audio, minimized capture, and library selection/deletion/refresh. Exit code was zero and stderr was empty. This run recorded a maximum active UI heartbeat gap of approximately 1,011 ms; passing the smoke test does not demonstrate a latency or FPS improvement.
- All **34 application/bundle files** matched the package by SHA256; internal and executable versions are 0.6.6. No physical game, webcam, or microphone was opened. A controlled CS2 comparison at 1080p60 with webcam off/on, measuring actual game FPS and frametimes, remains pending. No sustained gameplay FPS fix is claimed.

## Background export pacing — version 0.6.7 test candidate

Validation on November 30, 2026. While recording remains active, new highlight export attempts read concat input at twice real time. Buffer ingestion and recording preferences are unchanged. Export attempts started after shutdown begins are unrestricted; an already-running paced export retains its input rate. A default 30-second highlight consequently takes roughly 15 seconds plus overhead to finish saving, and rapid marks can occupy the bounded queue longer. This addresses export bursts, not the sustained cost of window capture or webcam composition.

- Syntax, formatting, and the production build passed. The local Node suite ran **238 tests: 237 passed, with only the existing junction test blocked by sandbox `EPERM` before product assertions**. Four real-FFmpeg regressions cover software/NVENC, exports during live capture and after stopping, every fine VFR frame timestamp within 1 ms, and AAC trim coverage. The existing 25-second live Rampage fixture now allows 30 seconds for export completion instead of 10, matching the intentional pacing latency without weakening its media or consolidation assertions.
- A separate synthetic 1920 × 1080/60 FPS comparison used the same NVENC settings, two decoder threads, AAC and an eight-second trim. Both exports retained **480 frames with identical decoded frame hashes/timestamps and identical decoded audio hashes**. The unrestricted export took approximately 1.425 seconds; paced input took 4.410 seconds. Average processing throughput fell from about 336.8 to 108.9 frames per wall-clock second, spreading the work. Total reported FFmpeg CPU time was about 1.797 versus 2.016 seconds; this does not demonstrate lower total work or measure game FPS/GPU utilization.
- A separate hidden Electron 45 / Chromium 156 synthetic comparison rejected an alternative WebGL texture-upload path. With GPU-generated 1080p video and CPU-created I420 HD camera frames, the steady encoded rate dropped from 54.20 to 37.80 FPS. Lower draw-submission time and memory were insufficient justification. The current `texSubImage2D` path is retained. Fixed trial order and different source arrival rates limit generalization.
- A WebGPU external-texture prototype remains isolated outside the repository and product. Its geometry matched 576 reference cases, but native rendering, colors, capture, cadence and device-loss behavior are not validated. Launching a new hidden Electron test from the restricted terminal failed; no UI-control workaround was used during the background-only work. The desktop/full worker smoke suite was not rerun for 0.6.7, and historical 0.6.6 smoke results do not validate this candidate.

The user-facing build is a separate test delivery. It has not replaced the stable shortcuts or local settings, and no new real-game FPS or frametime improvement is claimed. Actual CS2 testing is still required, including a clip saved during capture to exercise this change.

## Late CS2 multikill upgrades — version 0.6.8 test candidate

A reported same-round Triple had only a Double highlight. Its metadata recorded a context transition, not a short multikill timeout. Synthetic reproductions exposed several ways to lose the higher tier: the raw round advancing with the final kill, optional match identification changing the context key, temporarily absent local data establishing a new baseline on return, and the engine ignoring higher tiers once an earlier export started or completed. These reproductions establish possible failure paths; the original GSI payloads were not retained.

CS2 now retains a validated logical round across one adjacent terminal raw-round transition and a bounded interruption of local data. Invalid, non-playing, spectated, incomplete and stale snapshots do not generate highlights or renew the 30-second trusted-source deadline. Actual map/match/local-identity changes, new rounds, counter resets and expired trust establish fresh baselines. Pending higher tiers consolidate; strictly higher tiers after export begins create another clip with a distinct ID/file and their own event window. Earlier clips remain intact. Recording quality and version 0.6.7 export pacing are unchanged.

- Syntax, formatting, and production build passed. The local suite ran **262 tests: 261 passed; only the existing junction fixture was blocked by sandbox `EPERM` before product assertions**. Detector tests cover terminal advancement, delayed round-over updates, temporary player/state/context loss, optional/zero match IDs, stale packets, identity/activity checks, new-round resets, trust expiry and duplicate suppression. Engine tests cover exporting/completed upgrades, queue-full retry, rapid higher-tier consolidation, old-job completion races, surviving-buffer clamps and missing-buffer cleanup.
- Two authenticated loopback GSI flows use the real detector, capture engine and FFmpeg with entirely synthetic H.264/AAC media. Both failed before the corrections and passed afterward. In the first, a Double is already saved, then a later same-round Triple produces a distinct MP4/JSON pair; the original Double video and metadata remain byte-identical. In the second, the final kill arrives with `round.phase=over` and the raw round already incremented, producing one consolidated Triple. Full decoding checks H.264, 48 kHz AAC, three-second trims, ordered timestamps and moving content.
- An independent **46-case** detector audit passed against the final source, including nonrenewable recovery deadlines, observer/identity/context isolation, stale ordering, zero-ID enrichment and the one-shot terminal latch. A seeded **5,000-transaction** differential comparison retained the prior Dota event, callback, grouping and status behavior across normal, malformed and reset scenarios.
- No physical game, camera or microphone was opened by these tests. The desktop/full worker UI smoke test was not rerun during background-only work. The build is delivered separately for gameplay verification; existing clips and capture settings are not migrated or renamed. Late follow-up clips use the configured available buffer and do not promise to recover earlier footage that has already expired from it.

## CS2 knife candidates — version 1.0.1

Validation on December 4, 2026. The detector appends a standalone **Possible knife kill** after any normal multikill event. It requires one new local kill and the same uniquely active knife in consecutive trusted snapshots, at most six seconds apart on both receive and provider clocks. Invalid, stale, spectated, interrupted, reset or ambiguous weapon data clears the evidence. The new event has no round-group key, so it cannot replace a Double/Triple/Ace clip.

- All **60 detector tests** passed, including 17 new knife scenarios. An independent in-memory differential comparison of 12,000 CS2/Dota packet cases preserved the normal event, status, closure and activity behavior after excluding the new candidate events.
- One new authenticated loopback GSI-to-engine test failed before implementation and passed afterward. Real FFmpeg generated three distinct H.264/AAC MP4/JSON pairs: two candidates and one Double. Checks cover duplicate/auth rejection, three-second cuts, ordered video timestamps, movement, 48 kHz audio, independent candidate metadata and byte-for-byte preservation of the first saved candidate after the Double.
- Syntax, formatting, local documentation links and the production build passed. The local combined suite ran **335 tests: 334 passed; the existing junction fixture was blocked by sandbox EPERM before its assertions**. Windows CI and installer lifecycle verification remain required before publication.
- GSI configuration tests prove that a CS2 config without `player_weapons` is outdated and becomes ready after repair; Dota's requested fields are unchanged. No actual game configuration or authentication token was modified by these fixtures.
- The sidebar now displays the application's version instead of Beta, and the footer no longer says Desktop Beta. Installer/release helpers derive validated stable versions and preserve immutable existing releases.

This is a heuristic, not identification of the killing weapon. The delayed-grenade case is explicitly tested: a grenade kill while holding a knife can still match. Fast weapon changes and incomplete updates can miss real knife kills. No physical game, camera or microphone was opened during local validation, and these synthetic checks do not establish real-match accuracy or FPS gains. Automatic game discovery and its polling behavior are unchanged in this patch; the reported idle-stall issue remains a separate discussion.

## Background efficiency and deferred exports — version 1.0.2

This change addresses unnecessary idle discovery, audio-meter work without an active dashboard, and optional final conversion after capture stops. Saved resolution/FPS, audio controls and event detection remain in place. Live export is still the default.

- **48 discovery/source tests** passed. Fake clocks verify four periodic searches in the first minute, startup retries at 0/15/45 seconds, GSI bursts without accelerated discovery, three-second presence checks, pause semantics, source disappearance, shared UI/auto requests, failure recovery, and fresh manual queries without a completed-result cache.
- **Three new audio-meter tests** verify zero hidden analysis reads/timers, unchanged connections through the recording mix, reused analyser allocations, resume, idempotent updates, and release on stop. The capture host/pipeline regression group passed all 28 tests at that stage.
- **Five finalizer tests** separate the input-close acknowledgment from the main-owned export barrier, verify single-flight stops, error reporting/cleanup and reuse. Settings/status tests cover explicit deferred opt-in, persisted media preferences, and actionable queued-highlight messages.
- **Eleven deferred-export tests** passed. Real software FFmpeg uses entirely synthetic 160 × 90 VFR H.264/AAC input. Default-live, deferred and rejected-final-write scenarios produce identical decoded video/audio frame hashes, PTS, durations and metadata for the same two accepted highlights. Deferred mode launches no export while recording, deletes an intervening gap, releases the input-close barrier while an export is intentionally held, drains sequentially and preserves valid clips after an input-write failure. Other cases cover the 12-request budget, CS2 upgrades with independent knife candidates, CSV rollover, deleted-file rejection and cleanup.
- Independent review found a VFR boundary case where another retained clip could make a valid recut appear to cross deleted media. The regression failed before the fix. Retention now also pins each pending window's real predecessor/successor; start/end gaps, unrelated pinned clips, repeated pruning and release after export are covered. The follow-up review found no other P1/P2 in finalization, audio or discovery.
- JavaScript syntax, formatting, whitespace and the production build passed. The local full suite ran **364 tests: 363 passed; the existing junction fixture was blocked by sandbox EPERM before its assertions**. The test was not skipped or disabled. Local Electron background launch ended before app validation with status `-2147483645`; native Windows CI and installer lifecycle checks are still required before publication.

The hidden background smoke includes a deferred queue, absence of live conversion after a complete post-event window, source-close finalization, preserved idle preferences, and full H.264/720p MP4 decode. These are test assertions until the Windows run completes. Local synthetic checks do not measure actual game FPS, establish physical-device quality, certify extended play, or prove that the reported idle stall has been eliminated on all drivers. No actual game configuration or user media was changed by these fixtures.
