# MobDeck

Use your Android phone as a **Stream Deck, trackpad and keyboard** for your Windows PC, over a USB cable or Wi-Fi.

```
Phone (MobDeck app) ──USB or Wi-Fi──> MobDeck on the PC ──> keys, mouse, apps, commands, OBS
```

## Start
Double-click **`start-mobdeck.cmd`**. The first run installs what it needs; Node.js must be installed.

- **USB:** turn on *USB debugging* on the phone once (Settings > About phone > tap *Build number* 7 times, then Developer options > USB debugging). Plug in the phone. The PC installs or updates the MobDeck app and opens it fullscreen in landscape.
- **Wi-Fi:** after the first USB connection, open **MobDeck** from the phone's home screen. Phone and PC must be on the same Wi-Fi. The PC announces itself on the network, so there's nothing to type.

## Using it
**Deck:** tap a button to run it. Long-press a button, or tap the pencil, to edit its icon, label, color and action. **Test** runs it without saving. Pages appear as tabs.

**Trackpad:** tap the pointer icon in the top bar to switch.
| Gesture | Does |
|---|---|
| 1 finger move / tap | move pointer / left-click |
| Tap, then touch and hold | drag |
| 2 fingers: tap / swipe / pinch | right-click / scroll / zoom (Ctrl + wheel) |
| Left / middle / right buttons | hold one and move with another finger to drag |
| Key row | Esc, Tab, Enter, arrows, F1–F12, Alt+Tab… **Ctrl/Alt/Shift/Win are sticky**: Ctrl then C = Ctrl+C |
| Keyboard icon | phone keyboard types straight into the PC |

**Connection:** the top-left shows **● USB**, **● Wi-Fi** or **● Offline**. Tap it to see the PC's name, addresses and port, and to choose how to connect:
- Automatic (USB, otherwise Wi-Fi)
- USB only
- Wi-Fi only
- Wi-Fi to a fixed address and port

It also has **Disconnect** and **Connect**. The same settings appear on the "Looking for your PC…" screen.

**Settings** (gear icon; a blue dot means a new app version is ready):
- **Clock screensaver:** after 1–30 idle minutes (or Off), the phone shows a dim clock with the date and connection status. It moves slightly every minute so it can't burn into the screen. Tap to wake; the tap never presses a button. **Show now** starts it at once.
- **Theme:** Auto (follows the phone's dark mode, and switches live), Dark or Light. Saved per phone. The clock screensaver stays dark either way.
- **Wallpaper:** **Choose image** picks a photo from the phone's gallery (or the PC, in a browser). The phone shrinks it and sends it to the PC (saved as `wallpaper.jpg` next to `config.json`), and every phone uses it. You choose whether it shows on the clock, behind the buttons and trackpad, or both, and how much to darken it. **Remove** deletes it. The pairing token is needed to upload or view it. Picking from the gallery needs app 1.7.
- **About:** made by Developer Inayat (developerinayat.com). The link opens in the phone's browser (app 1.7).
- **Updates:**
  - The screens (deck, trackpad, settings) update over the air. When files in `public/` change, the PC pushes the new version to connected phones within a second.
  - **Check for updates** checks now.
  - **Install app update** downloads the new Android app from your PC over USB or Wi-Fi and Android asks you to confirm. The first time, allow MobDeck to install apps.

**System page:** brightness, Night light, Wi-Fi, Bluetooth, Airplane mode, Hotspot, Sleep, Restart and Shut down. A green dot means the setting is on; brightness buttons show the level. The state refreshes every 15 s, so changes made on the PC show too. Turning Wi-Fi off or Airplane mode on cuts the PC's Wi-Fi, so a phone connected over Wi-Fi loses MobDeck until it's back (use USB for those).

**Apps page** also has Snipping Tool, Camera, Chrome and WhatsApp.

### Action types
| Type | Example |
|---|---|
| Hotkey | `ctrl+shift+m`, `win+d`, `alt+tab`, `f5` |
| Media | play/pause, next, previous, volume, mute |
| Open | `notepad`, `C:\Games\x.exe`, `https://…`, `steam://…`, `ms-settings:` (anything Win+R accepts) |
| Command | `shutdown /s /t 60` (cmd or PowerShell) |
| Type text | any text; `\n` = Enter |
| PC settings | brightness up/down, Wi-Fi, Bluetooth, Airplane mode, Night light, Mobile hotspot (toggle/on/off); Sleep, Restart, Shut down (asks first; restart/shut down wait 10 s and can be stopped from the phone) |
| OBS | scene, record, stream, mute source, virtual cam, replay (enable OBS > Tools > WebSocket Server; password goes in `config.json` → `obs`) |
| Go to page | folder-style pages; *Back* returns |

## Files
- `config.json`: your layout and settings (`port`, `obs`). Delete it to reset to `server/default-config.json`.
- `.token`: the pairing secret. Delete it and restart to unpair every phone.
- `server/`: the PC side.
  - `index.js`: web and WebSocket server.
  - `actions.js` + `input.ps1`: keyboard and mouse input through Windows SendInput.
  - `usb.js`: USB link and app install.
  - `discovery.js`: Wi-Fi announcement on UDP 8766.
  - `obs.js`: OBS client.
  - `system.js` + `system.ps1`: PC settings and power.
- `public/`: the phone screens, served by the PC.
- `android/`: the phone app, a fullscreen WebView. Rebuild with `powershell -File tools\build-apk.ps1` (needs JDK 17 and Android build-tools 34; see the script). Raise `versionCode` in `android/AndroidManifest.xml` so phones get the update.

## Tests (MobDeck must be running)
- `node tools/smoke-test.js`: server and actions.
- `node tools/remote-test.js`: Wi-Fi announcement and mouse.
- `node tools/screens-test.js`: every screen at 7 sizes from small phone to desktop, in dark and light theme. Screenshots go to `%TEMP%\mobdeck-screens`.
- With the phone on USB:
  - `node tools/pinch-test.js`: sends real two-finger gestures.
  - `tools/input-spy.ps1`: shows the Ctrl and wheel events Windows receives.
  - `node tools/phone-full-test.js`: the full on-phone test (23 checks): trackpad gestures, mouse buttons, sticky keys, phone keyboard, a deck button, the clock (dim, tap-to-wake without pressing a button) and the About heart. It opens a test window on the PC (`tools/input-target.ps1`) that records every click, scroll and key, so nothing lands in your apps.
  - `node tools/inspect-phone.js "<js>"`: runs JavaScript in the app.

## Security
Anyone with the pairing token can control the PC, so keep the `?t=` link private. The Wi-Fi announcement carries only a hash of the token, and the app download also needs the token.

## Limits
- **Lock screen:** Windows ignores simulated input while the PC is locked. Optional fix: run `tools\install-lockscreen.ps1` as administrator. It installs the "MobDeck lock screen helper" service, which works only while the PC is locked. Remove it with `-Uninstall`. With it installed, anyone with your pairing token can use the lock screen, including typing in the password box. Its log is at `%ProgramData%\MobDeck\lockscreen.log`.
- **Admin windows:** Windows ignores simulated input into apps running as administrator. Run MobDeck as administrator to reach them.
- **Lock PC:** Win+L can't be simulated, so the default button uses `rundll32.exe user32.dll,LockWorkStation`.
- **Wi-Fi network set to *Public*:** Windows may block the phone. Set the network to *Private*, or run `setup-firewall.ps1` as administrator.
