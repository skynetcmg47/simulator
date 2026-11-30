import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { parseArgs } from '../src/cli.js';
import { rawLines, recording, touchEvents } from './helpers.js';

const execute = promisify(execFile);

test('CLI defaults to preview and rejects malformed or repeated flags', () => {
  assert.deepEqual(parseArgs(['replay', 'demo.json']), { command: 'replay', filename: 'demo.json', execute: false });
  assert.equal(parseArgs(['replay', 'demo.json', '--execute']).execute, true);
  assert.equal(parseArgs(['record', 'demo.json', '--seconds', '0.1']).seconds, 0.1);
  for (const args of [
    ['record'], ['doctor', '--execute'], ['replay', 'demo.json', '--seconds', '10'],
    ['record', 'demo.json', '--seconds', '0'], ['record', 'demo.json', '--serial'],
    ['record', 'demo.json', '--seconds', '1', '--seconds', '2'],
    ['record', 'demo.json', '--touch-device', '/tmp/other'],
  ]) assert.throws(() => parseArgs(args));
});

test('offline preview never invokes ADB, even if ADB executable does not exist', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'android-recorder-test-'));
  try {
    const filename = join(directory, 'recording.json');
    await writeFile(filename, JSON.stringify(recording()));
    const { stdout } = await execute(process.execPath, ['src/cli.js', 'replay', filename], {
      env: { ...process.env, ADB_PATH: '/definitely/not/an/adb' },
    });
    assert.match(stdout, /1 taps/);
    assert.match(stdout, /Preview only/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('CLI --execute replays without stdin, confirmation or countdown', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'android-replay-test-'));
  try {
    const fakeAdb = join(directory, 'fake-adb.mjs');
    const filename = join(directory, 'capture.json');
    const commands = join(directory, 'commands.jsonl');
    const touchInfo = 'add device 1: /dev/input/event0\nname: "test touchscreen"\nABS_MT_SLOT\nABS_MT_TRACKING_ID\nABS_MT_POSITION_X : value 0, min 0, max 1000\nABS_MT_POSITION_Y : value 0, min 0, max 1000\nINPUT_PROP_DIRECT\n';
    await writeFile(filename, JSON.stringify(recording()));
    await writeFile(fakeAdb, `#!/usr/bin/env node
import { appendFileSync } from 'node:fs';
const args = process.argv.slice(2);
const command = args.at(-1);
appendFileSync(${JSON.stringify(commands)}, JSON.stringify(args) + '\\n');
if (args[0] === 'devices') console.log('List of devices attached\\nTEST_PHONE device model:Test');
else if (command === "'wm' 'size'") console.log('Physical size: 101x201');
else if (command === "'dumpsys' 'input'") console.log('SurfaceOrientation: 0');
else if (command === "'getevent' '-lp'") process.stdout.write(${JSON.stringify(touchInfo)});
else if (command === "'input'") console.log('tap swipe motionevent');
else if (command === "'input' 'touchscreen' 'tap' '10' '40'") {}
else { console.error('Unexpected ADB command: ' + command); process.exitCode = 1; }
`, { mode: 0o700 });
    const { stdout } = await execute(process.execPath, ['src/cli.js', 'replay', filename, '--execute'], {
      env: { ...process.env, ADB_PATH: fakeAdb }, timeout: 2500,
    });
    assert.match(stdout, /Playback finished/);
    assert.doesNotMatch(stdout, /Type REPLAY|3 seconds|interactive terminal/);
    const calls = (await readFile(commands, 'utf8')).trim().split('\n').map(line => JSON.parse(line));
    assert.equal(calls.filter(args => args.at(-1) === "'input' 'touchscreen' 'tap' '10' '40'").length, 1);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('CLI records synthetic physical touches with private permissions and refuses overwrite', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'android-recorder-test-'));
  try {
    const fakeAdb = join(directory, 'fake-adb.mjs');
    const filename = join(directory, 'capture.json');
    const touchInfo = 'add device 1: /dev/input/event0\nname: "test touchscreen"\nABS_MT_SLOT\nABS_MT_TRACKING_ID\nABS_MT_POSITION_X : value 0, min 0, max 1000\nABS_MT_POSITION_Y : value 0, min 0, max 1000\nINPUT_PROP_DIRECT\n';
    await writeFile(fakeAdb, `#!/usr/bin/env node
const args = process.argv.slice(2);
const command = args.at(-1);
if (args[0] === 'devices') console.log('List of devices attached\\nTEST_PHONE device model:Test');
else if (command === "'wm' 'size'") console.log('Physical size: 101x201');
else if (command === "'dumpsys' 'input'") console.log('SurfaceOrientation: 0');
else if (command === "'getevent' '-lp'") process.stdout.write(${JSON.stringify(touchInfo)});
else if (command.startsWith('exec getevent -t ') && args[3] === '-tt') {
  process.stdout.write(${JSON.stringify(rawLines(touchEvents()))});
  setInterval(() => {}, 1000);
} else { console.error('Unexpected ADB command: ' + command); process.exitCode = 1; }
`, { mode: 0o700 });
    const env = { ...process.env, ADB_PATH: fakeAdb };
    const { stdout } = await execute(process.execPath, ['src/cli.js', 'record', filename, '--touch-only', '--seconds', '0.3'], { env });
    const original = await readFile(filename, 'utf8');
    const data = JSON.parse(original);
    assert.equal(data.complete, true);
    assert.equal(data.gestures.length, 1);
    assert.equal(data.diagnostics.events, 6);
    assert.match(stdout, /Saved/);
    assert.equal((await stat(filename)).mode & 0o777, 0o600);
    await assert.rejects(execute(process.execPath, ['src/cli.js', 'record', filename, '--touch-only', '--seconds', '0.3'], { env }), /EEXIST/);
    assert.equal(await readFile(filename, 'utf8'), original);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
