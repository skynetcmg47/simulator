import { mkdir, open, readFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { pathToFileURL } from 'node:url';
import { Adb, assertSameContext } from './adb.js';
import { recordTouches } from './recorder.js';
import { describeRecording, replayTouches } from './player.js';
import { resolveTextValues } from './text.js';

const help = `Android touchscreen recorder (no browser inspection)

  npm run doctor -- [--serial SERIAL] [--touch-device /dev/input/eventN]
  npm run keyboard:build
  npm run keyboard:setup
  npm run record -- recordings/demo.json [--touch-only] [--seconds 30] [--serial SERIAL]
  npm run replay -- recordings/demo.json
  npm run replay -- recordings/demo.json [--data inputs.local.json] --execute [--serial SERIAL]
  npm run keyboard:restore

Record physical phone touches; press Enter or Ctrl+C to save after lifting finger.
Replay defaults to an offline preview. --execute starts immediately without prompts.
No root, browser connection, screenshots, credentials, or automatic retries.
Keep screen size/orientation fixed. Text capture is enabled by default with the
helper keyboard. --touch-only records coordinates without capturing text.
`;

export function parseArgs(argv) {
  if (!argv.length || ['help', '--help', '-h'].includes(argv[0])) return { command: 'help' };
  const [command, ...rest] = argv;
  if (!['doctor', 'record', 'replay'].includes(command)) throw new Error('Unknown command. Run npm run doctor -- --help.');
  const options = { command, execute: false };
  if (command === 'record') options.captureText = true;
  const seen = new Set();
  for (let index = 0; index < rest.length; index += 1) {
    const argument = rest[index];
    if (argument === '--help') return { command: 'help' };
    if (argument === '--execute' && command === 'replay' && !seen.has(argument)) {
      seen.add(argument);
      options.execute = true;
    } else if (['--text', '--touch-only'].includes(argument) && command === 'record' && !seen.has('--text') && !seen.has('--touch-only')) {
      seen.add(argument);
      options.captureText = argument !== '--touch-only';
    } else if (['--serial', '--touch-device', '--seconds', '--data'].includes(argument) && !seen.has(argument)) {
      seen.add(argument);
      const value = rest[++index];
      if (!value || value.startsWith('-')) throw new Error(`${argument} requires a value.`);
      if (argument === '--serial') options.serial = value;
      if (argument === '--touch-device') options.touchPath = value;
      if (argument === '--seconds') options.seconds = Number(value);
      if (argument === '--data') options.dataFile = value;
    } else if (!argument.startsWith('-') && !options.filename && command !== 'doctor') {
      options.filename = argument;
    } else {
      throw new Error(`Invalid or repeated argument: ${argument}`);
    }
  }
  if (command !== 'doctor' && !options.filename) throw new Error('Recording JSON filename required.');
  if (options.touchPath && !/^\/dev\/input\/event\d+$/.test(options.touchPath)) throw new Error('Invalid --touch-device path.');
  if (seen.has('--seconds') && (command !== 'record' || !Number.isFinite(options.seconds) || options.seconds <= 0 || options.seconds > 86400)) {
    throw new Error('--seconds must be 0-86400 (exclusive of zero), and is only valid for record.');
  }
  if (command === 'replay' && options.touchPath) throw new Error('Replay uses recorded touchscreen; --touch-device is only for doctor/record.');
  if (options.dataFile && command !== 'replay') throw new Error('--data is only valid for replay.');
  return options;
}

function printSummary(recording, values) {
  const summary = describeRecording(recording);
  console.log(`Device: ${recording.device.serial}; ${recording.device.width}x${recording.device.height}; rotation ${recording.device.rotation}`);
  console.log(`Gestures: ${summary.gestures} (${summary.tap} taps, ${summary.hold} holds, ${summary.swipe} swipes, ${summary.path} curved paths)`);
  console.log(`Recorded timeline: ${(summary.durationMs / 1000).toFixed(2)} s; playback timing is approximate.`);
  for (const step of recording.textSteps ?? []) {
    if (step.type === 'text') console.log(`Text ${step.name}: ${JSON.stringify(values?.get(step.name) ?? step.text)}`);
  }
  if (summary.path) console.log('Curved paths use separate Android motion commands and can replay substantially slower.');
}

export async function main(argv = process.argv.slice(2)) {
  const options = parseArgs(argv);
  if (options.command === 'help') return console.log(help);
  let recording;
  let data;
  if (options.command === 'replay') {
    recording = JSON.parse(await readFile(options.filename, 'utf8'));
    if (options.dataFile) data = JSON.parse(await readFile(options.dataFile, 'utf8'));
    const values = resolveTextValues(recording, data);
    printSummary(recording, values);
    if (!options.execute) return console.log('Preview only. No ADB access or phone input. Add --execute for immediate playback without confirmation.');
  }
  const controller = new AbortController();
  const interrupt = () => controller.abort(new Error('Stopped by user.'));
  process.on('SIGINT', interrupt);
  const adb = new Adb({ signal: options.command === 'record' ? undefined : controller.signal });
  let terminal;
  try {
    const device = await adb.select(options.serial ?? recording?.device.serial);
    const context = await adb.context(options.touchPath ?? recording?.device.touch.path);
    if (options.command === 'replay') assertSameContext(recording.device, context);
    if (options.command === 'doctor') {
      console.log(`Connected: ${device.model || 'Android'} (${device.serial})`);
      console.log(`Display: ${context.width}x${context.height}; rotation ${context.rotation}`);
      console.log(`Touchscreen: ${context.touch.path} (${context.touch.name})`);
      console.log(`Raw range: X ${context.touch.x.min}-${context.touch.x.max}; Y ${context.touch.y.min}-${context.touch.y.max}`);
      console.log('Touchscreen discovered. Recording stream permission is checked when recording starts.');
      return;
    }
    if (options.command === 'record') {
      controller.signal.throwIfAborted();
      await mkdir(dirname(options.filename), { recursive: true });
      const file = await open(options.filename, 'wx', 0o600);
      try {
        if (process.stdin.isTTY) {
          terminal = createInterface({ input: process.stdin, output: process.stdout });
          terminal.on('line', interrupt);
          terminal.on('SIGINT', interrupt);
        } else if (!options.seconds) {
          throw new Error('Interactive terminal required, or supply --seconds.');
        }
        console.log(`Recording physical touches on ${context.touch.path}. Taps and one-finger scrolling are allowed.`);
        console.log(options.captureText
          ? 'TEXT CAPTURE ON: use Touch Recorder Keyboard. Actual text is saved. Start with empty fields; do not move cursor or switch keyboards.'
          : 'Touch-only mode: keyboard taps are coordinates, NOT actual text. Omit --touch-only for default text capture.');
        console.log('Do not enter passwords, private messages, or verification codes.');
        console.log('Lift finger, then press Enter or Ctrl+C to stop and save.');
        recording = await recordTouches(adb, context, { signal: controller.signal, seconds: options.seconds, captureText: options.captureText });
        await file.writeFile(`${JSON.stringify(recording, null, 2)}\n`, 'utf8');
      } finally {
        await file.close();
      }
      console.log(`Saved ${options.filename}`);
      console.log(`Touch events: ${recording.diagnostics.events}; starts: ${recording.diagnostics.touchStarts}; releases: ${recording.diagnostics.touchEnds}; frames: ${recording.diagnostics.frames}`);
      if (!recording.complete) {
        throw new Error(recording.error ?? 'No complete gestures recorded; this file cannot be replayed.');
      }
      printSummary(recording);
      return;
    }
    console.log('Restore the exact starting screen on the phone. Keep it unlocked and do not touch it during replay.');
    console.log('Every recorded tap will run, including any submit, purchase, or delete action you recorded.');
    console.log('Playback starts now without confirmation. Ctrl+C stops future commands; completed actions cannot be undone.');
    await replayTouches(adb, recording, { signal: controller.signal, data });
    console.log('Playback finished. Inspect phone before another run.');
  } finally {
    terminal?.close();
    process.removeListener('SIGINT', interrupt);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => {
    console.error(`Error: ${error.message}`);
    process.exitCode = 1;
  });
}
