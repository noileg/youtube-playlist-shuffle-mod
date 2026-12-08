// On the watch page, takes over the end of each song and the next button, and moves to the next song of the shuffle.
// The list and the order are kept in storage.local (ShuffleStore), so drawing continues even after the page is reopened.
// The drawing logic is ShuffleCore in manager.js; requests to YouTube are in youtube-api.js.

const LOG_PREFIX = '[Youtube Playlist Shuffle (mod)]';
// Move to the next song when less than this many seconds are left, so that it happens before YouTube's autoplay moves on.
const ADVANCE_SECONDS_BEFORE_END = 2;
// Right after switching songs, timeupdate events of the previous song may still arrive. This interval prevents a second draw.
const ADVANCE_COOLDOWN_MS = 5000;
// How many upcoming songs to check for Shorts in advance, so that switching songs does not wait for the requests.
const PREFETCH_COUNT = 3;

const session = {
  // Playlists that returned no items (private ones and the like). This tab does not ask again and does nothing.
  unsupportedLists: new Set(),
  // Playlist ID -> Promise of a fetch in progress, so that the same playlist is not fetched twice at once.
  loadingLists: new Map(),
  // Video ID -> Promise of a Shorts check in progress.
  pendingShorts: new Map(),
  lastAdvanceAt: 0,
  // The "skip to the next song when the end screen appears" setting, copied here so that timeupdate can read it synchronously.
  skipEndScreen: ShuffleCore.DEFAULT_EXCLUSIONS.skipEndScreen,
  // The URL of the page where the end screen already triggered a move, so that the same video does not trigger it again.
  endScreenHandledUrl: null,
  // Set when a click on YouTube's next button should pass through unchanged.
  bypassNextClick: false,
  // Draws run one at a time. Running them in parallel would advance the same order twice.
  advanceQueue: Promise.resolve(),
  prepareQueue: Promise.resolve(),
};

function isTargetPage() {
  return location.hostname === 'www.youtube.com' && location.pathname === '/watch';
}

function currentListId() {
  return new URLSearchParams(location.search).get('list');
}

function currentVideoId() {
  return new URLSearchParams(location.search).get('v');
}

function isActiveList(listId) {
  return ShuffleCore.isSupportedListId(listId) && !session.unsupportedLists.has(listId);
}

// ---- The playlist and Shorts checks ----

async function ensureState(listId) {
  const state = await ShuffleStore.getState(listId);
  if (state) {
    return state;
  }
  if (!isActiveList(listId)) {
    return null;
  }
  if (!session.loadingLists.has(listId)) {
    const loading = loadList(listId).finally(() => session.loadingLists.delete(listId));
    session.loadingLists.set(listId, loading);
  }
  return session.loadingLists.get(listId);
}

async function loadList(listId) {
  let videos;
  try {
    const config = YoutubeApi.readClientConfig(document);
    // Fetch in both YouTube's display language and Chrome's. Even when YouTube is used in English, Japanese videos fetched in ja
    // keep their original titles, so filter strings written from the titles shown on the page match.
    const languages = YoutubeApi.titleLanguages(config.hl, chrome.i18n.getUILanguage());
    videos = await YoutubeApi.fetchPlaylistInLanguages(listId, config, languages);
  } catch (error) {
    // When the fetch fails, nothing is saved and it is tried again at the next draw.
    console.warn(LOG_PREFIX, 'failed to load the playlist', error);
    return null;
  }
  if (videos.length === 0) {
    session.unsupportedLists.add(listId);
    console.info(LOG_PREFIX, `no videos returned for ${listId}; leaving this playlist alone`);
    return null;
  }
  const state = ShuffleCore.newState(videos, currentVideoId());
  await ShuffleStore.setState(listId, state);
  console.info(LOG_PREFIX, `loaded ${videos.length} videos for ${listId}`);
  return state;
}

async function lookupShorts(videoId) {
  const cached = await ShuffleStore.getShorts(videoId);
  if (cached !== undefined) {
    return cached;
  }
  if (!session.pendingShorts.has(videoId)) {
    const pending = (async () => {
      let result = null;
      try {
        result = await YoutubeApi.checkShorts(videoId);
      } catch (error) {
        console.warn(LOG_PREFIX, `failed to check whether ${videoId} is a Short`, error);
      }
      // Results that could not be determined are not saved, and the video is checked again when its turn comes.
      if (result !== null) {
        await ShuffleStore.setShorts(videoId, result);
      }
      return result;
    })().finally(() => session.pendingShorts.delete(videoId));
    session.pendingShorts.set(videoId, pending);
  }
  return session.pendingShorts.get(videoId);
}

// ---- Drawing ----

// Decides the next song. Action 'none' means staying out of the way and letting YouTube behave normally.
async function decideNext() {
  const listId = currentListId();
  if (!isTargetPage() || !isActiveList(listId)) {
    return { action: 'none' };
  }
  const settings = await ShuffleStore.getSettings(listId);
  if (!settings.isEnabled) {
    return { action: 'none' };
  }
  const state = await ensureState(listId);
  if (!state) {
    return { action: 'none' };
  }
  const exclusions = await ShuffleStore.getExclusions();
  const key = ShuffleCore.exclusionKey(exclusions);
  if (state.fallback) {
    // If the exclusion settings are the same as when nothing was drawable, keep staying out of the way.
    if (state.fallback === key) {
      return { action: 'none' };
    }
    state.fallback = null;
  }
  const result = await ShuffleCore.drawNext(state, {
    isLoop: settings.isLoop,
    currentVideoId: currentVideoId(),
    isExcluded: ShuffleCore.makeExclusionChecker(state, exclusions, lookupShorts),
  });
  if (result.action === 'fallback') {
    state.fallback = key;
  }
  if (!(await ShuffleStore.setStateIfCurrent(listId, state))) {
    // Reshuffle was pressed during the draw. Do not move to a song drawn from the old order.
    return { action: 'none' };
  }
  return { ...result, listId };
}

function runAdvance(trigger) {
  session.advanceQueue = session.advanceQueue
    .then(() => advance(trigger))
    .catch(error => console.warn(LOG_PREFIX, error));
}

// trigger is 'end' (end of the song) or 'next' (the next button).
async function advance(trigger) {
  const startListId = currentListId();
  const decision = await decideNext();
  // If the page changed during the draw, do nothing.
  if (!isTargetPage() || currentListId() !== startListId) {
    return;
  }
  switch (decision.action) {
    case 'play':
      playVideo(decision.listId, decision.videoId);
      return;
    case 'fallback':
      console.info(LOG_PREFIX, 'nothing left to shuffle after exclusions; playing in normal order');
      playVideo(decision.listId, decision.videoId);
      return;
    case 'stop':
      if (trigger === 'end') {
        pauseVideo();
      } else {
        clickDefaultNext();
      }
      return;
    default:
      if (trigger === 'next') {
        clickDefaultNext();
      }
  }
}

// ---- Page operations ----

// Clicks the chosen song in the playlist panel on the right if it is there; otherwise opens it again (which reloads the page).
function playVideo(listId, videoId) {
  const anchor = findPanelAnchor(videoId);
  if (anchor) {
    anchor.click();
    return;
  }
  location.assign(`/watch?v=${encodeURIComponent(videoId)}&list=${encodeURIComponent(listId)}`);
}

function findPanelAnchor(videoId) {
  // The DOM also has playlist panels hidden by other layouts. Only visible ones are used.
  const items = Array.from(document.querySelectorAll('ytd-playlist-panel-video-renderer'))
    .filter(item => item.offsetParent !== null);
  for (const item of items) {
    for (const anchor of item.querySelectorAll('a[href]')) {
      let url;
      try {
        url = new URL(anchor.href, location.origin);
      } catch {
        continue;
      }
      if (url.pathname === '/watch' && url.searchParams.get('v') === videoId) {
        return anchor;
      }
    }
  }
  return null;
}

function getMainVideo() {
  return document.querySelector('video.html5-main-video');
}

function pauseVideo() {
  const video = getMainVideo();
  if (video) {
    video.pause();
  }
}

function isAdShowing() {
  const container = document.querySelector('#container.style-scope.ytd-player');
  if (container && container.querySelector('.ad-showing')) {
    return true;
  }
  return document.querySelector('.html5-video-player.ad-showing') !== null;
}

// Whether an end screen (the boxes linking to other videos at the end of a video) is shown. YouTube adds ytp-ce-element-show to shown elements.
function isEndScreenShowing() {
  return document.querySelector('.ytp-ce-element.ytp-ce-element-show') !== null;
}

// Passes an intercepted click on the next button through to YouTube as its normal action.
function clickDefaultNext() {
  const button = document.querySelector('.ytp-next-button');
  if (!button) {
    return;
  }
  session.bypassNextClick = true;
  try {
    button.click();
  } finally {
    session.bypassNextClick = false;
  }
}

// ---- Events ----

// timeupdate on a video does not bubble, so it is caught in the capture phase on document.
function onTimeUpdate(event) {
  const video = event.target;
  if (!(video instanceof HTMLVideoElement) || !video.classList.contains('html5-main-video')) {
    return;
  }
  // When the video loop is on, the same video repeats, so do not move on. Pressing the next button still moves on, since the user asked for it.
  if (video.loop) {
    return;
  }
  if (!Number.isFinite(video.duration)) {
    return;
  }
  const nearEnd = video.currentTime > video.duration - ADVANCE_SECONDS_BEFORE_END;
  // Move to the next song when the end screen appears. Some videos on THE IDOLM@STER channel end with a ~20-second outro,
  // during which the end screen is shown.
  const endScreen = !nearEnd && session.skipEndScreen && session.endScreenHandledUrl !== location.href
    && isEndScreenShowing();
  if (!nearEnd && !endScreen) {
    return;
  }
  if (!isTargetPage() || !isActiveList(currentListId()) || isAdShowing()) {
    return;
  }
  if (Date.now() - session.lastAdvanceAt < ADVANCE_COOLDOWN_MS) {
    return;
  }
  if (endScreen) {
    session.endScreenHandledUrl = location.href;
  }
  session.lastAdvanceAt = Date.now();
  runAdvance('end');
}

// Stops a click on the next button in the capture phase before it reaches YouTube's player, and moves to the drawn song instead.
function onClickCapture(event) {
  if (session.bypassNextClick) {
    return;
  }
  const button = event.target instanceof Element ? event.target.closest('.ytp-next-button') : null;
  if (!button) {
    return;
  }
  if (!isTargetPage() || !isActiveList(currentListId())) {
    return;
  }
  event.preventDefault();
  event.stopImmediatePropagation();
  session.lastAdvanceAt = Date.now();
  runAdvance('next');
}

// When a page opens or settings change, fetch the playlist if it is not saved yet and check the next few songs for Shorts.
async function prepare() {
  const listId = currentListId();
  if (!isTargetPage() || !isActiveList(listId)) {
    return;
  }
  const settings = await ShuffleStore.getSettings(listId);
  if (!settings.isEnabled) {
    return;
  }
  const state = await ensureState(listId);
  if (!state || state.fallback) {
    return;
  }
  const exclusions = await ShuffleStore.getExclusions();
  if (!exclusions.excludeShorts) {
    return;
  }
  const ids = ShuffleCore.upcomingIds(state, {
    currentVideoId: currentVideoId(),
    patterns: ShuffleCore.parsePatterns(exclusions.titleText),
    count: PREFETCH_COUNT,
  });
  for (const id of ids) {
    if (currentListId() !== listId) {
      return;
    }
    await lookupShorts(id);
  }
}

function schedulePrepare() {
  session.prepareQueue = session.prepareQueue
    .then(prepare)
    .catch(error => console.warn(LOG_PREFIX, error));
}

async function loadPlaybackOptions() {
  const exclusions = await ShuffleStore.getExclusions();
  session.skipEndScreen = exclusions.skipEndScreen !== false;
}

function onStorageChanged(changes, areaName) {
  if (areaName !== 'local') {
    return;
  }
  if (ShuffleStore.EXCLUSIONS_KEY in changes) {
    loadPlaybackOptions().catch(error => console.warn(LOG_PREFIX, error));
  }
  const listId = currentListId();
  if (!listId) {
    return;
  }
  const watched = [
    ShuffleStore.SETTINGS_PREFIX + listId,
    ShuffleStore.STATE_PREFIX + listId,
    ShuffleStore.EXCLUSIONS_KEY,
  ];
  if (watched.some(key => key in changes)) {
    schedulePrepare();
  }
}

document.addEventListener('timeupdate', onTimeUpdate, true);
document.addEventListener('click', onClickCapture, true);
// YouTube fires yt-navigate-finish after an in-page navigation (one without a reload).
document.addEventListener('yt-navigate-finish', schedulePrepare);
chrome.storage.onChanged.addListener(onStorageChanged);
loadPlaybackOptions().catch(error => console.warn(LOG_PREFIX, error));
schedulePrepare();
