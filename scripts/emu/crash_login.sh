#!/usr/bin/env bash
# Logged-in crash reproduction: log in through the real UI, kill, relaunch (what members do), upgrade paths.
OUT="$1"; APKS="$2"; PKG=com.forgebuild.forgehouse50; D="$(dirname "$0")"
mkdir -p "$OUT"; RES="$OUT/summary.txt"; : > "$RES"
launch() { adb shell monkey -p $PKG -c android.intent.category.LAUNCHER 1 >/dev/null 2>&1; }
verdict() { # name
  adb logcat -d > "$OUT/$1.log" 2>&1
  if grep -A25 "FATAL EXCEPTION" "$OUT/$1.log" | grep -q "$PKG"; then
    echo "CRASH  $1" | tee -a "$RES"; grep -A40 "FATAL EXCEPTION" "$OUT/$1.log" | head -50 > "$OUT/$1.trace"
    echo "::error title=CRASH $1::$(head -14 "$OUT/$1.trace" | tr '\n' ' ' | cut -c1-1000)"
  elif [ -z "$(adb shell pidof $PKG | tr -d '\r')" ]; then echo "DEAD-NO-FATAL $1" | tee -a "$RES"
  else echo "OK     $1 :: $(python3 $D/ui.py texts | cut -c1-200)" | tee -a "$RES"; fi
  adb exec-out screencap -p > "$OUT/$1.png" 2>/dev/null
}
login() {
  for i in 1 2 3 4 5 6; do [ "$(python3 $D/ui.py edits)" -ge 2 ] && break; sleep 4; done
  python3 $D/ui.py type 0 "$SMOKE_EMAIL"; python3 $D/ui.py type 1 "$SMOKE_PASS"; adb shell input keyevent 111; sleep 1
  python3 $D/ui.py taptext "sign in" last || python3 $D/ui.py taptext "sign in"
  sleep 14
}
scenario() { # name basever [upgradeto]
  adb uninstall $PKG >/dev/null 2>&1
  adb install "$APKS/v$2.apk" >/dev/null 2>&1 || { echo "INSTALL-FAIL $1" | tee -a "$RES"; return; }
  adb logcat -c; launch; sleep 10; login; verdict "$1_after_login"
  adb shell am force-stop $PKG
  if [ -n "$3" ]; then adb install -r "$APKS/v$3.apk" >/dev/null 2>&1 || echo "INSTALL-FAIL upgrade $1" | tee -a "$RES"; fi
  adb logcat -c; launch; sleep 15; verdict "$1_relaunch"
  adb shell am force-stop $PKG; adb logcat -c; launch; sleep 10; verdict "$1_relaunch2"
}
scenario fresh52 52
scenario fresh51 51
scenario fresh50 50
scenario fresh45 45
scenario up40_52 40 52
scenario up45_52 45 52
scenario up50_52 50 52
cat "$RES"
