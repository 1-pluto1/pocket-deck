#!/usr/bin/env node
/**
 * Patches the generated Capacitor Android project (apps/web/android) for first-class
 * Android 10-16 (including Android 15 API 35 Edge-to-Edge) UX:
 *   1. WindowInsetsCompat listener for status bar, camera cutout, nav bar, and IME keyboard
 *   2. Live Light/Dark status & navigation bar color + icon contrast bridge (PocketDeckAndroid)
 *   3. Native Android back-gesture integration with PocketDeck's SPA back stack
 *   4. WebView textZoom lock (100%) & overscroll disable for crisp mobile layout
 *   5. Pluto sketch-paper VectorDrawable adaptive launcher icon & splash background
 *   6. Root package.json version -> Android versionCode / versionName sync
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const androidDir = path.resolve(process.argv[2] || 'apps/web/android');
const appSrcMain = path.join(androidDir, 'app/src/main');

if (!fs.existsSync(appSrcMain)) {
  console.error(`Android project not found at ${appSrcMain}`);
  process.exit(1);
}

// 1. Patch AndroidManifest.xml (cleartext, adjustResize, full configChanges)
const manifestPath = path.join(appSrcMain, 'AndroidManifest.xml');
let manifest = fs.readFileSync(manifestPath, 'utf8');
if (!manifest.includes('android:usesCleartextTraffic')) {
  manifest = manifest.replace('<application', '<application\n        android:usesCleartextTraffic="true"');
}
if (!manifest.includes('android:windowSoftInputMode')) {
  manifest = manifest.replace(
    '<activity',
    '<activity\n            android:windowSoftInputMode="adjustResize"',
  );
} else {
  manifest = manifest.replace(
    /android:windowSoftInputMode="[^"]*"/,
    'android:windowSoftInputMode="adjustResize"',
  );
}
if (manifest.includes('android:configChanges=')) {
  manifest = manifest.replace(
    /android:configChanges="[^"]*"/,
    'android:configChanges="orientation|keyboardHidden|keyboard|screenSize|locale|smallestScreenSize|screenLayout|uiMode|navigation"',
  );
}
fs.writeFileSync(manifestPath, manifest, 'utf8');
console.log('[patch-android] Patched AndroidManifest.xml');

// 2. Patch MainActivity.java
const mainActivityPath = path.join(appSrcMain, 'java/dev/pocketdeck/app/MainActivity.java');
fs.mkdirSync(path.dirname(mainActivityPath), { recursive: true });

const mainActivityJava = `package dev.pocketdeck.app;

import android.content.res.Configuration;
import android.graphics.Color;
import android.os.Bundle;
import android.view.View;
import android.view.Window;
import android.webkit.JavascriptInterface;
import android.webkit.WebSettings;
import android.webkit.WebView;
import androidx.activity.OnBackPressedCallback;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    private View rootContentView;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        Window window = getWindow();
        WindowCompat.setDecorFitsSystemWindows(window, false);

        rootContentView = findViewById(android.R.id.content);
        if (rootContentView != null) {
            ViewCompat.setOnApplyWindowInsetsListener(rootContentView, (v, windowInsets) -> {
                Insets bars = windowInsets.getInsets(
                    WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout()
                );
                Insets ime = windowInsets.getInsets(WindowInsetsCompat.Type.ime());
                int bottomInset = Math.max(bars.bottom, ime.bottom);
                v.setPadding(bars.left, bars.top, bars.right, bottomInset);

                boolean imeVisible = windowInsets.isVisible(WindowInsetsCompat.Type.ime());
                WebView webView = getBridge() != null ? getBridge().getWebView() : null;
                if (webView != null) {
                    webView.evaluateJavascript(
                        "document.documentElement.dataset.imeOpen='" + (imeVisible ? "1" : "0") + "'",
                        null
                    );
                }
                return WindowInsetsCompat.CONSUMED;
            });
            ViewCompat.requestApplyInsets(rootContentView);
        }

        boolean isSystemNight =
            (getResources().getConfiguration().uiMode & Configuration.UI_MODE_NIGHT_MASK)
                == Configuration.UI_MODE_NIGHT_YES;
        applySystemBars(isSystemNight, isSystemNight ? "#17171c" : "#faf6f3");

        configureWebViewBridge();
        configureBackGesture();
    }

    private void configureWebViewBridge() {
        if (getBridge() == null) return;
        WebView webView = getBridge().getWebView();
        if (webView == null) return;

        WebSettings settings = webView.getSettings();
        settings.setTextZoom(100);
        webView.setOverScrollMode(View.OVER_SCROLL_NEVER);
        webView.addJavascriptInterface(new Object() {
            @JavascriptInterface
            public void setSystemTheme(final boolean isDark, final String bgHex) {
                runOnUiThread(() -> applySystemBars(isDark, bgHex));
            }
        }, "PocketDeckAndroid");
    }

    private void configureBackGesture() {
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                WebView webView = getBridge() != null ? getBridge().getWebView() : null;
                if (webView == null) {
                    moveTaskToBack(true);
                    return;
                }
                webView.evaluateJavascript(
                    "(function(){try{return !!(window.__pdAndroidBack&&window.__pdAndroidBack());}catch(e){return false;}})()",
                    value -> {
                        if (!"true".equals(value)) {
                            moveTaskToBack(true);
                        }
                    }
                );
            }
        });
    }

    @SuppressWarnings("deprecation")
    private void applySystemBars(boolean isDark, String bgHex) {
        int color;
        try {
            color = Color.parseColor(bgHex);
        } catch (IllegalArgumentException e) {
            color = isDark ? Color.parseColor("#17171c") : Color.parseColor("#faf6f3");
        }

        Window window = getWindow();
        window.setStatusBarColor(color);
        window.setNavigationBarColor(color);

        View decor = window.getDecorView();
        decor.setBackgroundColor(color);
        if (rootContentView != null) {
            rootContentView.setBackgroundColor(color);
        }

        WindowInsetsControllerCompat controller = WindowCompat.getInsetsController(window, decor);
        if (controller != null) {
            controller.setAppearanceLightStatusBars(!isDark);
            controller.setAppearanceLightNavigationBars(!isDark);
        }
    }
}
`;
fs.writeFileSync(mainActivityPath, mainActivityJava, 'utf8');
console.log('[patch-android] Wrote enhanced MainActivity.java');

// 3. Pluto sketch-paper VectorDrawable adaptive launcher icon + raster mipmap PNGs
const drawableDir = path.join(appSrcMain, 'res/drawable');
const drawableV24Dir = path.join(appSrcMain, 'res/drawable-v24');
const valuesDir = path.join(appSrcMain, 'res/values');
const mipmapAnyDpi = path.join(appSrcMain, 'res/mipmap-anydpi-v26');
fs.mkdirSync(drawableDir, { recursive: true });
fs.mkdirSync(valuesDir, { recursive: true });
fs.mkdirSync(mipmapAnyDpi, { recursive: true });

// CRITICAL: Capacitor's default template includes `res/drawable-v24/ic_launcher_foreground.xml`
// (white Android robot), which overrides `res/drawable/ic_launcher_foreground.xml` on Android 7+!
// Remove it so our PocketDeck foreground vector always takes effect.
fs.rmSync(path.join(drawableV24Dir, 'ic_launcher_foreground.xml'), { force: true });

fs.writeFileSync(
  path.join(valuesDir, 'ic_launcher_background.xml'),
  `<?xml version="1.0" encoding="utf-8"?>
<resources>
    <color name="ic_launcher_background">#FAF6F3</color>
</resources>
`,
  'utf8',
);

fs.writeFileSync(
  path.join(drawableDir, 'ic_launcher_background.xml'),
  `<?xml version="1.0" encoding="utf-8"?>
<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="108dp"
    android:height="108dp"
    android:viewportWidth="108"
    android:viewportHeight="108">
    <path
        android:fillColor="#FAF6F3"
        android:pathData="M0,0h108v108h-108z" />
</vector>
`,
  'utf8',
);

fs.writeFileSync(
  path.join(drawableDir, 'ic_launcher_foreground.xml'),
  `<?xml version="1.0" encoding="utf-8"?>
<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="108dp"
    android:height="108dp"
    android:viewportWidth="108"
    android:viewportHeight="108">
    <!-- Rounded dark graphite terminal deck card centered in adaptive-icon safe zone -->
    <path
        android:fillColor="#232229"
        android:pathData="M36,24 L72,24 A12,12 0 0 1 84,36 L84,72 A12,12 0 0 1 72,84 L36,84 A12,12 0 0 1 24,72 L24,36 A12,12 0 0 1 36,24 Z" />
    <path
        android:fillColor="#2A2931"
        android:pathData="M37.5,27.5 L70.5,27.5 A10,10 0 0 1 80.5,37.5 L80.5,70.5 A10,10 0 0 1 70.5,80.5 L37.5,80.5 A10,10 0 0 1 27.5,70.5 L27.5,37.5 A10,10 0 0 1 37.5,27.5 Z" />
    <!-- Pupil-blue prompt chevron and underscore -->
    <path
        android:fillColor="#00000000"
        android:pathData="M39,46 L49,54.5 L39,63"
        android:strokeWidth="5.4"
        android:strokeColor="#4D669E"
        android:strokeLineCap="round"
        android:strokeLineJoin="round" />
    <path
        android:fillColor="#00000000"
        android:pathData="M53.5,63 L68,63"
        android:strokeWidth="5.4"
        android:strokeColor="#4D669E"
        android:strokeLineCap="round" />
    <!-- Warm terracotta remote signal dot and arcs -->
    <path
        android:fillColor="#B2826C"
        android:pathData="M66.5,42 m-3.6,0 a3.6,3.6 0 1,0 7.2,0 a3.6,3.6 0 1,0 -7.2,0" />
    <path
        android:fillColor="#00000000"
        android:pathData="M66.5,34.5 A7.5,7.5 0 0 1 74,42"
        android:strokeWidth="2.1"
        android:strokeColor="#B2826C"
        android:strokeLineCap="round" />
    <path
        android:fillColor="#00000000"
        android:pathData="M66.5,30.5 A11.5,11.5 0 0 1 78,42"
        android:strokeWidth="2.1"
        android:strokeAlpha="0.82"
        android:strokeColor="#B2826C"
        android:strokeLineCap="round" />
</vector>
`,
  'utf8',
);

const adaptiveIconXml = `<?xml version="1.0" encoding="utf-8"?>
<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">
    <background android:drawable="@drawable/ic_launcher_background" />
    <foreground android:drawable="@drawable/ic_launcher_foreground" />
</adaptive-icon>
`;
fs.writeFileSync(path.join(mipmapAnyDpi, 'ic_launcher.xml'), adaptiveIconXml, 'utf8');
fs.writeFileSync(path.join(mipmapAnyDpi, 'ic_launcher_round.xml'), adaptiveIconXml, 'utf8');

// Also overwrite all raster mipmap PNGs so APK file managers, installers, and legacy launchers
// display the real PocketDeck logo instead of Capacitor's default icon.
const icon192 = path.join(repoRoot, 'apps/web/public/icon-192.png');
const icon512 = path.join(repoRoot, 'apps/web/public/icon-512.png');
const mipmapDensities = [
  { dir: 'mipmap-mdpi', src: icon192 },
  { dir: 'mipmap-hdpi', src: icon192 },
  { dir: 'mipmap-xhdpi', src: icon192 },
  { dir: 'mipmap-xxhdpi', src: icon192 },
  { dir: 'mipmap-xxxhdpi', src: icon512 },
];
let replacedMipmaps = 0;
for (const { dir, src } of mipmapDensities) {
  if (!fs.existsSync(src)) continue;
  const targetDir = path.join(appSrcMain, 'res', dir);
  fs.mkdirSync(targetDir, { recursive: true });
  for (const name of ['ic_launcher.png', 'ic_launcher_round.png', 'ic_launcher_foreground.png']) {
    fs.copyFileSync(src, path.join(targetDir, name));
    replacedMipmaps += 1;
  }
}
console.log(
  `[patch-android] Installed PocketDeck adaptive vector icon & ${replacedMipmaps} raster mipmap PNGs`,
);

// 4. Patch res/values/styles.xml (+ values-night) so launch window matches Pluto light/dark paper
const stylesPath = path.join(appSrcMain, 'res/values/styles.xml');
if (fs.existsSync(stylesPath)) {
  let styles = fs.readFileSync(stylesPath, 'utf8');
  styles = styles.replace(/@drawable\/splash/g, '#FAF6F3');
  if (!styles.includes('android:windowBackground')) {
    styles = styles.replace(
      '<item name="windowNoTitle">true</item>',
      '<item name="windowNoTitle">true</item>\n        <item name="android:windowBackground">#FAF6F3</item>',
    );
  }
  fs.writeFileSync(stylesPath, styles, 'utf8');

  const nightStylesDir = path.join(appSrcMain, 'res/values-night');
  fs.mkdirSync(nightStylesDir, { recursive: true });
  fs.writeFileSync(path.join(nightStylesDir, 'styles.xml'), styles.replace(/#FAF6F3/g, '#17171C'), 'utf8');
  console.log('[patch-android] Updated light & dark styles.xml launch backgrounds');
}

// 5. Sync Android versionCode & versionName from root package.json
const rootPkgPath = path.join(repoRoot, 'package.json');
let appVersion = '0.0.1';
try {
  const rootPkg = JSON.parse(fs.readFileSync(rootPkgPath, 'utf8'));
  if (typeof rootPkg.version === 'string' && rootPkg.version.trim()) {
    appVersion = rootPkg.version.trim();
  }
} catch {
  // Keep fallback version
}

function computeVersionCode(version) {
  const match = String(version).match(/^(\d+)\.(\d+)\.(\d+)/);
  if (!match) return 1;
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]);
  const code = major * 10000 + minor * 100 + patch;
  return Number.isSafeInteger(code) && code > 0 ? code : 1;
}

const versionCode = computeVersionCode(appVersion);
const buildGradlePath = path.join(androidDir, 'app/build.gradle');
if (fs.existsSync(buildGradlePath)) {
  let gradle = fs.readFileSync(buildGradlePath, 'utf8');
  const escapedVersionName = appVersion.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  if (/\bversionCode\s*=?\s*\d+/.test(gradle)) {
    gradle = gradle.replace(/\bversionCode\s*=?\s*\d+/, `versionCode ${versionCode}`);
  }
  if (/\bversionName\s*=?\s*["'][^"']*["']/.test(gradle)) {
    gradle = gradle.replace(/\bversionName\s*=?\s*["'][^"']*["']/, `versionName "${escapedVersionName}"`);
  }
  fs.writeFileSync(buildGradlePath, gradle, 'utf8');
  console.log(
    `[patch-android] Synced app/build.gradle versionName="${appVersion}" versionCode=${versionCode}`,
  );
}
