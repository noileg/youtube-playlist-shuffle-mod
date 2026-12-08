// Sends logged-out requests to the real YouTube, built the same way as the extension, to check that fetching every item and the Shorts check still work.
// Usage: node tests/live_check.js [playlist ID]
// Sends a few browse requests (one per 100 videos) and 4 HEAD requests.

const path = require('path');
const YoutubeApi = require(path.join(__dirname, '..', 'extension', 'js', 'youtube-api.js'));
const { ShuffleCore } = require(path.join(__dirname, '..', 'extension', 'js', 'manager.js'));

// The playlist used during development: 【MV】アイドルマスター ミリオンライブ！ on THE IDOLM@STER channel.
const DEFAULT_LIST_ID = 'PLsezBU1tkb0lHp15BC0gBCW84bWrPNtgE';

async function main() {
  const listId = process.argv[2] || DEFAULT_LIST_ID;
  // There is no page, so clientVersion falls back to FALLBACK_CLIENT_VERSION.
  const videos = await YoutubeApi.fetchPlaylist(listId, {});
  console.log(`Videos fetched: ${videos.length}`);
  console.log('First 3:', videos.slice(0, 3));
  console.log('Last:', videos[videos.length - 1]);
  const untitled = videos.filter(v => !v.title).length;
  console.log(`Items without a title: ${untitled}`);

  // Fetch titles in two languages, like a user with YouTube in English and Chrome in Japanese.
  const multi = await YoutubeApi.fetchPlaylistInLanguages(listId, {}, YoutubeApi.titleLanguages('en', 'ja'));
  const withTwo = multi.filter(v => v.titles.length >= 2).length;
  console.log(`Videos fetched in two languages: ${multi.length} (with two titles: ${withTwo})`);
  console.log('First 3:', multi.slice(0, 3).map(v => v.titles));

  // Check 2 videos with #short in the title and 2 without, using HEAD.
  const hasShortTag = v => ShuffleCore.normalizeText(v.title).includes('#short');
  const samples = [
    ...videos.filter(hasShortTag).slice(0, 2),
    ...videos.filter(v => !hasShortTag(v)).slice(0, 2),
  ];
  for (const video of samples) {
    const result = await YoutubeApi.checkShorts(video.id);
    console.log(`HEAD /shorts/${video.id} -> ${result}  (${video.title})`);
  }
}

main().catch(error => {
  console.error(error);
  process.exit(1);
});
