import test from 'node:test';
import assert from 'node:assert/strict';
import { describeGameDetection } from '../src/renderer/gsi-status.js';

test('a silent game waits for integration without assuming an authentication failure', () => {
  const status = describeGameDetection({ connected: false, rejectionReason: null });
  assert.equal(status.label, 'Aguardando jogo');
  assert.equal(status.detail.includes('desatualizada'), false);
});

test('an authenticated endpoint rejecting the credential explains the configuration recovery', () => {
  const dota = describeGameDetection({
    connected: false,
    game: 'dota2',
    rejectionReason: 'authentication',
  });
  assert.equal(dota.label, 'Configuração desatualizada');
  assert.match(dota.detail, /Exporte novamente.*substitua.*reinicie o Dota 2/);
  const cs = describeGameDetection({
    connected: false,
    game: 'cs2',
    rejectionReason: 'authentication',
  });
  assert.match(cs.detail, /reinicie o CS2/);
  assert.equal(cs.detail.includes('Dota'), false);
});

test('other rejected requests wait for valid data without showing private values or blaming demo mode', () => {
  for (const rejectionReason of [
    'invalid-data',
    'provider',
    'origin',
    'route',
    'method',
    'content-type',
    'payload-size',
    'processing',
    'private-untrusted-value',
  ]) {
    const status = describeGameDetection({ connected: false, rejectionReason });
    assert.equal(status.label, 'Aguardando dados válidos');
    assert.equal(status.detail.includes(rejectionReason), false);
    assert.equal(status.detail.includes('demonstração'), false);
  }
});

test('accepted player data still shows ready detection and its local kill counter', () => {
  const status = describeGameDetection(
    { connected: true, detectionStatus: 'ready', killsCounter: 12, rejectionReason: null },
    true,
  );
  assert.equal(status.label, 'Detecção pronta');
  assert.match(status.detail, /12/);
  assert.match(status.detail, /automaticamente/);
});

test('a rejection overrides the previous connected state until a valid packet recovers it', () => {
  const state = {
    connected: true,
    detectionStatus: 'ready',
    killsCounter: 12,
    rejectionReason: 'authentication',
  };
  assert.equal(describeGameDetection(state, true).label, 'Configuração desatualizada');
  state.rejectionReason = null;
  assert.equal(describeGameDetection(state, true).label, 'Detecção pronta');
});
