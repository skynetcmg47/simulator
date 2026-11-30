# Android touch recorder

Record actions performed with your finger on a physical Android phone, then
replay their screen coordinates through ADB. No Chrome connection, DOM inspection,
browser automation, screenshots, screen reading, or app-specific logic.
The Mac's mouse and keyboard are never controlled. Text capture is on by default and records
actual characters through a local Android helper keyboard, without reading the
browser or inspecting fields.

## Requirements

- Node.js 22+; no npm dependencies or install step.
- Android platform-tools (`adb`) on PATH, or set `ADB_PATH` to its executable.
- USB debugging enabled; approve the Mac on the unlocked phone.
- A readable Type B multitouch input device (`getevent`). Some production phones
  deny raw event access. This tool stops rather than rooting the phone or changing
  permissions. Playback uses Android `input`, not raw device writes.

## Usage

1. Check connection and discover touchscreen (read-only):

   ```sh
   npm run doctor
   ```

2. Put phone on the starting screen. Start recording, then perform your actions
   **directly on the phone** with one finger:

   ```sh
   npm run record -- recordings/demo.json
   ```

   Lift your finger, then press Enter or Ctrl+C in the Mac terminal to save.
   Recording is passive: it does not send taps, type, or change the current app.
   Use `--seconds 30` for a timed recording. Existing files are never overwritten.

   One-finger scrolling is allowed. The terminal prints `Touch stream active`
   after receiving the first raw event, then `Recorded gesture ... (swipe)`
   after you lift your finger. Movement is one gesture, not one gesture per pixel.

3. Preview saved recording without connecting to ADB:

   ```sh
   npm run replay -- recordings/demo.json
   ```

4. Restore the same starting screen manually. Keep phone unlocked. Execute once:

   ```sh
   npm run replay -- recordings/demo.json --execute
   ```

   Playback starts immediately without prompts or a countdown. You can use
   other Mac applications during playback; do not use the phone simultaneously.
   Ctrl+C stops subsequent commands. Already-sent commands may still complete;
   there is no rollback. Playback is never retried automatically.

Select a device explicitly when several are connected:

```sh
npm run doctor -- --serial YOUR_SERIAL
npm run record -- recordings/demo.json --serial YOUR_SERIAL
```

`doctor` lists the chosen direct touchscreen. If discovery is ambiguous, use
`--touch-device /dev/input/eventN` with `doctor` or `record`. Do not choose a
touchpad, fingerprint sensor, or hardware-key device. Replay pins the recorded
serial, touchscreen identity, axis ranges, display size, and orientation.

## Record Actual Text

Touch-only recordings, including existing `recordings/demo.json`, do not contain
letters. They cannot be converted back into text. Make a new recording with the
helper keyboard to capture text and change it between runs.

1. Build the helper APK locally. Requires a JDK (`javac`, `jar`, `keytool`) and
   Android SDK platforms/build-tools. Uses `ANDROID_HOME`, `ANDROID_SDK_ROOT`, or
   `~/Library/Android/sdk`. No Gradle or dependency download needed:

   ```sh
   npm run keyboard:build
   ```

2. Install and select the helper on the connected phone:

   ```sh
   npm run keyboard:setup
   ```

   Setup installs and selects the keyboard immediately, without prompts. It
   builds the APK automatically if missing. This changes the phone keyboard,
   not Chrome. Setup saves the previous keyboard for restoration. With several
   phones, supply `-- --serial YOUR_SERIAL` to setup and restore.

3. Open the starting screen manually, then record to a **new filename**:

   ```sh
   npm run record -- recordings/with-text.json
   ```

   Tap fields and type on **Touch Recorder Keyboard** on the phone. Actual text is
   saved as `text1`, `text2`, etc.; keyboard-coordinate gestures are removed so
   replay will not type twice. Shift, numbers, basic punctuation, Space, Del,
   Newline, Action, and Hide are available. Action performs the field's Android
   editor action (for example Next, Search, or Done); it may submit a form.
   Lift your finger and press Enter on the Mac to save.

   Start with empty fields. Do not move the cursor, select existing text, use
   voice input, paste, or switch keyboards during capture. Backspace only edits
   text typed in the current uninterrupted typing burst; attempts to delete
   pre-existing text invalidate the recording. The helper does not read field
   contents. Its on-screen keys support English letters, digits, and basic
   punctuation; it is not a full Gboard replacement or Vietnamese input method.

4. Preview, including the actual captured text, without touching the phone:

   ```sh
   npm run replay -- recordings/with-text.json
   ```

   For different text, create `inputs.local.json` using the variable names shown
   in preview. Omitted variables keep their recorded values; unknown names and
   non-string values are rejected before playback:

   ```json
   {
     "text1": "New Studio",
     "text2": "Artist"
   }
   ```

   ```sh
   npm run replay -- recordings/with-text.json --data inputs.local.json
   npm run replay -- recordings/with-text.json --data inputs.local.json --execute
   ```

   `--execute` starts immediately without confirmation. Keep the helper selected,
   restore the same starting screen with empty fields, and inspect the preview
   first. Replacement text supports Unicode (including Vietnamese), spaces,
   punctuation, and newlines through Android `InputConnection.commitText`, not
   `adb input text`. Text is inserted at the current cursor/selection; fields
   are not automatically cleared. Maximum 16384 UTF-16 code units per variable.

5. After recording/replay, restore the previous keyboard and clear capture data:

   ```sh
   npm run keyboard:restore
   ```

The helper requests no network permission. Text capture starts automatically
with recording unless `--touch-only` is supplied. The helper rejects Android
password fields, buffers events in memory, and clears
them when capture stops. A heartbeat clears capture if the host stops responding
for about 15-20 seconds. If a previous recording process crashed, restore the
keyboard before starting over. The bridge accepts only the authorized ADB shell,
root, or the helper's own UID; other apps cannot request typing or captured text.
Do not record passwords, codes, payment details, or private messages. Unmarked
secret fields cannot be detected without inspecting the app, which this tool
does not do. Recording JSON and preview output contain plain text.

Text capture matches Android keyboard-touch timestamps to the raw touch stream.
If matching fails, capture is invalidated instead of replaying duplicate keys.
Typing bursts replay as one text insertion, retaining the recorded typing time
as a pause afterward. Intermediate keystrokes, suggestions, validation callbacks,
and autocomplete behavior are not reproduced exactly. Different replacement text
can also change layouts and suggestion positions; coordinate targets remain blind.

## What Gets Recorded

Each completed single-finger gesture stores its start time, duration, and full
screen-coordinate path with relative timestamps. Raw sensor ranges are converted
to screen pixels using the recorded display rotation. Idle time before the first
touch is omitted; gaps between gestures are preserved. Hardware keys, hover,
mouse movements on the Mac, and other keyboards' text are not recorded. With
`--touch-only`, even the helper keyboard's keys remain coordinate-only gestures.

Taps, holds, straight swipes, and curved paths are supported. Pinch/multitouch,
dropped events, missing coordinates, stream disconnects, and detected display
changes invalidate a recording instead of silently producing partial playback.
An incomplete recording is saved for diagnosis, but cannot be replayed. Lift
your finger before starting and stopping. Keep orientation and display size
fixed throughout; display changes are polled every two seconds, not continuously.

## Replay limits

- Coordinate replay is blind. It does not know which app is open, whether a page
  loaded, whether a checkpoint appeared, or which button is under a coordinate.
  It cannot prevent Facebook checkpoints. Handle them manually and stop playback.
- Taps/holds/straight swipes use native Android `input tap`/`input swipe`.
  Straight-line classification tolerates four pixels of jitter. Original swipe
  velocity profiles and exact tap durations are not reproduced.
- Curved or reversing paths keep their point sequence using `input motionevent`.
  That command must be supported by the phone. Separate Android commands add
  overhead: curves can replay substantially slower. This is not frame-accurate
  gesture or game automation. Screen-size checks also add overhead between actions.
- Android command acceptance is not confirmation that the intended UI action
  succeeded. Start with harmless taps/swipes, not creation or submission.
- Text capture is enabled by default and requires the helper keyboard. The old
  `--text` flag still works but is unnecessary. `--touch-only` opts out of text
  capture and records keyboard coordinates instead of characters.
- Every recorded submit/delete/purchase tap is replayed if you authorize execution.
  Record navigation and field entry only while testing; exclude final submissions.

## Troubleshooting capture

- `No touch events received`: the reader received no input, not a rejected scroll.
  Confirm you used the physical phone while recording. Check the selected event
  device with `npm run doctor`; do not choose a touchpad. A five-second notice
  warns when the stream remains silent. The reader forces an ADB pseudo-terminal
  so older `getevent` builds flush output instead of buffering it in a pipe.
- `No complete finger-down/up sequence`: events arrived, but no full gesture was
  decoded. Lift your finger before starting, scroll once, lift it, and stop.
- Recording JSON includes event, position, frame, touch-start, and touch-release
  counters under `diagnostics`. Zero events and undecodable events are separate
  failures. Do not overwrite an old file when retrying; choose a fresh filename.

## Privacy

Never enter passwords, payment details, or verification codes while recording.
Keyboard coordinates can reveal typed information; default recording also stores actual
typed text and displays it in previews. Recordings stay local, are
created with mode `0600`, and are ignored by Git. They include the device serial
and interaction timing. Earlier diagnostic captures, if present in `captures/`,
are also ignored; this recorder does not create or read screenshots.

## Development

```sh
npm test
npm run check
```

Tests use synthetic touch streams and mocked ADB. They never inject real touches.
