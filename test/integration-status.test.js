import test from 'node:test';
import assert from 'node:assert/strict';
import { describeIntegrationStatus } from '../src/core/integration-status.js';

const NOW = 100_000;
const ready = (overrides = {}) => ({
  game: 'dota2',
  recording: true,
  preSeconds: 20,
  bufferSeconds: 20,
  pendingCount: 0,
  gsi: {
    listening: true,
    connected: true,
    lastAcceptedAt: NOW - 1000,
    detectionStatus: 'ready',
    killsCounter: 12,
  },
  integrationConfiguration: { gameFound: true, installed: true, matches: true },
  ...overrides,
});

test('installation and an open port alone never claim the game handshake or automatic capture', () => {
  const result = describeIntegrationStatus(
    ready({ gsi: { listening: true, connected: false } }),
    NOW,
  );
  assert.equal(result.code, 'waiting-handshake');
  assert.equal(result.tone, 'warning');
  assert.equal(result.steps[0].state, 'ok');
  assert.equal(result.steps[1].state, 'waiting');
  assert.equal(result.lastPacketAt, null);
});

test('a recent authenticated packet, local counter and recording confirm automatic mode', () => {
  const result = describeIntegrationStatus(ready(), NOW);
  assert.equal(result.code, 'automatic-ready');
  assert.equal(result.tone, 'success');
  assert.equal(result.lastPacketAgeSeconds, 1);
  assert.ok(result.steps.slice(0, 4).every((step) => step.state === 'ok'));
  assert.match(result.detail, /next multikill/);
});

test('a healthy CS2 kill counter cannot hide a configuration missing weapon data', () => {
  const state = ready({ game: 'cs2' });
  state.integrationConfiguration.matches = false;
  state.integrationConfiguration.missingWeaponData = true;
  const result = describeIntegrationStatus(state, NOW);
  assert.equal(result.code, 'cs2-weapon-data-missing');
  assert.equal(result.tone, 'warning');
  assert.match(result.label, /knife and Zeus/);
  assert.equal(result.steps[0].state, 'error');
  assert.ok(result.steps.slice(1, 4).every((step) => step.state === 'ok'));
  assert.match(result.detail, /Repair configuration and restart CS2/);

  state.integrationConfiguration.matches = true;
  state.integrationConfiguration.missingWeaponData = false;
  assert.equal(describeIntegrationStatus(state, NOW).code, 'automatic-ready');
});

test('the latest Zeus event keeps its candidate label in integration diagnostics', () => {
  const result = describeIntegrationStatus(
    ready({
      game: 'cs2',
      automaticHighlights: { lastEventAt: NOW - 50, label: 'Possible Zeus kill' },
    }),
    NOW,
  );
  assert.equal(result.lastEvent.label, 'Possible Zeus kill');
});

test('a saved configuration or stale connected flag cannot hide missing authenticated data', () => {
  for (const lastAcceptedAt of [null, undefined, NOW - 30_001, Infinity, NOW + 3000]) {
    const state = ready();
    state.gsi.lastAcceptedAt = lastAcceptedAt;
    const result = describeIntegrationStatus(state, NOW);
    assert.notEqual(result.tone, 'success');
    assert.equal(result.steps[1].state, 'waiting');
  }
});

test('a later authentication rejection overrides a recently connected detector', () => {
  const state = ready();
  state.gsi.rejectionReason = 'authentication';
  const result = describeIntegrationStatus(state, NOW);
  assert.equal(result.tone, 'error');
  assert.equal(result.code, 'request-rejected');
  assert.match(result.detail, /different configuration/);
  assert.equal(result.steps[1].state, 'error');
  assert.equal(result.steps[2].state, 'waiting');
});

test('transport, player and recording are independent stages with actionable reasons', () => {
  const menu = ready();
  menu.gsi.detectionStatus = 'game-unavailable';
  const waiting = describeIntegrationStatus(menu, NOW);
  assert.equal(waiting.code, 'waiting-player');
  assert.equal(waiting.steps[1].state, 'ok');
  assert.match(waiting.detail, /demo/);
  assert.equal(describeIntegrationStatus(ready({ recording: false }), NOW).code, 'capture-stopped');
  const stoppedServer = ready();
  stoppedServer.gsi.listening = false;
  assert.equal(describeIntegrationStatus(stoppedServer, NOW).code, 'listener-unavailable');
});

test('buffering permits short clips while a marked clip explains its pending work', () => {
  const filling = describeIntegrationStatus(ready({ bufferSeconds: 3 }), NOW);
  assert.equal(filling.code, 'buffering');
  assert.equal(filling.tone, 'success');
  assert.match(filling.detail, /less pre-event context/);
  const pending = describeIntegrationStatus(ready({ pendingCount: 2 }), NOW);
  assert.equal(pending.code, 'highlight-pending');
  assert.match(pending.detail, /2 highlights.*post-event window/);
});

test('deferred highlights tell the user to stop capture instead of claiming a live export', () => {
  const pending = describeIntegrationStatus(
    ready({ pendingCount: 3, exportTiming: 'after-capture' }),
    NOW,
  );
  assert.equal(pending.code, 'highlight-pending');
  assert.equal(pending.label, 'Highlights queued');
  assert.match(pending.detail, /3 highlights queued.*Stop capture/);
  const step = pending.steps.find((entry) => entry.id === 'highlights');
  assert.equal(step.state, 'waiting');
  assert.equal(step.detail, pending.detail);
});

test('queue rejection and trigger failures remain visible without leaking raw errors', () => {
  for (const [lastTriggerStatus, expectedCode, tone] of [
    ['queue-full', 'highlight-queue-full', 'warning'],
    ['error', 'highlight-error', 'error'],
  ]) {
    const result = describeIntegrationStatus(
      ready({ automaticHighlights: { lastTriggerStatus, lastError: 'private-token-error' } }),
      NOW,
    );
    assert.equal(result.code, expectedCode);
    assert.equal(result.tone, tone);
    assert.equal(JSON.stringify(result).includes('private-token-error'), false);
  }
});

test('the last event and automatic save are scoped to this game and omit private values', () => {
  const state = ready({
    events: [
      { game: 'cs2', type: 'ace', timestamp: NOW, label: 'private-name' },
      { game: 'dota2', type: 'rampage', timestamp: NOW - 500, label: 'private-token' },
    ],
    clips: [
      {
        game: 'dota2',
        createdAt: new Date(NOW).toISOString(),
        label: 'manual-private',
        path: 'private-path',
      },
      {
        game: 'dota2',
        sequenceKind: 'dota-multikill',
        kills: 5,
        createdAt: new Date(NOW - 200).toISOString(),
        label: 'private-caption',
        path: 'private-path',
      },
    ],
  });
  const result = describeIntegrationStatus(state, NOW);
  assert.deepEqual(result.lastEvent, { type: 'rampage', label: 'Rampage', timestamp: NOW - 500 });
  assert.deepEqual(result.lastClip, { type: 'rampage', label: 'Rampage', timestamp: NOW - 200 });
  assert.equal(JSON.stringify(result).includes('private-'), false);
});

test('manual clips cannot pretend that automatic highlights were saved', () => {
  const result = describeIntegrationStatus(
    ready({
      clips: [{ game: 'dota2', label: 'Manual highlight', createdAt: new Date(NOW).toISOString() }],
      events: [
        { game: 'dota2', type: 'manual', timestamp: NOW },
        { game: 'dota2', type: 'unknown', timestamp: NOW },
      ],
    }),
    NOW,
  );
  assert.equal(result.lastClip, null);
  assert.equal(result.lastEvent, null);
  assert.equal(result.steps[4].state, 'waiting');
});

test('bounded automatic telemetry is used without replaying free-form fields', () => {
  const result = describeIntegrationStatus(
    ready({
      automaticHighlights: {
        captureStartedAt: NOW - 1000,
        lastEventAt: NOW - 50,
        label: 'private-auth',
        lastSavedAt: NOW - 25,
        lastTriggerStatus: 'saved',
        auth: 'private-auth',
        payload: 'private-payload',
      },
    }),
    NOW,
  );
  assert.equal(result.lastEvent.timestamp, NOW - 50);
  assert.equal(result.lastEvent.label, 'Multikill');
  assert.equal(result.lastClip.timestamp, NOW - 25);
  assert.equal(result.steps[4].state, 'ok');
  assert.equal(JSON.stringify(result).includes('private-'), false);
});

test('configuration errors explain missing launch option without asserting a handshake', () => {
  const result = describeIntegrationStatus(
    ready({
      gsi: { listening: true },
      integrationConfiguration: { installed: true, matches: true, launchOptionConfigured: false },
    }),
    NOW,
  );
  assert.equal(result.steps[0].state, 'error');
  assert.match(result.steps[0].detail, /-gamestateintegration/);
  assert.equal(result.code, 'waiting-handshake');
  const cs = describeIntegrationStatus(
    ready({ game: 'cs2', integrationConfiguration: { launchOptionConfigured: false } }),
    NOW,
  );
  assert.ok(!JSON.stringify(cs).includes('-gamestateintegration'));
});

test('missing game or configuration waits for installation rather than claiming an outdated installed file', () => {
  for (const configuration of [
    { gameFound: false, installed: false, matches: false },
    { gameFound: true, installed: false, matches: false },
  ]) {
    const result = describeIntegrationStatus(
      ready({ integrationConfiguration: configuration }),
      NOW,
    );
    assert.equal(result.steps[0].state, 'waiting');
    assert.ok(!result.steps[0].detail.includes('differs'));
    assert.match(result.steps[0].detail, /Locate|not installed/);
  }
});

test('an export failure blocks green readiness until a later successful automatic save', () => {
  const state = ready({
    automaticHighlights: {
      captureStartedAt: NOW - 2000,
      lastSaveErrorAt: NOW - 100,
      lastSavedAt: NOW - 1000,
    },
  });
  const failed = describeIntegrationStatus(state, NOW);
  assert.equal(failed.code, 'highlight-save-error');
  assert.equal(failed.tone, 'error');
  assert.equal(failed.steps[4].state, 'error');
  state.automaticHighlights.lastSavedAt = NOW - 50;
  const recovered = describeIntegrationStatus(state, NOW);
  assert.equal(recovered.code, 'automatic-ready');
  assert.equal(recovered.steps[4].state, 'ok');
});

test('an old automatic clip stays in history but cannot confirm saving in a new capture', () => {
  const state = ready({
    automaticHighlights: { captureStartedAt: NOW - 500 },
    clips: [
      {
        game: 'dota2',
        kills: 5,
        sequenceKind: 'dota-multikill',
        createdAt: new Date(NOW - 1000).toISOString(),
      },
    ],
  });
  const history = describeIntegrationStatus(state, NOW);
  assert.equal(history.lastClip.timestamp, NOW - 1000);
  assert.equal(history.steps[4].state, 'waiting');
  assert.match(history.steps[4].detail, /another capture/);
  state.automaticHighlights.lastSavedAt = NOW - 100;
  const current = describeIntegrationStatus(state, NOW);
  assert.equal(current.steps[4].state, 'ok');
  assert.equal(current.lastClip.timestamp, NOW - 100);
});

test('reopening the app keeps automatic clip history without confirming an unknown capture', () => {
  for (const captureStartedAt of [undefined, null, -1, Infinity, NOW + 3000]) {
    const result = describeIntegrationStatus(
      ready({
        recording: false,
        automaticHighlights: { captureStartedAt },
        clips: [
          {
            game: 'dota2',
            kills: 5,
            sequenceKind: 'dota-multikill',
            createdAt: new Date(NOW - 1000).toISOString(),
          },
        ],
      }),
      NOW,
    );
    assert.equal(result.lastClip.timestamp, NOW - 1000, 'history remains visible');
    assert.equal(result.steps[4].state, 'waiting');
    assert.match(result.steps[4].detail, /another capture/);
  }
});

test('the initial browser preview waits neutrally but a confirmed listener failure is an error', () => {
  const initializing = describeIntegrationStatus({}, NOW);
  assert.equal(initializing.code, 'initializing');
  assert.equal(initializing.tone, 'neutral');
  assert.equal(initializing.steps[1].state, 'waiting');
  const failed = describeIntegrationStatus({ gsi: { listening: false } }, NOW);
  assert.equal(failed.code, 'listener-unavailable');
  assert.equal(failed.tone, 'error');
});
