import test from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { createGsiServer } from '../src/main/gsi-server.js';

const TOKEN = 'test-secret-with-enough-entropy';
const payload = (overrides = {}) => ({
  auth: { token: TOKEN },
  provider: { appid: 570 },
  player: { kills: 0 },
  ...overrides,
});

async function fixture(t, options = {}) {
  const received = [];
  const statuses = [];
  const server = createGsiServer({
    game: 'dota2',
    port: 0,
    token: TOKEN,
    onPayload: (data) => received.push(data),
    onStatus: (data) => statuses.push(data),
    ...options,
  });
  t.after(() => server.stop());
  const info = await server.start();
  const url = `http://${info.host}:${info.port}/gsi`;
  const post = (data = payload(), overrides = {}) =>
    fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: typeof data === 'string' ? data : JSON.stringify(data),
      ...overrides,
    });
  return { server, url, post, received, statuses, info };
}

test('binds only loopback, accepts authenticated game data and strips credentials', async (t) => {
  const { post, received, info, statuses } = await fixture(t);
  assert.equal(info.host, '127.0.0.1');
  const result = await post();
  assert.equal(result.status, 200);
  assert.deepEqual(await result.json(), { ok: true, message: 'Accepted.' });
  assert.deepEqual(received, [{ provider: { appid: 570 }, player: { kills: 0 } }]);
  assert.equal(result.headers.get('access-control-allow-origin'), null);
  assert.equal(statuses[0].listening, true);
});

test('rejects missing, incorrect and malformed tokens without invoking consumers', async (t) => {
  const { post, received } = await fixture(t);
  for (const auth of [null, {}, { token: 'bad' }, { token: 123 }]) {
    const response = await post(payload({ auth }));
    assert.equal(response.status, 401);
    assert.equal((await response.text()).includes(TOKEN), false);
  }
  assert.equal(received.length, 0);
});

test('rejects browser origins, preflight requests and unexpected routes or methods', async (t) => {
  const { post, url, received } = await fixture(t);
  assert.equal(
    (
      await post(payload(), {
        headers: { 'Content-Type': 'application/json', Origin: 'https://attacker.invalid' },
      })
    ).status,
    403,
  );
  assert.equal((await fetch(url, { method: 'OPTIONS', headers: { Origin: 'null' } })).status, 403);
  assert.equal((await fetch(url)).status, 405);
  assert.equal((await fetch(url.replace('/gsi', '/elsewhere'))).status, 404);
  assert.equal(received.length, 0);
});

test('validates JSON, object shape, provider and content type', async (t) => {
  const { post, received } = await fixture(t);
  assert.equal((await post('{broken')).status, 400);
  assert.equal((await post('null')).status, 400);
  assert.equal((await post('[]')).status, 400);
  assert.equal((await post(payload({ provider: { appid: 730 } }))).status, 400);
  assert.equal((await post(payload(), { headers: { 'Content-Type': 'text/plain' } })).status, 415);
  assert.equal(received.length, 0);
});

test('enforces body limit using Content-Length and streamed byte counts', async (t) => {
  const { post, url, received } = await fixture(t);
  assert.equal((await post(payload({ padding: 'x'.repeat(256 * 1024) }))).status, 413);
  const status = await new Promise((resolve, reject) => {
    const outgoing = request(
      url,
      { method: 'POST', headers: { 'Content-Type': 'application/json' } },
      (response) => {
        response.resume();
        response.on('end', () => resolve(response.statusCode));
      },
    );
    outgoing.on('error', reject);
    outgoing.write(' '.repeat(200 * 1024));
    outgoing.end(' '.repeat(100 * 1024));
  });
  assert.equal(status, 413);
  assert.equal(received.length, 0);
});

test('reports handler errors without revealing payload data and stays usable', async (t) => {
  let shouldFail = true;
  const { post } = await fixture(t, {
    onPayload: async () => {
      if (shouldFail) throw new Error(TOKEN);
    },
  });
  const failed = await post();
  assert.equal(failed.status, 500);
  assert.equal((await failed.text()).includes(TOKEN), false);
  shouldFail = false;
  assert.equal((await post()).status, 200);
});

test('start/stop are idempotent and listener can restart', async (t) => {
  const { server, info } = await fixture(t);
  assert.equal((await server.start()).port, info.port);
  await Promise.all([server.stop(), server.stop()]);
  await server.stop();
  const restarted = await server.start();
  assert.equal(restarted.listening, true);
  assert.equal((await fetch(`http://127.0.0.1:${restarted.port}/gsi`)).status, 405);
});

test('rejects invalid listener configuration', () => {
  for (const changes of [{ game: 'other' }, { game: 'toString' }, { port: -1 }, { token: '' }]) {
    assert.throws(() => createGsiServer({ game: 'cs2', port: 0, token: TOKEN, ...changes }));
  }
});
