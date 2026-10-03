# Study Lock

A Brave (Chromium) extension that locks the browser to one approved YouTube video until you've actually watched it.

## Install

1. Open `brave://extensions` and turn on **Developer mode** (top right).
2. Click **Load unpacked** and pick this folder.
3. The settings page opens automatically. Add your study channels and playlists, then click **Finish setup**.

After you edit any file here, click the reload icon on the extension's card in `brave://extensions`.

## Rules

| Rule | Behaviour |
|---|---|
| Session | One YouTube video from an approved channel or playlist. Every other tab is locked until the video reaches 90%. Pausing is fine (eat, sleep), and the session stays locked while paused. |
| Seeking | Skip back or forward freely, but a single forward jump can't be more than 25% of the video (so 10% → 90% is blocked). Speed is capped at 2x. |
| Wandering | Once setup is finished, 10 minutes total of browsing without a session (counted only while Brave is focused and you're active) forces the picker. Finishing a session (reaching 90%) resets the counter. |
| Approved list | Removals apply instantly. Additions take 24 hours, except during the first setup. |
| Invalid videos | Live streams and videos under 4 minutes can't be used. You're sent back to the picker. |
| Closing Brave | The session or forced picker comes back when you reopen Brave. |
| Emergency exit | At most 2 per rolling 7 days. Write a 150+ character reason, type a passage exactly (one typo restarts it, pasting blocked), wait 15 minutes with the page focused (leaving restarts the wait), then type a confirmation. Reasons are logged on the settings page. |

All of these numbers live in `CFG` at the top of `shared.js`.

## Files

- `background.js`: state, tab lock, wander timer, session verification
- `content.js` / `content.css`: seek guard and progress tracking on YouTube, hides recommendations and comments during a session
- `shared.js`: config and YouTube page parsing
- `choose.*`: video picker · `exit.*`: emergency exit · `options.*`: approved list and history · `popup.*`: toolbar popup

## Known limits

- It reads YouTube's page data and RSS feeds, not an official API. If YouTube changes its page format, the video lists in the picker may come up empty. Pasting a video link still works as long as the channel check works.
- Private playlists can't be used, because the extension fetches pages without your login.
- Like any extension, it can be switched off at `brave://extensions` (that page is blocked while you're locked in).
