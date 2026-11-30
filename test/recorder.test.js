import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { recordTouches } from '../src/recorder.js';
import { classify } from '../src/events.js';
import { context, event, rawLines, touchEvents } from './helpers.js';

function fakeStream(events, { unexpectedClose = false } = {}) {
  const child = new EventEmitter();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.kill = () => { setImmediate(() => child.emit('close', null, 'SIGTERM')); return true; };
  const adb = {
    async context() { return structuredClone(context); },
    async display() { return context; },
    stream() {
      setImmediate(() => {
        child.stdout.write(rawLines(events));
        if (unexpectedClose) child.emit('close', 1, null);
      });
      return child;
    },
  };
  return adb;
}

test('timed passive capture saves complete single-finger gesture', async () => {
  const data = await recordTouches(fakeStream(touchEvents()), context, { seconds: 0.03, log: () => {} });
  assert.equal(data.complete, true);
  assert.equal(data.gestures.length, 1);
  assert.equal(data.gestures[0].points[0].x, 10);
  assert.deepEqual(data.diagnostics, { events: 6, positionEvents: 2, frames: 2, touchStarts: 1, touchEnds: 1 });
});

test('capture with no touches cannot be replayed', async () => {
  const data = await recordTouches(fakeStream([]), context, { seconds: 0.02, log: () => {} });
  assert.equal(data.complete, false);
  assert.equal(data.gestures.length, 0);
  assert.match(data.error, /No touch events received/);
});

test('stopping with finger down invalidates recording', async () => {
  const data = await recordTouches(fakeStream(touchEvents().slice(0, 4)), context, { seconds: 0.02, log: () => {} });
  assert.equal(data.complete, false);
  assert.match(data.error, /finger still touching/);
});

test('disconnect invalidates even previously completed gestures', async () => {
  const data = await recordTouches(fakeStream(touchEvents(), { unexpectedClose: true }), context, { log: () => {} });
  assert.equal(data.gestures.length, 1);
  assert.equal(data.complete, false);
  assert.match(data.error, /unexpectedly/);
});

test('dropped input events are saved as failure, never retried', async () => {
  const data = await recordTouches(fakeStream([event(1000, 0, 3, 0)]), context, { log: () => {} });
  assert.equal(data.complete, false);
  assert.match(data.error, /dropped/);
});

test('Ctrl+C signal ends passive capture and saves completed actions', async () => {
  const controller = new AbortController();
  const adb = fakeStream(touchEvents());
  const pending = recordTouches(adb, context, { signal: controller.signal, log: message => {
    if (message.startsWith('Recorded gesture')) controller.abort();
  } });
  const data = await pending;
  assert.equal(data.complete, true);
  assert.equal(data.gestures.length, 1);
});

test('one-finger scrolling records movement until finger lifts', async () => {
  const base = touchEvents({ y: 900, duration: 500 });
  const scroll = [
    ...base.slice(0, 4),
    event(1200, 3, 0x36, 600), event(1200, 0, 0, 0),
    event(1400, 3, 0x36, 300), event(1400, 0, 0, 0),
    ...base.slice(4),
  ];
  const messages = [];
  const data = await recordTouches(fakeStream(scroll), context, { seconds: 0.03, log: message => messages.push(message) });
  assert.equal(data.complete, true);
  assert.equal(classify(data.gestures[0]), 'swipe');
  assert.equal(data.gestures[0].points.length, 4);
  assert.equal(data.diagnostics.touchStarts, 1);
  assert.equal(data.diagnostics.touchEnds, 1);
  assert.ok(messages.some(message => message.includes('(swipe)')));
});
