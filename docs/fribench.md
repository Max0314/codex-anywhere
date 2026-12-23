# Using Fribench on your phone

[简体中文](fribench.zh-CN.md) · [Documentation](README.md) · [Account deployment](owner-deployment.md#fribench-account-mode)

Choose your computer's platform on the [download page](https://codex.fribench.cn/download), install the Connector, sign in and verify the device fingerprint. On your phone, open [Codex Anywhere](https://codex.fribench.cn/) with the same account. Select the computer, coding tool and conversation. Available features depend on installed versions and permissions.

## Sign-in and conversations

Some mobile browsers omit the login cookie when opening a real-time connection. The app can confirm your account and device over same-origin HTTPS for that connection. A valid login and device signature are still required. If your login expires, sign in again in a regular browser window.

- On return, the app keeps the selected computer and reading position while checking the connection. Retry if the sign-in check times out. Reconnecting leaves drafts unsent. Save unfinished work before closing the page.
- Swipe right from the left third of the conversation, away from the very edge, to open the list. Swipe left on a row or backdrop to close it. Editors, code blocks and images keep their own gestures.
- Scrolling back skips overlapping history. Retry an interrupted page where it stopped, or tap the down arrow to return to live messages. Review the editable draft before sending a suggested action.

## Images and attachments

On Windows, Codex accepts up to 20 uploads and references combined per message. Choose from the current conversation, another listed conversation on that computer or the project directory. References reuse original paths and may break if files move or disappear. Tap an image thumbnail or name in a draft to open, zoom or browse images. Referenced images load on demand.

A timed-out thumbnail retries once. Scrolling or switching apps avoids immediate repeated reads of missing or inaccessible files. Check the original, then retry that image. To preview a project file without changing your selection, open **+ → Browse computer project files → View**.

| File | Mobile preview |
| --- | --- |
| DOCX, DOCM | Text and tables up to 12 MiB. Use the original for pictures, pagination and legacy DOC files |
| PDF | One page at a time up to 24 MiB |
| CSV, TSV | Up to 100 rows and 30 columns with a plain text fallback |
| Presentations | Slides up to 48 MiB per file, with format details below |

### Presentations

Open a presentation in a conversation, a draft or the computer file picker. Swipe, use the arrows or tap the page number to jump. PPTX, PPTM, PPSX and PPSM support a static view of text, common bitmap images and simple tables, plus a text view. PPT, PPS and ODP provide slide text. The browser reads the file once per preview, keeps local drafts on the phone and ignores macros and linked media. Use the original for animation, complex charts, full layout, encrypted or oversized files.

Scroll and tap thumbnails in portrait. Text scrolls separately. Double-tap or pinch to zoom, drag to pan and double-tap again to fit the slide. In landscape, tap the corners icon for focus mode and exit with the collapse button or Esc. Arrow keys change slides. Thumbnails load on demand and large images may only appear on the main slide.

### Video and downloads

Use the speed and focus controls during playback. The player tries range requests and in-page streaming as available. MediaSource or ManagedMediaSource can play indexed or fragmented MP4. Mi Browser prefers in-page streaming with custom playback and seek controls. The 96 MiB limit applies only to whole-file preview after streaming fails. Streaming and explicit downloads remain available for larger files. Playback needs browser support for the original codecs. Sequential reads prefetch up to three blocks. Recent Connectors can wait and resume after rate limiting.

Tap the download arrow during streaming to reuse reads and see progress, speed and estimated time left. Cancelling the download keeps playback active. Closing the preview keeps the download in that conversation. Tap **Save file** when ready. Switching conversations or computers, or closing the page, ends the transfer.

## Transfer and recovery

Compatible browsers and Windows Connectors try local, IPv6 or IPv4 direct paths automatically for files and media. Cloudflare STUN and, on retry, Google STUN can see public addressing metadata. Chat and approvals retain their encrypted channel. Foreground pages can prepare a connection at idle unless Data Saver is enabled. Playback and downloads reuse direct connections and can start over the encrypted relay while a direct connection is pending. Network changes only require resending unacknowledged data. Download concurrency and video read-ahead adapt automatically.

From Windows Connector .25, larger history and conversation list responses can also reuse an established direct path. With .27 and a compatible web app, separate tabs can play or download independently. Retry manually after repeated failures.

Only administrators can open [network diagnostics](owner-deployment.md#automatic-file-transfer-and-optional-task-alerts) in device management. Each connected tab keeps up to 12 events and six video summaries per computer for up to 24 hours. Samples exclude addresses, filenames and messages and stay out of server storage.

## Task alerts and updates

Alerts default to off. On iPhone open the app from the Home Screen. Tap the bell next to the conversation title to select this running Codex task or all supported computers. A single-task alert expires on completion or after 24 hours. Alerts show the computer and status by default. Titles are optional. Links require the same account. System settings, long offline periods and rate limits can affect delivery. Email requires a verified address and an approved, enabled notification template.

The web app checks for updates on reconnect, on return and while visible. Reload waits for drafts, pending actions, previews and transfers. Older pages without this check need one manual reload. Automatic Windows updates stagger downloads and wait for idle time before installation. Manual updates wait for active work to finish.
