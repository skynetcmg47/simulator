import { createInterface } from 'node:readline';
import { TouchDecoder, classify, parseEvent, validateRecording } from './events.js';
import { assertSameContext } from './adb.js';
import { compileTextCapture, keyboardCommand, requireKeyboard } from './text.js';

export async function recordTouches(adb, context, { signal, seconds, captureText = false, log = console.log } = {}) {
  signal?.throwIfAborted();
  if (captureText) {
    await requireKeyboard(adb);
    await keyboardCommand(adb, 'start');
  }
  const decoder = new TouchDecoder(context);
  let child;
  try {
    child = adb.stream(context.touch.path);
  } catch (error) {
    if (captureText) await keyboardCommand(adb, 'clear').catch(() => {});
    throw error;
  }
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
  const diagnostics = { events: 0, positionEvents: 0, frames: 0, touchStarts: 0, touchEnds: 0 };
  let failure;
  let requestedStop = false;
  let stderr = '';
  let checking = false;
  const stop = error => {
    failure ??= error;
    requestedStop = true;
    child.kill('SIGTERM');
  };
  const stopped = () => stop();
  signal?.addEventListener('abort', stopped, { once: true });
  child.stderr.on('data', data => { stderr = (stderr + data.toString()).slice(-4000); });
  const closed = new Promise(resolve => {
    child.once('error', error => { failure ??= error; resolve(); });
    child.once('close', (code, childSignal) => {
      if (!requestedStop) failure ??= new Error(`Touch stream ended unexpectedly (${code ?? childSignal}). ${stderr.trim()}`);
      resolve();
    });
  });
  lines.on('line', line => {
    if (requestedStop || !line.trim()) return;
    const event = parseEvent(line);
    if (!event) return stop(new Error(`Unrecognized touch event output: ${line.slice(0, 180)}`));
    try {
      diagnostics.events += 1;
      if (event.type === 3 && [0x35, 0x36].includes(event.code)) diagnostics.positionEvents += 1;
      if (event.type === 0 && event.code === 0) diagnostics.frames += 1;
      if (event.type === 3 && event.code === 0x39) {
        if (event.value === 0xffffffff) diagnostics.touchEnds += 1;
        else diagnostics.touchStarts += 1;
      }
      if (diagnostics.events === 1) log('Touch stream active: input events received. One-finger scrolling is supported.');
      const count = decoder.gestures.length;
      decoder.feed(event);
      if (decoder.gestures.length > count) {
        const gesture = decoder.gestures.at(-1);
        log(`Recorded gesture ${decoder.gestures.length} (${classify(gesture)}): ${gesture.points.length} points, ${gesture.durationMs} ms`);
      }
      if (decoder.gestures.length > 10000) stop(new Error('Gesture limit reached.'));
    } catch (error) {
      stop(error);
    }
  });
  const watcher = setInterval(async () => {
    if (checking || requestedStop) return;
    checking = true;
    try {
      const display = await adb.display();
      for (const key of ['width', 'height', 'rotation']) {
        if (display[key] !== context[key]) throw new Error('Display changed during recording. Keep orientation/size fixed.');
      }
      if (captureText) await requireKeyboard(adb);
    } catch (error) {
      if (!requestedStop) stop(error);
    } finally {
      checking = false;
    }
  }, 2000);
  const idleNotice = setTimeout(() => {
    if (!requestedStop && diagnostics.events === 0) {
      log(`No touch events received yet from ${context.touch.path}. Scroll directly on the phone; if nothing appears, stop and check the input device.`);
    }
  }, 5000);
  const timer = seconds ? setTimeout(stopped, seconds * 1000) : null;
  try {
    if (signal?.aborted) stop();
    await closed;
    if (!failure) assertSameContext(context, await adb.context(context.touch.path));
  } catch (error) {
    failure ??= error;
  } finally {
    clearInterval(watcher);
    clearTimeout(idleNotice);
    clearTimeout(timer);
    signal?.removeEventListener('abort', stopped);
    lines.close();
  }
  if (decoder.incomplete) failure ??= new Error('Stopped with finger still touching screen. Recording is incomplete.');
  let captured;
  if (captureText) {
    try {
      captured = await keyboardCommand(adb, 'stop');
      await requireKeyboard(adb);
    } catch (error) {
      failure ??= error;
    }
  }
  if (!failure && decoder.gestures.length === 0) {
    failure = new Error(diagnostics.events === 0
      ? `No touch events received from ${context.touch.path}. Scrolling is supported; check the selected input device or raw-event access.`
      : `Received ${diagnostics.events} events but no complete finger-down/up sequence. Lift finger before starting and stopping.`);
  }
  const recording = {
    version: captureText ? 2 : 1,
    complete: !failure && decoder.gestures.length > 0,
    recordedAt: new Date().toISOString(),
    device: context,
    gestures: decoder.gestures,
    diagnostics,
    ...(failure ? { error: failure.message } : {}),
  };
  if (captureText && !failure) {
    try {
      const result = compileTextCapture(decoder.gestures, decoder.origin, captured);
      recording.gestures = result.gestures;
      recording.textSteps = result.textSteps;
      diagnostics.keyboardGesturesSkipped = result.keyboardGesturesSkipped;
    } catch (error) {
      recording.complete = false;
      recording.error = error.message;
    }
  }
  if (recording.complete) {
    try {
      validateRecording(recording);
    } catch (error) {
      recording.complete = false;
      recording.error = error.message;
    }
  }
  return recording;
}
