package ca.taibo.familyflow;

import android.annotation.SuppressLint;
import android.content.Context;
import android.content.res.ColorStateList;
import android.content.res.Configuration;
import android.graphics.Canvas;
import android.graphics.Paint;
import android.graphics.Path;
import android.graphics.RectF;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.graphics.drawable.RippleDrawable;
import android.os.SystemClock;
import android.text.format.DateFormat;
import android.view.Gravity;
import android.view.View;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

import java.util.Date;

/** The lock screen: why the tablet is locked, how full the bar is, and the way into Family Flow. */
@SuppressLint("ViewConstructor")
final class LockView extends ScrollView {
    interface Claim {
        void claim(TabletLock.Done done);
    }

    interface Behind {
        void behind();
    }

    interface Open {
        void open(String section);
    }

    // The app's Day and Night colours, from web/tokens.css.
    private static final int[] DAY = {0xfff5f6f3, 0xff1d2529, 0xff5b666b, 0xff23707f, 0xffffffff, 0xffeceee9, 0xffdfe3df, 0xffb3261e};
    private static final int[] NIGHT = {0xff12171a, 0xffeef2f1, 0xff9aa6aa, 0xff6cc3d2, 0xff0d1f23, 0xff242c30, 0xff2c363b, 0xfff2938c};
    private static final int SURFACE = 0, INK = 1, MUTED = 2, ACCENT = 3, ON_ACCENT = 4, SUNKEN = 5, LINE = 6, CRITICAL = 7;

    private static final long OPENING_MS = 20_000;

    private final float dp = getResources().getDisplayMetrics().density;
    private final TextView emoji;
    private final TextView title;
    private final TextView sub;
    private final Bar bar;
    private final TextView foot;
    private final TextView error;
    private final Button use;
    private final Button open;
    private final Claim claim;
    private final Behind behind;
    private boolean claiming;
    private long openingUntil;

    LockView(Context context, Claim claim, Open opener, Behind behind) {
        super(context);
        this.claim = claim;
        this.behind = behind;
        setFillViewport(true);
        LinearLayout column = new LinearLayout(context);
        column.setOrientation(LinearLayout.VERTICAL);
        column.setGravity(Gravity.CENTER);
        column.setPadding(px(32), px(48), px(32), px(48));
        addView(column, new LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.WRAP_CONTENT));
        emoji = text(72, false);
        emoji.setImportantForAccessibility(IMPORTANT_FOR_ACCESSIBILITY_NO);
        title = text(36, true);
        sub = text(18, false);
        bar = new Bar(context);
        foot = text(16, false);
        error = text(16, false);
        error.setAccessibilityLiveRegion(ACCESSIBILITY_LIVE_REGION_POLITE);
        use = button();
        use.setOnClickListener(v -> askForMinutes());
        open = button();
        open.setOnClickListener(v -> {
            // Opening the app can take many seconds on an old tablet. This view goes away once it's up.
            openingUntil = SystemClock.elapsedRealtime() + OPENING_MS;
            open.setEnabled(false);
            set(open, "Opening…");
            opener.open("today");
        });
        column.addView(emoji, wide(0));
        column.addView(title, wide(16));
        column.addView(sub, wide(4));
        LinearLayout.LayoutParams meter = new LinearLayout.LayoutParams(px(400), px(20));
        meter.topMargin = px(24);
        column.addView(bar, meter);
        column.addView(foot, wide(16));
        column.addView(error, wide(8));
        column.addView(use, action(24));
        column.addView(open, action(12));
    }

    @Override
    public void onWindowFocusChanged(boolean focused) {
        super.onWindowFocusChanged(focused);
        if (!focused) behind.behind();
    }

    /** Family Flow is on its way after a tap here. */
    boolean opening() {
        return SystemClock.elapsedRealtime() < openingUntil;
    }

    void paint(LockRules rules, LockRules.Why why) {
        boolean dark = why == LockRules.Why.BEDTIME
                || (getResources().getConfiguration().uiMode & Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES;
        int[] c = dark ? NIGHT : DAY;
        int toGo = Math.max(0, rules.limit - rules.barMinutes());
        boolean ready = why == LockRules.Why.EMPTY && rules.claimable > 0;
        switch (why) {
            case BEDTIME:
                words("🌙", "Good night, " + rules.name, rules.parentLocked ? "Locked by a parent too" : "The tablet is back at " + DateFormat.getTimeFormat(getContext()).format(new Date(rules.bedEndsAt())), "Minutes start fresh tomorrow.");
                break;
            case PARENT:
                words("🔒", "Locked by a parent", rules.name + "’s tablet", "Your stars still count. Ask a parent to unlock it.");
                break;
            default:
                if (ready) words("📱", minutes(rules.claimable) + " earned", rules.name + "’s tablet", toGo > 0 ? "Finish " + toGo + " more stars of tasks to fill the bar." : "The bar is full.");
                else if (rules.usedMinutes() > 0) words("⏳", "Time’s up", "You used " + minutes(rules.usedMinutes()) + " today", toGo > 0 ? "Earn " + toGo + " more stars and the tablet opens again." : "Fresh bar tomorrow. Stars from now on go to your savings.");
                else words("⭐", "Earn your tablet time", rules.name + "’s tablet", "1 star is 1 minute, up to " + rules.limit + " a day.");
        }
        setBackgroundColor(c[SURFACE]);
        title.setTextColor(c[INK]);
        sub.setTextColor(c[MUTED]);
        foot.setTextColor(c[INK]);
        error.setTextColor(c[CRITICAL]);
        bar.setVisibility(why == LockRules.Why.BEDTIME ? GONE : VISIBLE);
        bar.set(rules.usedShare(), rules.fullShare(), c[ACCENT], c[SUNKEN]);
        bar.setContentDescription(rules.barMinutes() + " of " + rules.limit + " minutes earned today");
        use.setVisibility(ready ? VISIBLE : GONE);
        set(use, "Use my " + minutes(rules.claimable));
        use.setEnabled(!claiming);
        paintButton(use, c, true);
        open.setEnabled(!opening());
        set(open, opening() ? "Opening…" : ready || why != LockRules.Why.EMPTY ? "Open Family Flow" : "See my tasks");
        paintButton(open, c, why == LockRules.Why.EMPTY && !ready);
        if (!ready) set(error, "");
        error.setVisibility(error.length() == 0 ? GONE : VISIBLE);
    }

    private void askForMinutes() {
        claiming = true;
        use.setEnabled(false);
        set(error, "");
        claim.claim(failed -> {
            claiming = false;
            use.setEnabled(true);
            set(error, failed == null ? "" : failed);
            error.setVisibility(failed == null ? GONE : VISIBLE);
        });
    }

    private static String minutes(int n) {
        return n == 1 ? "1 minute" : n + " minutes";
    }

    private void words(String picture, String big, String under, String last) {
        set(emoji, picture);
        set(title, big);
        set(sub, under);
        set(foot, last);
    }

    // It repaints every second; only a real change should lay out again or be read out.
    private static void set(TextView view, String text) {
        if (!text.contentEquals(view.getText())) view.setText(text);
    }

    private int px(float value) {
        return Math.round(value * dp);
    }

    private TextView text(int sp, boolean bold) {
        TextView view = new TextView(getContext());
        view.setTextSize(sp);
        view.setGravity(Gravity.CENTER);
        if (bold) view.setTypeface(Typeface.create("sans-serif-medium", Typeface.NORMAL));
        return view;
    }

    private Button button() {
        Button button = new Button(getContext(), null, 0, 0);
        button.setTextSize(18);
        button.setGravity(Gravity.CENTER);
        button.setTypeface(Typeface.create("sans-serif-medium", Typeface.NORMAL));
        button.setClickable(true);
        button.setFocusable(true);
        return button;
    }

    private void paintButton(Button button, int[] c, boolean primary) {
        int key = java.util.Arrays.hashCode(c) * 31 + (primary ? 1 : 0);
        if (Integer.valueOf(key).equals(button.getTag())) return;
        button.setTag(key);
        GradientDrawable shape = new GradientDrawable();
        shape.setCornerRadius(px(28));
        shape.setColor(primary ? c[ACCENT] : c[SURFACE]);
        shape.setStroke(px(1), primary ? c[ACCENT] : c[LINE]);
        button.setBackground(new RippleDrawable(ColorStateList.valueOf(0x33808080), shape, null));
        button.setTextColor(primary ? c[ON_ACCENT] : c[INK]);
    }

    private LinearLayout.LayoutParams wide(int top) {
        LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        params.topMargin = px(top);
        return params;
    }

    private LinearLayout.LayoutParams action(int top) {
        LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(px(300), px(56));
        params.topMargin = px(top);
        return params;
    }

    /** The tablet bar: used minutes pale, minutes still to use solid. */
    private static final class Bar extends View {
        private final Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Path round = new Path();
        private final RectF box = new RectF();
        private float used;
        private float full;
        private int accent;
        private int sunken;

        Bar(Context context) {
            super(context);
        }

        void set(float used, float full, int accent, int sunken) {
            if (this.used == used && this.full == full && this.accent == accent && this.sunken == sunken) return;
            this.used = used;
            this.full = full;
            this.accent = accent;
            this.sunken = sunken;
            invalidate();
        }

        @Override
        protected void onDraw(Canvas canvas) {
            float w = getWidth();
            float h = getHeight();
            box.set(0, 0, w, h);
            round.reset();
            round.addRoundRect(box, h / 2, h / 2, Path.Direction.CW);
            canvas.clipPath(round);
            canvas.drawColor(sunken);
            paint.setColor(accent);
            canvas.drawRect(w * used, 0, w * full, h, paint);
            paint.setAlpha(100);
            canvas.drawRect(0, 0, w * used, h, paint);
        }
    }
}
