# Compact for WhatsApp Web

A browser extension that turns WhatsApp Web into a phone-app style
messenger: a single pane layout, a bottom tab bar, chat themes, custom
notification sounds, multiple accounts, a PIN lock screen and many small
quality of life features.

<p align="center">
  <img src="docs/demo.gif" width="480" alt="Compact for WhatsApp Web: the narrow window without and with Compact, typing ring, full screen chat, theme, per contact sound, privacy blur, accounts and the PIN lock">
</p>

<p align="center"><sub>Demo with made-up contacts and messages.</sub></p>

Works in Chrome, Edge and other Chromium browsers (Manifest V3). It only
needs the `storage` permission and runs on `web.whatsapp.com` alone.
Nothing leaves your browser.

## Install

1. Download or clone this repository.
2. Open `chrome://extensions` (or `edge://extensions`) and turn on
   **Developer mode**.
3. Click **Load unpacked** and pick the repository folder.
4. Reload `web.whatsapp.com`.

A welcome guide opens after install. It is also linked from the bottom of
the toolbar popup. Most options live in that popup.

## Features

### Phone app layout

- **Single pane below 900px window width:** the chat list fills the window,
  opening a chat replaces the list and the back arrow returns to it.
- **Bottom tab bar** with Chats, Status, Communities, Calls and More. More
  holds the remaining destinations (Channels, Media, Settings, Profile).
- **Floating new chat button** at the bottom right.
- **Phone style headers:** big titles and round buttons; the Chats title
  folds into the top row as you scroll.
- **Avatar rail** with unread badges, favorite stars and a hover peek that
  shows the name, last message and time.
- **Chats open at the newest message**, even while images still load.
- Status, Communities, Calls and Settings open full screen. Contact info and
  message search slide over the chat.
- Above 900px the native two pane layout stays, restyled.
- Follows WhatsApp's dark and light mode, or force one from the popup.

### Chat themes

- **Nine presets:** Midnight, Ocean, Forest, Sunset, Mono, Rose, Paper,
  Lavender and Sky, or WhatsApp's own colors.
- **Customize everything:** background, a second color for a gradient, your
  bubbles and their bubbles (palette or hex code), pattern strength and
  corner roundness. An edited preset is marked and can be reset.
- **Nine bubble shapes:** Classic (WhatsApp's tails), Rounded, Pill,
  Square, Leaf, Soft (shadow), Glass (translucent), Outline (frame only)
  and Minimal (a colored side bar instead of a bubble). The shape is kept
  when you switch presets.
- Text, times and date chips pick readable colors automatically, and a
  bubble too close to the background color gets a thin edge.
- A live preview in the popup.
- **Chat color from photo:** without a theme, an open chat can take a soft
  glow from the contact's photo, or a color you set per chat.

### Multiple accounts

- Switch between WhatsApp accounts, or add a new one with a fresh QR code.
- Open the account picker by **long pressing (or right clicking) You** in
  the tab bar, with `Alt+A`, or from the **Accounts** section of the popup.
- Accounts are named after their WhatsApp profile name, with the number
  below. An account unused for 10 days shows a warning, since WhatsApp
  unlinks devices that stay offline for weeks.
- Chat sounds, chat colors and favorites are kept per account.
- One account is open at a time (a browser holds one WhatsApp session per
  site). Switching saves the open session in the browser and loads the
  other one; an interrupted switch finishes on the next load.

### Notification sounds

- Pick WhatsApp's own alert, one of seven built-in sounds (Chime, Pop,
  Ding, Bubble, Glass, Marimba, Radar) or **upload your own** audio file
  (up to 1.5 MB), with a volume slider.
- **Per contact sounds:** open a chat and tap the bell in its header to give
  it its own sound. The popup lists and edits them.
- Voice notes, ringtones and other longer audio play untouched.
- **Quiet hours:** no alert sound in a time window, with an option to still
  let favorites ring.

### Privacy

- **Privacy blur** (`Alt+B`): names, photos, previews and messages blur;
  the one under the pointer comes clear.
- **Auto blur** when the window loses focus and / or after 1 to 10 idle
  minutes; it clears on your next click or key.
- **Screen lock** (`Alt+L`, the popup's Lock button, or after 1 to 30 idle
  minutes) covers WhatsApp with a PIN screen:
  - a 4 digit PIN typed into four boxes;
  - unlocks as soon as the last digit is typed, no Enter needed;
  - new messages while locked show as a count and a pulse, never who sent
    them;
  - stays locked after a reload;
  - the idle timer counts activity in every open WhatsApp tab, so a tab
    left in the background does not lock the one you are using;
  - five wrong tries wait 30 seconds.

  The PIN is stored only in this browser as a salted SHA-256 hash. It is a
  privacy screen, not encryption.

### Chats and productivity

- **Favorites:** star up to three chats (they become WhatsApp pinned chats)
  and they get a star on the rail.
- **Row swipes:** drag a chat row right to mark it read / unread, left to
  archive it.
- **Quick replies:** type `/` in a chat, pick one with the arrow keys and
  Enter. Edit the list in the popup, one per line.
- **Focus mode** (`Alt+F`): chats that are neither unread nor pinned fade.
- **Fold long messages** behind "Show more".
- **Text size** and **message gap** sliders.
- **Unread count on the tab icon.**

### Status saver

- A save button on photo and video statuses downloads the file as
  `WhatsApp Status <date time>`.
- **Auto-save** (off by default) downloads every photo and video status you
  view, once each.

### Health check

WhatsApp changes its page often. Shortly after load and then every 10
minutes the extension checks the page parts it relies on, and the open
chat's header, message bubbles and bubble colors a few seconds after a
chat opens. If an update
removed one, a banner names what is missing and the popup shows the same
note, so a broken feature does not fail silently.

## Keyboard shortcuts

| Keys | Action |
|---|---|
| `Alt+↓` / `Alt+↑` | next / previous unread chat |
| `Alt+/` | search chats |
| `Alt+N` | new chat |
| `Alt+A` | switch account |
| `Alt+L` | lock screen (set a PIN in the popup first) |
| `Alt+B` | privacy blur |
| `Alt+F` | focus mode |
| `Alt+T` | turn the compact layout on / off |
| `Alt+?` | list all shortcuts |

## Files

| File | Role |
|---|---|
| `manifest.json` | extension manifest |
| `compact.js`, `app.css` | layout, themes, lock screen, extras (content script) |
| `accounts.js` | account switching and the account picker |
| `sounds.js`, `sound-hook.js` | notification sounds (page context) |
| `popup.*`, `popup-accounts.js`, `popup-themes.js` | toolbar popup |
| `welcome.*` | welcome guide |
| `pin.js` | PIN hashing shared by the popup and the guide |
| `background.js` | opens the guide on install |

## Notes

- If you used the older *WhatsApp Web Compact* extension, disable it first;
  both restyle the same page and will conflict.
- This is an unofficial extension and is not affiliated with WhatsApp or
  Meta.
