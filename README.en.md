# youtube-playlist-shuffle-mod

[日本語](README.md)

A Chrome extension for shuffle-playing the YouTube playlist "【MV】アイドルマスター ミリオンライブ！" (THE IDOLM@STER MILLION LIVE! music videos) without Shorts, skipping the ~20-second "town" (てってってー) at the end of the songs that have it. Songs without the town play to the end.

It is a modified version of [nknguyenhc/Youtube-playlist-shuffle](https://github.com/nknguyenhc/Youtube-playlist-shuffle) (MIT License). It was made for the MILLION LIVE! music video playlist, but it also works with other public and unlisted playlists.

## Features

- Draws from every item of the playlist. YouTube's playlist panel only loads about 200 videos before and after the current one; this extension fetches the list separately, so it draws from every song even in a playlist of several hundred.
- No song plays twice within a cycle. With Loop on, a new order is made at the end of each cycle.
- Excludes Shorts from the draw (on by default).
- Excludes videos whose titles contain the strings you give, one per line. Full-width and half-width characters, and upper and lower case, are treated as the same.
- Moves to the next song when the end screen (the boxes linking to other videos at the end of a video) appears (on by default). MILLION LIVE! music videos published from around August 2020 to June 2023 end with the ~20-second "town", during which the end screen is shown. Only songs that show this end screen are cut short.
- Does not move on while the video loop (Loop in the right-click menu) is on.
- Pressing the next button moves to the next song of the shuffle.

## Installation

1. Clone this repository, or download it as a ZIP and extract it.
2. Open `chrome://extensions` in Chrome and turn on "Developer mode" at the top right.
3. Click "Load unpacked" and choose the `extension` folder.
4. If you have the original Youtube Playlist Shuffle installed, disable it. When both run, both try to choose the next song and they conflict.

## Usage

Open a video in a playlist and shuffle play starts automatically. Open the popup from the toolbar icon for these settings:

| Setting | Scope | What it does |
|---|---|---|
| Enabled | This playlist | Whether to shuffle. When off, YouTube plays the playlist in its normal order. |
| Loop | This playlist | Whether to start another cycle in a new order after one cycle. When off, playback stops after one cycle. |
| Reshuffle | This playlist | Fetches the list again and makes a new order. Press it after adding or removing songs. |
| Clear my choices | All playlists | Removes per-playlist settings and orders. Exclusion settings are kept. |
| Exclude Shorts | All playlists | Excludes Shorts from the draw. |
| Skip to the next song when the end screen appears | All playlists | Moves to the next song when the end screen appears. |
| Exclude videos whose title contains | All playlists | Excludes videos whose titles contain these strings. |

The UI is available in Japanese and English. It is shown in English when the browser's display language is English, and in Japanese otherwise.

## How it works and caveats

- It uses YouTube's undocumented internal interfaces to fetch the playlist and to tell Shorts apart. The list comes from `youtubei/v1/browse`, and a video is told to be a Short from the response to a HEAD request to `youtube.com/shorts/<ID>`. A change on YouTube's side may break it, and it is not a use that YouTube's Terms of Service anticipate. Use it at your own risk.
- Requests to YouTube are sent without login cookies.
- The list is fetched only when the playlist is opened for the first time and when Reshuffle is pressed.
- A video is checked for being a Short when its turn comes, and the next few songs are checked in advance. Each result is saved, so a video is never checked twice.
- If the chosen song is loaded in the playlist panel, the extension clicks it. Otherwise it reopens the page, which leaves a gap of 1-2 seconds between songs.
- The last ~2 seconds of each song are cut, so that the extension moves to the chosen song before YouTube moves on in its normal order.
- Mixes, Watch later, Liked videos and private playlists are not supported. For these, the extension does nothing and leaves playback to YouTube.
- On other channels, videos that show an end screen over the end of a song lose that part. Turn off "Skip to the next song when the end screen appears" if that bothers you.

## Tests

Tests that run without a browser need Node.js 18 or later. They send no requests to YouTube.

```
node --test tests/test_offline.js tests/test_content.js
```

`tests/live_check.js` sends requests to the real YouTube to check that fetching the list and telling Shorts apart still work.

```
node tests/live_check.js [playlist ID]
```

## License

MIT License, including the copyright notice of the original extension. See [LICENSE](LICENSE).
