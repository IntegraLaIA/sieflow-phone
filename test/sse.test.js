// The event hub: who receives what, and when a stream is cut.

import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import { EventHub } from '../src/sse.js';

const HEARTBEAT_MS = 25_000;

// A browser connection: `req` fires "close" like a dropped socket, `res` records what was written.
function connection() {
  const res = {
    head: null,
    chunks: [],
    ended: false,
    writeHead(status, headers) {
      this.head = { status, headers };
    },
    write(chunk) {
      this.chunks.push(chunk);
    },
    end() {
      this.ended = true;
    },
  };
  return { req: new EventEmitter(), res };
}

function connect(hub, user, isValid) {
  const { req, res } = connection();
  hub.open(req, res, user, isValid);
  return { req, res };
}

test('a stream opens as text/event-stream and leaves the hub when the browser disconnects', () => {
  const hub = new EventHub();
  const { req, res } = connect(hub, 'ana');
  assert.equal(res.head.status, 200);
  assert.match(res.head.headers['content-type'], /^text\/event-stream/);
  assert.equal(res.chunks[0], 'retry: 3000\n\n');
  assert.equal(hub.size, 1);

  req.emit('close');
  assert.equal(hub.size, 0);
  hub.close();
});

test('send reaches everyone, or only the users that pass the filter', () => {
  const hub = new EventHub();
  const ana = connect(hub, 'ana');
  const luis = connect(hub, 'luis');

  hub.send('call', { id: 1 });
  assert.equal(ana.res.chunks.at(-1), 'event: call\ndata: {"id":1}\n\n');
  assert.equal(luis.res.chunks.at(-1), 'event: call\ndata: {"id":1}\n\n');

  hub.send('call-ended', { id: 1 }, (user) => user === 'ana');
  assert.equal(ana.res.chunks.at(-1), 'event: call-ended\ndata: {"id":1}\n\n');
  assert.equal(luis.res.chunks.at(-1), 'event: call\ndata: {"id":1}\n\n');
  hub.close();
});

test('sendTo writes to a single stream', () => {
  const hub = new EventHub();
  const ana = connect(hub, 'ana');
  const luis = connect(hub, 'luis');
  const { req, res } = connection();
  const maria = hub.open(req, res, 'maria');

  hub.sendTo(maria, 'hello', { ok: true });
  assert.equal(res.chunks.at(-1), 'event: hello\ndata: {"ok":true}\n\n');
  assert.equal(ana.res.chunks.length, 1, 'only the retry line');
  assert.equal(luis.res.chunks.length, 1, 'only the retry line');
  hub.close();
});

test('users lists each signed-in user once and skips anonymous streams', () => {
  const hub = new EventHub();
  connect(hub, 'ana');
  connect(hub, 'ana');
  connect(hub, 'luis');
  connect(hub, null);
  assert.deepEqual(hub.users().sort(), ['ana', 'luis']);
  assert.equal(hub.size, 4);
  hub.close();
});

test('disconnect ends only the streams of the users that match', () => {
  const hub = new EventHub();
  const ana = connect(hub, 'ana');
  const anaSecondTab = connect(hub, 'ana');
  const luis = connect(hub, 'luis');

  hub.disconnect((user) => user === 'ana');
  assert.equal(ana.res.ended, true);
  assert.equal(anaSecondTab.res.ended, true);
  assert.equal(luis.res.ended, false);
  assert.deepEqual(hub.users(), ['luis']);
  hub.close();
});

test('the heartbeat pings live sessions and drops the ones that are no longer valid', (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const hub = new EventHub({ heartbeatMs: HEARTBEAT_MS });
  let luisSignedIn = true;
  const ana = connect(hub, 'ana', () => true);
  const luis = connect(hub, 'luis', () => luisSignedIn);
  const guest = connect(hub, null);

  t.mock.timers.tick(HEARTBEAT_MS);
  for (const { res } of [ana, luis, guest]) assert.equal(res.chunks.at(-1), ': ping\n\n');

  luisSignedIn = false;
  const luisChunks = luis.res.chunks.length;
  t.mock.timers.tick(HEARTBEAT_MS);
  assert.equal(luis.res.ended, true);
  assert.equal(ana.res.ended, false);
  assert.equal(guest.res.ended, false);
  assert.equal(hub.size, 2);

  hub.send('call', { id: 2 });
  assert.equal(luis.res.chunks.length, luisChunks, 'a dropped session gets no further data');
  assert.equal(ana.res.chunks.at(-1), 'event: call\ndata: {"id":2}\n\n');
  hub.close();
});

test('close ends every stream and stops the heartbeat', (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const hub = new EventHub({ heartbeatMs: HEARTBEAT_MS });
  const ana = connect(hub, 'ana');
  const luis = connect(hub, 'luis');

  hub.close();
  assert.equal(ana.res.ended, true);
  assert.equal(luis.res.ended, true);
  assert.equal(hub.size, 0);

  const written = ana.res.chunks.length;
  t.mock.timers.tick(HEARTBEAT_MS * 2);
  assert.equal(ana.res.chunks.length, written);
});
