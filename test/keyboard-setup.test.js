import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { KEYBOARD_ID } from '../src/text.js';

const execute = promisify(execFile);

test('setup builds missing APK, installs and selects keyboard without stdin; repeated setup preserves restore state', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'keyboard-setup-test-'));
  try {
    await mkdir(join(directory, 'src'));
    await mkdir(join(directory, 'scripts'));
    await writeFile(join(directory, 'package.json'), '{"type":"module"}');
    for (const filename of ['keyboard-setup.js', 'adb.js', 'text.js']) {
      await copyFile(join('src', filename), join(directory, 'src', filename));
    }
    const apk = join(directory, 'android/build/recorder-keyboard.apk');
    await writeFile(join(directory, 'scripts/build-keyboard.js'), `
import { mkdir, writeFile } from 'node:fs/promises';
await mkdir(${JSON.stringify(join(directory, 'android/build'))}, { recursive: true });
await writeFile(${JSON.stringify(apk)}, 'fake APK');
`);
    const currentFile = join(directory, 'current-keyboard');
    const original = 'original.keyboard/.Keyboard';
    await writeFile(currentFile, original);
    const fakeAdb = join(directory, 'fake-adb.mjs');
    const commandsFile = join(directory, 'commands.jsonl');
    const response = `Result: Bundle[{result=${Buffer.from(JSON.stringify({ ok: true, protocol: 1 })).toString('base64')}}]`;
    await writeFile(fakeAdb, `#!/usr/bin/env node
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
const args = process.argv.slice(2);
const command = args.at(-1);
appendFileSync(${JSON.stringify(commandsFile)}, JSON.stringify(args) + '\\n');
if (args[0] === 'devices') console.log('List of devices attached\\nTEST_SETUP device model:Test');
else if (args[2] === 'install') console.log('Success');
else if (command === "'settings' 'get' 'secure' 'default_input_method'") console.log(readFileSync(${JSON.stringify(currentFile)}, 'utf8'));
else if (command.startsWith("'ime' 'set' ")) writeFileSync(${JSON.stringify(currentFile)}, command.slice(13, -1));
else if (command.startsWith("'ime' 'enable' ") || command.startsWith("'ime' 'disable' ")) {}
else if (command.startsWith("'content' 'call' ")) console.log(${JSON.stringify(response)});
else { console.error('Unexpected ADB command: ' + command); process.exitCode = 1; }
`, { mode: 0o700 });
    const options = { cwd: directory, env: { ...process.env, ADB_PATH: fakeAdb }, timeout: 5000 };
    const { stdout } = await execute(process.execPath, ['src/keyboard-setup.js', 'setup'], options);
    assert.match(stdout, /Building missing helper APK automatically/);
    assert.match(stdout, /Keyboard ready/);
    assert.doesNotMatch(stdout, /Type INSTALL|interactive terminal/);
    assert.equal(await readFile(currentFile, 'utf8'), KEYBOARD_ID);
    const stateFile = join(directory, '.keyboard-state', `${Buffer.from('TEST_SETUP').toString('base64url')}.local.json`);
    const savedState = await readFile(stateFile, 'utf8');
    assert.equal(JSON.parse(savedState).previous, original);
    assert.equal((await stat(stateFile)).mode & 0o777, 0o600);
    await execute(process.execPath, ['src/keyboard-setup.js', 'setup'], options);
    assert.equal(await readFile(stateFile, 'utf8'), savedState);
    await execute(process.execPath, ['src/keyboard-setup.js', 'restore'], options);
    assert.equal(await readFile(currentFile, 'utf8'), original);
    const calls = (await readFile(commandsFile, 'utf8')).trim().split('\n').map(line => JSON.parse(line));
    assert.equal(calls.filter(args => args[2] === 'install').length, 2);
    assert.ok(calls.some(args => args.at(-1) === `'ime' 'disable' '${KEYBOARD_ID}'`));
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
