package local.touchrecorder;

import android.inputmethodservice.InputMethodService;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.text.InputType;
import android.util.Base64;
import android.view.MotionEvent;
import android.view.View;
import android.view.inputmethod.EditorInfo;
import android.view.inputmethod.InputConnection;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.TextView;
import java.nio.charset.StandardCharsets;
import org.json.JSONArray;
import org.json.JSONObject;

public final class RecorderKeyboard extends InputMethodService {
    private static RecorderKeyboard instance;
    private static JSONArray events = new JSONArray();
    private static boolean recording;
    private static String failure;
    private static long heartbeat;
    private static long generation;
    private boolean shifted;
    private boolean symbols;
    private boolean password;
    private int session;
    private TextView banner;
    private LinearLayout root;

    private static long clock() { return SystemClock.uptimeMillis(); }

    private void emit(String kind, String text) {
        if (!recording) return;
        try {
            JSONObject event = new JSONObject().put("kind", kind).put("atMs", clock()).put("session", session);
            if (text != null) event.put("text", text);
            add(event);
        } catch (Exception error) { failure = "Cannot capture keyboard event."; }
    }

    private static void add(JSONObject event) {
        if (events.length() >= 10000) failure = "Keyboard event limit reached.";
        else events.put(event);
    }

    private void updateBanner() {
        if (banner != null) banner.setText(password ? "Password field blocked. Switch keyboard." : recording
            ? "RECORDING TEXT - no passwords or codes" : "Ready - text capture starts with recording");
    }

    @Override public void onCreate() { super.onCreate(); instance = this; }
    @Override public void onDestroy() {
        if (recording) failure = "Recorder keyboard stopped during capture.";
        recording = false;
        generation += 1;
        events = new JSONArray();
        instance = null;
        super.onDestroy();
    }
    @Override public boolean onEvaluateFullscreenMode() { return false; }

    @Override public void onStartInput(EditorInfo info, boolean restarting) {
        super.onStartInput(info, restarting);
        if (!restarting) session += 1;
        int variation = info.inputType & InputType.TYPE_MASK_VARIATION;
        int type = info.inputType & InputType.TYPE_MASK_CLASS;
        password = type == InputType.TYPE_CLASS_TEXT && (variation == InputType.TYPE_TEXT_VARIATION_PASSWORD
            || variation == InputType.TYPE_TEXT_VARIATION_VISIBLE_PASSWORD || variation == InputType.TYPE_TEXT_VARIATION_WEB_PASSWORD)
            || type == InputType.TYPE_CLASS_NUMBER && variation == InputType.TYPE_NUMBER_VARIATION_PASSWORD;
        if (password && recording) failure = "Password field focused. Recording stopped; do not record secrets.";
        if (!restarting) emit("focus", null);
        updateBanner();
    }

    @Override public View onCreateInputView() {
        root = new LinearLayout(this) {
            @Override public boolean dispatchTouchEvent(MotionEvent event) {
                if (recording && (event.getActionMasked() == MotionEvent.ACTION_UP || event.getActionMasked() == MotionEvent.ACTION_CANCEL)) {
                    try {
                        add(new JSONObject().put("kind", "keyboardTouch").put("startMs", event.getDownTime())
                            .put("endMs", event.getEventTime()).put("atMs", clock()));
                    } catch (Exception error) { failure = "Cannot capture keyboard touch."; }
                }
                return super.dispatchTouchEvent(event);
            }
        };
        root.setOrientation(LinearLayout.VERTICAL);
        root.setBackgroundColor(0xffe9edf0);
        drawKeys();
        return root;
    }

    private void drawKeys() {
        root.removeAllViews();
        banner = new TextView(this);
        banner.setTextColor(0xff9b2020);
        banner.setTextSize(13);
        banner.setPadding(12, 8, 12, 8);
        root.addView(banner);
        updateBanner();
        String[] rows = symbols ? new String[] { "1234567890", "@#$%&*()-+", "!\"':;/?.,_" }
            : new String[] { "qwertyuiop", "asdfghjkl", "zxcvbnm" };
        for (String characters : rows) {
            LinearLayout row = new LinearLayout(this);
            root.addView(row);
            for (int index = 0; index < characters.length(); index++) {
                String value = characters.substring(index, index + 1);
                if (shifted && !symbols) value = value.toUpperCase(java.util.Locale.ROOT);
                final String key = value;
                button(row, key, 1, () -> type(key));
            }
        }
        LinearLayout controls = new LinearLayout(this);
        root.addView(controls);
        button(controls, "Shift", 1, () -> { shifted = !shifted; drawKeys(); });
        button(controls, symbols ? "ABC" : "123", 1, () -> { symbols = !symbols; drawKeys(); });
        button(controls, "Space", 2, () -> type(" "));
        button(controls, "Del", 1, this::deleteKey);
        LinearLayout actions = new LinearLayout(this);
        root.addView(actions);
        button(actions, "Newline", 1, () -> type("\n"));
        button(actions, "Action", 1, this::editorAction);
        button(actions, "Hide", 1, () -> { emit("hide", null); requestHideSelf(0); });
        button(actions, "Keyboard", 1, () -> {
            if (recording) failure = "Keyboard picker opened during capture. Keep the recorder keyboard selected.";
            ((android.view.inputmethod.InputMethodManager) getSystemService(INPUT_METHOD_SERVICE)).showInputMethodPicker();
        });
    }

    private void button(LinearLayout row, String label, int weight, Runnable action) {
        Button button = new Button(this);
        button.setText(label);
        button.setTextSize(14);
        button.setAllCaps(false);
        button.setPadding(0, 0, 0, 0);
        button.setMinWidth(0);
        button.setMinimumWidth(0);
        button.setOnClickListener(view -> action.run());
        row.addView(button, new LinearLayout.LayoutParams(0, (int) (48 * getResources().getDisplayMetrics().density), weight));
    }

    private boolean ready() {
        return !password && getCurrentInputConnection() != null && isInputViewShown();
    }

    private void type(String text) {
        if (!ready()) return;
        if (getCurrentInputConnection().commitText(text, 1)) emit("edit", text);
        else if (recording) failure = "Text insertion rejected by Android.";
    }

    private void deleteKey() {
        if (!ready()) return;
        if (getCurrentInputConnection().deleteSurroundingTextInCodePoints(1, 0)) emit("delete", null);
        else if (recording) failure = "Deletion rejected by Android.";
    }

    private void editorAction() {
        if (!ready()) return;
        int action = getCurrentInputEditorInfo().imeOptions & EditorInfo.IME_MASK_ACTION;
        if (action == EditorInfo.IME_ACTION_NONE || action == EditorInfo.IME_ACTION_UNSPECIFIED) { type("\n"); return; }
        if (getCurrentInputConnection().performEditorAction(action)) emit("action", Integer.toString(action));
        else if (recording) failure = "Editor action rejected by Android.";
    }

    public static JSONObject command(String method, Bundle extras) throws Exception {
        JSONObject response = new JSONObject().put("ok", true).put("protocol", 1).put("recording", recording);
        if (method.equals("status")) {
            if (recording) heartbeat = clock();
            return response.put("running", instance != null);
        }
        if (method.equals("clear")) {
            recording = false; events = new JSONArray(); failure = null;
            generation += 1;
            if (instance != null) instance.updateBanner();
            return response;
        }
        if (method.equals("start")) {
            if (recording) return response.put("ok", false).put("error", "Another text capture is already active.");
            if (instance != null && instance.password) return response.put("ok", false).put("error", "Password fields cannot be recorded.");
            events = new JSONArray(); failure = null; recording = true;
            heartbeat = clock();
            final long capture = ++generation;
            Handler handler = new Handler(Looper.getMainLooper());
            handler.postDelayed(new Runnable() {
                @Override public void run() {
                    if (!recording || capture != generation) return;
                    if (clock() - heartbeat > 15000) {
                        recording = false; events = new JSONArray(); failure = "Host disconnected. Text capture cleared.";
                        if (instance != null) instance.updateBanner();
                    } else handler.postDelayed(this, 5000);
                }
            }, 5000);
            if (instance != null) instance.updateBanner();
            return response.put("atMs", clock());
        }
        if (method.equals("stop")) {
            if (!recording) return response.put("ok", false).put("error", "Text capture was interrupted or helper process restarted. Recording cannot be replayed.");
            recording = false;
            generation += 1;
            response.put("events", events);
            if (failure != null) response.put("ok", false).put("error", failure);
            events = new JSONArray(); failure = null;
            if (instance != null) instance.updateBanner();
            return response;
        }
        if (recording) return response.put("ok", false).put("error", "Cannot inject text while recording.");
        if (instance == null || !instance.ready()) return response.put("ok", false).put("error", "No visible recorder keyboard or editable field. Tap the intended field first.");
        if (method.equals("type")) {
            String payload = extras == null ? null : extras.getString("payload");
            if (payload == null) return response.put("ok", false).put("error", "Missing text payload.");
            String text = new String(Base64.decode(payload, Base64.DEFAULT), StandardCharsets.UTF_8);
            if (text.length() > 16384 || text.indexOf('\0') >= 0) return response.put("ok", false).put("error", "Invalid text payload.");
            return response.put("ok", instance.getCurrentInputConnection().commitText(text, 1));
        }
        if (method.equals("action")) {
            int action = Integer.parseInt(extras.getString("action"));
            if (action < 2 || action > 7) return response.put("ok", false).put("error", "Invalid editor action.");
            return response.put("ok", instance.getCurrentInputConnection().performEditorAction(action));
        }
        if (method.equals("hide")) { instance.requestHideSelf(0); return response; }
        return response.put("ok", false).put("error", "Unknown keyboard command.");
    }
}
