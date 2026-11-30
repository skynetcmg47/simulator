import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { KEYBOARD_ID, compileTextCapture, keyboardCommand, playbackSteps, requireKeyboard, resolveTextValues } from '../src/text.js';
import { validateRecording } from '../src/events.js';
import { replayTouches } from '../src/player.js';
import { parseArgs } from '../src/cli.js';
import { context, rawLines, recording, touchEvents } from './helpers.js';

const execute = promisify(execFile);
const reply = result => `Result: Bundle[{result=${Buffer.from(JSON.stringify({ ok: true, protocol: 1, ...result })).toString('base64')}}]`;
const textRecording = () => ({ ...recording(), version: 2, textSteps: [{ type: 'text', name: 'text1', text: 'Original name', startMs: 200, durationMs: 300 }] });
const gesture = startMs => ({ startMs, durationMs: 100, points: [{ atMs: 0, x: 10, y: 40 }, { atMs: 100, x: 10, y: 40 }] });

function fakeKeyboard() {
  const calls = [];
  return {
    calls,
    async context() { return context; },
    async display() { return context; },
    async input(args) { calls.push(['touch', ...args]); },
    async shell(args) {
      calls.push(args);
      if (args[0] === 'settings') return KEYBOARD_ID;
      if (args[0] === 'input') return 'tap swipe motionevent';
      if (args[0] === 'content') return reply({});
      throw new Error(`Unexpected command ${args}`);
    },
  };
}

test('text capture defaults on; touch-only opt-out and data flags are command scoped', () => {
  assert.equal(parseArgs(['record', 'new.json']).captureText, true);
  assert.equal(parseArgs(['record', 'new.json', '--text']).captureText, true);
  assert.equal(parseArgs(['record', 'new.json', '--touch-only']).captureText, false);
  assert.equal(parseArgs(['replay', 'new.json', '--data', 'values.json']).dataFile, 'values.json');
  for (const args of [
    ['replay', 'new.json', '--text'], ['record', 'new.json', '--data', 'values.json'],
    ['record', 'new.json', '--text', '--text'], ['replay', 'new.json', '--data'],
    ['record', 'new.json', '--text', '--touch-only'], ['record', 'new.json', '--touch-only', '--text'],
    ['record', 'new.json', '--touch-only', '--touch-only'], ['replay', 'new.json', '--touch-only'],
  ]) assert.throws(() => parseArgs(args));
});

test('captured letters and deletion become actual text; keyboard coordinate taps are removed', () => {
  const captured = compileTextCapture([0, 200, 400, 600, 900].map(gesture), 1000, { events: [
    { kind: 'focus', atMs: 1050, session: 1 },
    { kind: 'keyboardTouch', atMs: 1300, startMs: 1200, endMs: 1300 },
    { kind: 'edit', atMs: 1301, session: 1, text: 'H' },
    { kind: 'keyboardTouch', atMs: 1500, startMs: 1400, endMs: 1500 },
    { kind: 'edit', atMs: 1501, session: 1, text: 'x' },
    { kind: 'keyboardTouch', atMs: 1700, startMs: 1600, endMs: 1700 },
    { kind: 'delete', atMs: 1701, session: 1 },
  ] });
  assert.equal(captured.keyboardGesturesSkipped, 3);
  assert.deepEqual(captured.gestures.map(item => item.startMs), [0, 900]);
  assert.deepEqual(captured.textSteps, [{ type: 'text', name: 'text1', text: 'H', startMs: 301, durationMs: 400 }]);
  validateRecording({ ...recording(), ...captured, version: 2 });
});

test('navigation splits text bursts into different replacement variables', () => {
  const captured = compileTextCapture([gesture(0), gesture(500)], 1000, { events: [
    { kind: 'edit', atMs: 1200, session: 1, text: 'Page name' },
    { kind: 'edit', atMs: 1700, session: 2, text: 'Artist' },
    { kind: 'action', atMs: 1800, session: 2, text: '5' },
    { kind: 'hide', atMs: 1900, session: 2 },
  ] });
  assert.deepEqual(captured.textSteps.map(item => item.name ?? item.type), ['text1', 'text2', 'action', 'hide']);
});

test('text and editor action sharing a millisecond retain capture order', () => {
  const data = textRecording();
  data.textSteps = [
    { type: 'text', name: 'text1', text: 'Search', startMs: 200, durationMs: 0 },
    { type: 'action', action: 3, startMs: 200, durationMs: 0 },
    { type: 'hide', startMs: 200, durationMs: 0 },
  ];
  validateRecording(data);
  assert.deepEqual(playbackSteps(data).map(step => step.type), ['gesture', 'text', 'action', 'hide']);
});

test('text replay sends recorded editor actions and keyboard hide, not keyboard taps', async () => {
  const data = textRecording();
  data.textSteps.push({ type: 'action', action: 5, startMs: 600, durationMs: 0 }, { type: 'hide', startMs: 700, durationMs: 0 });
  const adb = fakeKeyboard();
  await replayTouches(adb, data, { sleep: async () => {}, log: () => {} });
  assert.deepEqual(adb.calls.filter(args => args[0] === 'content').map(args => args[5]), ['status', 'status', 'type', 'status', 'action', 'status', 'hide']);
  assert.equal(adb.calls.filter(args => args[0] === 'touch').length, 1);
});

test('bad clock matching, missing keyboard gestures and edits to old text fail closed', () => {
  assert.throws(() => compileTextCapture([gesture(0)], 1000, { events: [
    { kind: 'keyboardTouch', startMs: 5000, endMs: 5100 },
  ] }), /Cannot match/);
  assert.throws(() => compileTextCapture([gesture(0)], 1000, { events: [{ kind: 'delete', atMs: 1200 }] }), /pre-existing/);
  assert.throws(() => compileTextCapture([gesture(0)], 1000, { events: [{ kind: 'edit', atMs: 10, text: 'bad' }] }), /timestamps/);
  assert.throws(() => compileTextCapture([], null, { events: [] }), /No physical touches/);
});

test('version 2 validates names, Unicode, action IDs, overlaps and text-only captures', () => {
  validateRecording(textRecording());
  validateRecording({ ...textRecording(), gestures: [] });
  const data = textRecording();
  for (const change of [
    { name: '' }, { name: {} }, { text: 123 }, { text: '\0' }, { text: '\ud800' },
    { startMs: 50 }, { durationMs: -1 }, { type: 'unknown' }, { type: 'action', action: 9 },
  ]) {
    assert.throws(() => validateRecording({ ...data, textSteps: [{ ...data.textSteps[0], ...change }] }));
  }
  assert.throws(() => validateRecording({ ...data, textSteps: [...data.textSteps, { ...data.textSteps[0], startMs: 900 }] }), /duplicate/);
  assert.throws(() => validateRecording({ ...data, version: 1 }), /version 2/);
  assert.deepEqual(playbackSteps(data).map(step => step.type), ['gesture', 'text']);
});

test('replacement data uses defaults and rejects typos and bad values before any ADB access', async () => {
  assert.equal(resolveTextValues(textRecording()).get('text1'), 'Original name');
  assert.equal(resolveTextValues(textRecording(), { text1: '' }).get('text1'), '');
  for (const data of [{ typo: 'oops' }, { text1: 42 }, { text1: 'x'.repeat(16385) }, null, []]) {
    const adb = fakeKeyboard();
    await assert.rejects(replayTouches(adb, textRecording(), { data }));
    assert.deepEqual(adb.calls, []);
  }
});

test('Unicode, spaces, quotes, literal %s and shell characters travel losslessly as base64', async () => {
  const text = "Ti\u1ebfng Vi\u1ec7t \ud83d\ude80 ' \" %s ; $(echo no)\nline2";
  const adb = fakeKeyboard();
  const waits = [];
  await replayTouches(adb, textRecording(), { data: { text1: text }, sleep: async duration => waits.push(duration), log: () => {} });
  const insertions = adb.calls.filter(args => args[0] === 'content' && args[5] === 'type');
  assert.equal(insertions.length, 1);
  assert.equal(Buffer.from(insertions[0][7].slice('payload:s:'.length), 'base64').toString('utf8'), text);
  assert.equal(adb.calls.filter(args => args[0] === 'touch').length, 1);
  assert.deepEqual(waits, [0, 100, 100, 300]);
});

test('wrong keyboard fails before any phone touch; bridge failure stops without retry', async () => {
  const adb = fakeKeyboard();
  const original = adb.shell;
  adb.shell = async args => args[0] === 'settings' ? 'other/.Keyboard' : original(args);
  await assert.rejects(replayTouches(adb, textRecording()), /Select Touch Recorder Keyboard/);
  assert.equal(adb.calls.filter(args => args[0] === 'touch').length, 0);
  adb.shell = async args => args[0] === 'content' && args[5] === 'type' ? reply({ ok: false, error: 'No focused field' }) : original(args);
  await assert.rejects(replayTouches(adb, textRecording(), { sleep: async () => {}, log: () => {} }), /No focused field/);
  assert.equal(adb.calls.filter(args => args[0] === 'touch').length, 1);
});

test('bridge rejects missing, failed and incompatible helper responses', async () => {
  await assert.rejects(keyboardCommand({ shell: async () => 'No result found.' }, 'status'), /unavailable/);
  await assert.rejects(keyboardCommand({ shell: async () => reply({ ok: false, error: 'Password blocked' }) }, 'start'), /Password blocked/);
  await assert.rejects(keyboardCommand({ shell: async () => reply({ protocol: 2 }) }, 'status'), /rejected/);
  await requireKeyboard(fakeKeyboard());
});

test('text preview shows captured and replacement text without ADB or changing saved recording', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'text-preview-'));
  try {
    const filename = join(directory, 'recording.json');
    const dataFile = join(directory, 'values.json');
    const saved = JSON.stringify(textRecording());
    await writeFile(filename, saved);
    await writeFile(dataFile, JSON.stringify({ text1: 'New studio' }));
    const { stdout } = await execute(process.execPath, ['src/cli.js', 'replay', filename, '--data', dataFile], { env: { ...process.env, ADB_PATH: '/not/an/adb' } });
    assert.match(stdout, /Text text1: "New studio"/);
    assert.match(stdout, /Preview only/);
    assert.equal(await readFile(filename, 'utf8'), saved);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('CLI text recording strips keyboard taps, stores actual text and disarms helper', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'text-capture-'));
  try {
    const fakeAdb = join(directory, 'adb');
    const filename = join(directory, 'recording.json');
    const calls = join(directory, 'calls');
    const touchInfo = 'add device 1: /dev/input/event0\nname: "test touchscreen"\nABS_MT_SLOT : value 0, min 0, max 9\nABS_MT_TRACKING_ID : value 0, min 0, max 65535\nABS_MT_POSITION_X : value 0, min 0, max 1000\nABS_MT_POSITION_Y : value 0, min 0, max 1000\nINPUT_PROP_DIRECT\n';
    const events = [...touchEvents(), ...touchEvents({ start: 1300 })];
    await writeFile(fakeAdb, `#!/usr/bin/env node
import { appendFileSync } from 'node:fs';
const args = process.argv.slice(2);
const command = args.at(-1);
appendFileSync(${JSON.stringify(calls)}, command + '\\n');
if (args[0] === 'devices') console.log('List of devices attached\\nTEST_PHONE device model:Test');
else if (command === "'wm' 'size'") console.log('Physical size: 101x201');
else if (command === "'dumpsys' 'input'") console.log('SurfaceOrientation: 0');
else if (command === "'getevent' '-lp'") process.stdout.write(${JSON.stringify(touchInfo)});
else if (command.startsWith("'settings'")) console.log(${JSON.stringify(KEYBOARD_ID)});
else if (command.startsWith("'content'")) {
  console.log(command.endsWith("'stop'") ? ${JSON.stringify(reply({ events: [
    { kind: 'keyboardTouch', atMs: 1400, startMs: 1300, endMs: 1400 },
    { kind: 'edit', atMs: 1401, session: 1, text: 'Actual text' },
  ] }))} : ${JSON.stringify(reply({}))});
} else if (command.startsWith('exec getevent -t ')) {
  process.stdout.write(${JSON.stringify(rawLines(events))});
  setInterval(() => {}, 1000);
} else { console.error('Unexpected command: ' + command); process.exitCode = 1; }
`, { mode: 0o700 });
    await execute(process.execPath, ['src/cli.js', 'record', filename, '--seconds', '0.1'], { env: { ...process.env, ADB_PATH: fakeAdb } });
    const data = JSON.parse(await readFile(filename, 'utf8'));
    assert.equal(data.version, 2);
    assert.equal(data.complete, true);
    assert.equal(data.gestures.length, 1);
    assert.equal(data.textSteps[0].text, 'Actual text');
    assert.equal(data.diagnostics.keyboardGesturesSkipped, 1);
    assert.match(await readFile(calls, 'utf8'), /'--method' 'stop'/);
  } finally { await rm(directory, { recursive: true, force: true }); }
});
