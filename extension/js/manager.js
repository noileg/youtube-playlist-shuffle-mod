// Drawing the next song of the shuffle (ShuffleCore) and storing its state (ShuffleStore).
// Loaded by both the content script and the popup. ShuffleCore does not use chrome.*, so the Node unit tests load it too.
//
// Everything is stored in chrome.storage.local. A list of ~570 videos reaches storage.sync's 8192-byte per-item limit,
// and the title filter is saved on every keystroke, which can hit storage.sync's write limit (120 per minute).
//   settings:<playlist ID>  { isEnabled, isLoop }               Per-playlist settings, written by the popup
//   state:<playlist ID>     { generation, videos, order, pointer, fallback }  The video list and the order, written by the content script
//   exclusions              { excludeShorts, titleText, skipEndScreen }  Exclusion settings shared by all playlists
//   shorts:<video ID>       true / false                       Whether a video is a Short. A video once checked is not asked again

const ShuffleCore = (() => {
  // A playlist with nothing stored starts with Enabled and Loop on, like the original extension.
  const DEFAULT_SETTINGS = { isEnabled: true, isLoop: true };
  // skipEndScreen: when the end screen appears, move to the next song without waiting for the video to end (skips the outro).
  const DEFAULT_EXCLUSIONS = { excludeShorts: true, titleText: '', skipEndScreen: true };

  // Mixes (RD...), Watch later (WL) and Liked videos (LL) return no items from a logged-out browse request and are not supported.
  // They are skipped before any request is made.
  function isSupportedListId(listId) {
    if (!listId) {
      return false;
    }
    return !(listId.startsWith('RD') || listId === 'WL' || listId === 'LL');
  }

  // NFKC normalization and lower-casing absorb differences such as the full-width ＃ and letter case.
  function normalizeText(text) {
    return String(text || '').normalize('NFKC').toLowerCase();
  }

  // Turns the title filter input (one per line) into strings to match against. Surrounding spaces are trimmed and empty lines ignored.
  function parsePatterns(titleText) {
    return String(titleText || '')
      .split(/\r?\n/)
      .map(line => normalizeText(line).trim())
      .filter(line => line.length > 0);
  }

  // Each video keeps its title in every fetched language in titles (fetchPlaylistInLanguages in youtube-api.js).
  // Lists saved by an earlier version only have a single title, so that is read too.
  function titlesOf(video) {
    if (Array.isArray(video.titles)) {
      return video.titles;
    }
    return video.title ? [video.title] : [];
  }

  // True if any of the titles contains any of the filter strings.
  function isTitleExcluded(titles, patterns) {
    const list = Array.isArray(titles) ? titles : [titles];
    return list.some(title => {
      const normalized = normalizeText(title);
      return patterns.some(pattern => normalized.includes(pattern));
    });
  }

  // A string representing the exclusion settings at the time no song was left to draw. It changes whenever the settings change,
  // so comparing it with the saved one decides whether to keep staying out of the way.
  function exclusionKey(exclusions) {
    const ex = { ...DEFAULT_EXCLUSIONS, ...(exclusions || {}) };
    return JSON.stringify({ shorts: !!ex.excludeShorts, patterns: parsePatterns(ex.titleText) });
  }

  // Shuffles the video IDs (Fisher-Yates). If avoidFirst ends up first, it is swapped with another position.
  function makeOrder(ids, avoidFirst, random = Math.random) {
    const order = ids.slice();
    for (let i = order.length - 1; i > 0; i--) {
      const j = Math.floor(random() * (i + 1));
      [order[i], order[j]] = [order[j], order[i]];
    }
    if (avoidFirst !== undefined && avoidFirst !== null && order.length > 1 && order[0] === avoidFirst) {
      const j = 1 + Math.floor(random() * (order.length - 1));
      [order[0], order[j]] = [order[j], order[0]];
    }
    return order;
  }

  function newState(videos, currentVideoId, random = Math.random) {
    return {
      generation: `${Date.now()}-${Math.floor(random() * 1e9)}`,
      videos,
      order: makeOrder(videos.map(v => v.id), currentVideoId, random),
      pointer: 0,
      fallback: null,
    };
  }

  // Builds the isExcluded function passed to drawNext. Songs excluded by title are not checked for being a Short.
  // lookupShorts(videoId) is an async function returning true (a Short), false, or null (cannot tell). Songs that cannot be told are kept.
  function makeExclusionChecker(state, exclusions, lookupShorts) {
    const ex = { ...DEFAULT_EXCLUSIONS, ...(exclusions || {}) };
    const patterns = parsePatterns(ex.titleText);
    const titles = new Map(state.videos.map(v => [v.id, titlesOf(v)]));
    return async (videoId) => {
      if (isTitleExcluded(titles.get(videoId), patterns)) {
        return true;
      }
      if (!ex.excludeShorts) {
        return false;
      }
      return (await lookupShorts(videoId)) === true;
    };
  }

  // Decides the next song. Updates order, pointer and fallback of state in place (the caller saves it).
  // isExcluded(videoId) is an async function that returns true if the song must not be drawn.
  // The returned action is one of:
  //   play     play videoId
  //   stop     Loop is off and nothing drawable is left in this cycle
  //   fallback nothing in the playlist is drawable. Move to videoId (the first video of the playlist) and stay out of the way from then on
  async function drawNext(state, { isLoop, currentVideoId, isExcluded, random = Math.random }) {
    const ids = state.videos.map(v => v.id);
    if (ids.length === 0) {
      return { action: 'stop' };
    }
    // Whether this cycle is being scanned from its start. If nothing is found from start to end, nothing drawable is left.
    let scanningWholeCycle = state.pointer === 0;
    for (let round = 0; round < 2; round++) {
      while (state.pointer < state.order.length) {
        const id = state.order[state.pointer];
        state.pointer++;
        if (id === currentVideoId) {
          continue;
        }
        if (await isExcluded(id)) {
          continue;
        }
        return { action: 'play', videoId: id };
      }
      if (scanningWholeCycle) {
        break;
      }
      if (!isLoop) {
        return { action: 'stop' };
      }
      // Next cycle. The playlist is not fetched again; a new order is made from the saved list, without the current song first.
      state.order = makeOrder(ids, currentVideoId, random);
      state.pointer = 0;
      scanningWholeCycle = true;
    }
    // Start drawing from the top of the order when the exclusion settings change and the extension steps in again.
    state.pointer = 0;
    return { action: 'fallback', videoId: ids[0] };
  }

  // Returns up to count songs likely to be drawn next, from pointer onward. Used to check them for Shorts in advance.
  function upcomingIds(state, { currentVideoId, patterns, count }) {
    const titles = new Map(state.videos.map(v => [v.id, titlesOf(v)]));
    const result = [];
    for (let i = state.pointer; i < state.order.length && result.length < count; i++) {
      const id = state.order[i];
      if (id === currentVideoId || isTitleExcluded(titles.get(id), patterns)) {
        continue;
      }
      result.push(id);
    }
    return result;
  }

  return {
    DEFAULT_SETTINGS,
    DEFAULT_EXCLUSIONS,
    isSupportedListId,
    normalizeText,
    parsePatterns,
    titlesOf,
    isTitleExcluded,
    exclusionKey,
    makeOrder,
    newState,
    makeExclusionChecker,
    drawNext,
    upcomingIds,
  };
})();

const ShuffleStore = (() => {
  const SETTINGS_PREFIX = 'settings:';
  const STATE_PREFIX = 'state:';
  const SHORTS_PREFIX = 'shorts:';
  const EXCLUSIONS_KEY = 'exclusions';

  function area() {
    return chrome.storage.local;
  }

  async function getOne(key) {
    const item = await area().get(key);
    return item[key];
  }

  async function getSettings(listId) {
    return { ...ShuffleCore.DEFAULT_SETTINGS, ...((await getOne(SETTINGS_PREFIX + listId)) || {}) };
  }

  async function saveSettings(listId, patch) {
    const settings = { ...(await getSettings(listId)), ...patch };
    await area().set({ [SETTINGS_PREFIX + listId]: settings });
    return settings;
  }

  async function getState(listId) {
    return (await getOne(STATE_PREFIX + listId)) || null;
  }

  async function setState(listId, state) {
    await area().set({ [STATE_PREFIX + listId]: state });
  }

  // So that a Reshuffle (removing state) or a refetch during a draw is not overwritten with the old order,
  // write only when the stored state has the same generation as the one that was read.
  async function setStateIfCurrent(listId, state) {
    const current = await getState(listId);
    if (!current || current.generation !== state.generation) {
      return false;
    }
    await setState(listId, state);
    return true;
  }

  async function removeState(listId) {
    await area().remove(STATE_PREFIX + listId);
  }

  async function getExclusions() {
    return { ...ShuffleCore.DEFAULT_EXCLUSIONS, ...((await getOne(EXCLUSIONS_KEY)) || {}) };
  }

  async function saveExclusions(exclusions) {
    await area().set({ [EXCLUSIONS_KEY]: exclusions });
  }

  // true: a Short, false: not a Short, undefined: not checked yet.
  async function getShorts(videoId) {
    return getOne(SHORTS_PREFIX + videoId);
  }

  async function setShorts(videoId, isShorts) {
    await area().set({ [SHORTS_PREFIX + videoId]: isShorts });
  }

  // The clear button: removes per-playlist settings and shuffle states. The exclusion settings and the Shorts results are kept.
  async function clearListData() {
    const all = await area().get(null);
    const keys = Object.keys(all).filter(key => key.startsWith(SETTINGS_PREFIX) || key.startsWith(STATE_PREFIX));
    if (keys.length > 0) {
      await area().remove(keys);
    }
  }

  return {
    SETTINGS_PREFIX,
    STATE_PREFIX,
    EXCLUSIONS_KEY,
    getSettings,
    saveSettings,
    getState,
    setState,
    setStateIfCurrent,
    removeState,
    getExclusions,
    saveExclusions,
    getShorts,
    setShorts,
    clearListData,
  };
})();

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { ShuffleCore, ShuffleStore };
}
