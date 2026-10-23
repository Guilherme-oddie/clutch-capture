import { createHash, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';

const MAX_BODY_BYTES = 256 * 1024;
const APP_IDS = { dota2: 570, cs2: 730 };

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function hashToken(token) {
  return createHash('sha256').update(token).digest();
}

/** Local-only, authenticated GSI endpoint. This service never logs request bodies. */
export function createGsiServer({ game, port, token, onPayload = () => {}, onStatus = () => {} }) {
  if (!Object.hasOwn(APP_IDS, game)) throw new TypeError('Unsupported game.');
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new TypeError('Invalid GSI port.');
  if (typeof token !== 'string' || !token.length)
    throw new TypeError('A GSI authentication token is required.');
  if (typeof onPayload !== 'function' || typeof onStatus !== 'function')
    throw new TypeError('Invalid GSI callback.');
  const expectedToken = hashToken(token);
  let startPromise = null;
  let stopPromise = null;

  function status(listening, error) {
    const address = server.address();
    const current = { game, listening, host: '127.0.0.1', port: address?.port ?? port };
    if (error) current.error = error.code || 'GSI_ERROR';
    try {
      onStatus(current);
    } catch {
      /* A UI status callback must not crash the listener. */
    }
    return current;
  }

  const server = createServer({ maxHeaderSize: 8192 }, async (request, response) => {
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('Content-Type', 'application/json');
    const reply = (code, message) => {
      if (!response.writableEnded) {
        response.writeHead(code);
        response.end(JSON.stringify({ ok: code >= 200 && code < 300, message }));
      }
    };
    if (request.headers.origin !== undefined) {
      request.resume();
      return reply(403, 'Browser origins are not allowed.');
    }
    if (request.url !== '/gsi') {
      request.resume();
      return reply(404, 'Not found.');
    }
    if (request.method !== 'POST') {
      request.resume();
      response.setHeader('Allow', 'POST');
      return reply(405, 'Use POST.');
    }
    if (
      request.headers['content-type'] &&
      !/^application\/json(?:\s*;|$)/i.test(request.headers['content-type'])
    ) {
      request.resume();
      return reply(415, 'JSON content is required.');
    }
    if (Number(request.headers['content-length']) > MAX_BODY_BYTES) {
      request.resume();
      return reply(413, 'Payload too large.');
    }
    const chunks = [];
    let size = 0;
    try {
      for await (const chunk of request) {
        size += chunk.length;
        if (size > MAX_BODY_BYTES) {
          reply(413, 'Payload too large.');
          return;
        }
        chunks.push(chunk);
      }
      let payload;
      try {
        payload = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      } catch {
        return reply(400, 'Invalid JSON.');
      }
      if (!isRecord(payload)) return reply(400, 'Invalid GSI payload.');
      const suppliedToken = payload.auth?.token;
      if (
        typeof suppliedToken !== 'string' ||
        !timingSafeEqual(expectedToken, hashToken(suppliedToken))
      ) {
        return reply(401, 'Unauthorized.');
      }
      if (!isRecord(payload.provider) || Number(payload.provider.appid) !== APP_IDS[game]) {
        return reply(400, 'Unexpected game provider.');
      }
      // The credential is transport metadata; keep it out of application events.
      const { auth: _auth, ...safePayload } = payload;
      await onPayload(safePayload);
      reply(200, 'Accepted.');
    } catch {
      reply(500, 'Unable to process GSI payload.');
    }
  });
  server.requestTimeout = 5000;
  server.headersTimeout = 5000;
  server.keepAliveTimeout = 1000;
  server.on('error', (error) => status(false, error));

  async function start() {
    if (stopPromise) await stopPromise;
    if (server.listening) return status(true);
    if (!startPromise) {
      startPromise = new Promise((resolve, reject) => {
        const failed = (error) => {
          server.off('listening', ready);
          reject(error);
        };
        const ready = () => {
          server.off('error', failed);
          resolve(status(true));
        };
        server.once('error', failed);
        server.once('listening', ready);
        server.listen(port, '127.0.0.1');
      }).finally(() => {
        startPromise = null;
      });
    }
    return startPromise;
  }

  async function stop() {
    if (startPromise) await startPromise.catch(() => {});
    if (!server.listening) return;
    if (!stopPromise) {
      stopPromise = new Promise((resolve, reject) => {
        server.close((error) => {
          status(false);
          if (error) reject(error);
          else resolve();
        });
        server.closeIdleConnections?.();
      }).finally(() => {
        stopPromise = null;
      });
    }
    return stopPromise;
  }

  return { start, stop };
}
