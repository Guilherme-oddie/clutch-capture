# Clutch Capture

- Keep application code in JavaScript/JSX. Do not migrate it to TypeScript.
- Use English for the interface and repository documentation.
- Capture the selected game window or, in Other games, an explicitly selected monitor. Never fall back to a monitor.
- Default audio includes the entire computer output and the microphone, with independent controls.
- Preserve the before/after time buffer; never save arbitrary MediaRecorder blob subsets without their headers.
- Keep GSI authenticated and restricted to loopback. Do not commit tokens, exported configuration files, videos, personal data, or local settings.
- Clearly distinguish tests with synthetic video from checks performed during actual gameplay.
- Before committing code changes, run `npm run check`, `npm test`, and `npm run build`.
