import { access, chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Adb } from './adb.js';
import { KEYBOARD_ID, keyboardCommand, requireKeyboard } from './text.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const [operation, ...args] = process.argv.slice(2);

async function main() {
  if (!['setup', 'restore'].includes(operation) || (args.length && (args.length !== 2 || args[0] !== '--serial'))) {
    throw new Error('Usage: node src/keyboard-setup.js setup|restore [--serial SERIAL]');
  }
  const adb = new Adb();
  const device = await adb.select(args[1]);
  const current = (await adb.shell(['settings', 'get', 'secure', 'default_input_method'])).trim();
  const ownKeyboard = current === KEYBOARD_ID || current === 'local.touchrecorder/local.touchrecorder.RecorderKeyboard';
  const directory = resolve(root, '.keyboard-state');
  const stateFile = resolve(directory, `${Buffer.from(device.serial).toString('base64url')}.local.json`);
  if (operation === 'restore') {
    const state = JSON.parse(await readFile(stateFile, 'utf8'));
    if (!ownKeyboard) throw new Error('Current keyboard changed manually; restore refused to avoid overwriting your choice.');
    if (state.serial !== device.serial || typeof state.previous !== 'string' || !/^[\w.]+\/[\w.]+$/.test(state.previous) || state.previous.startsWith('local.touchrecorder/')) {
      throw new Error('Invalid saved previous keyboard. Restore through Android keyboard settings.');
    }
    await keyboardCommand(adb, 'clear');
    await adb.shell(['ime', 'set', state.previous]);
    await adb.shell(['ime', 'disable', KEYBOARD_ID]);
    console.log(`Restored ${state.previous}. Helper capture cleared and keyboard disabled.`);
    return;
  }
  const apk = resolve(root, 'android/build/recorder-keyboard.apk');
  await access(apk).catch(async () => {
    console.log('Building missing helper APK automatically.');
    await import('../scripts/build-keyboard.js');
  });
  console.log(`Phone: ${device.serial}`);
  console.log('This installs and selects a local keyboard. During recording, text capture is enabled by default and typed text is saved as plain text on your Mac.');
  console.log('Do not use it for passwords, verification codes, payments, or private messages. The helper has no network permission.');
  console.log('Use npm run keyboard:restore afterward to restore your previous keyboard.');
  await mkdir(directory, { recursive: true, mode: 0o700 });
  if (!ownKeyboard) {
    if (!/^[\w.]+\/[\w.]+$/.test(current)) throw new Error('Cannot identify previous keyboard. Setup stopped before installation.');
    await writeFile(stateFile, `${JSON.stringify({ serial: device.serial, previous: current }, null, 2)}\n`, { mode: 0o600 });
    await chmod(stateFile, 0o600);
  } else await access(stateFile).catch(() => { throw new Error('Previous keyboard unknown. Switch back manually before setup.'); });
  await adb.command(['-s', device.serial, 'install', '-r', apk], { timeout: 60000 });
  await adb.shell(['ime', 'enable', KEYBOARD_ID]);
  await adb.shell(['ime', 'set', KEYBOARD_ID]);
  await requireKeyboard(adb);
  console.log('Keyboard ready. Text capture starts automatically with npm run record. No extra flag needed.');
}

main().catch(error => { console.error(`Error: ${error.message}`); process.exitCode = 1; });
