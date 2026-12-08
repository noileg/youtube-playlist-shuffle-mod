// The popup. Handles the per-playlist settings (Enabled, Loop, Reshuffle, Clear) and the exclusion settings shared by all playlists.
// Texts come from _locales/*/messages.json and follow the browser's display language (English or Japanese; Japanese otherwise).

document.addEventListener('DOMContentLoaded', async () => {
  localize();
  await setupExclusions();
  const listId = await getActivePlaylistId();
  if (!listId) {
    document.getElementById('message').style.display = '';
    return;
  }
  document.getElementById('options').style.display = '';
  await adjustOptions(listId);
  addListEventListeners(listId);
});

function localize() {
  for (const element of document.querySelectorAll('[data-i18n]')) {
    const message = chrome.i18n.getMessage(element.dataset.i18n);
    if (message) {
      element.textContent = message;
    }
  }
  for (const element of document.querySelectorAll('[data-i18n-title]')) {
    const message = chrome.i18n.getMessage(element.dataset.i18nTitle);
    if (message) {
      element.title = message;
    }
  }
}

async function getActivePlaylistId() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab || !tab.url) {
    return null;
  }
  let url;
  try {
    url = new URL(tab.url);
  } catch {
    return null;
  }
  if (!url.hostname.includes('youtube.com')) {
    return null;
  }
  return url.searchParams.get('list');
}

// ---- Per-playlist settings ----

function getSwitchNode() {
  return document.getElementById('isOn');
}

function getLoopNode() {
  return document.getElementById('isLoop');
}

function getReshuffleNode() {
  return document.getElementById('reshuffle');
}

function getClearNode() {
  return document.getElementById('reset');
}

async function adjustOptions(listId) {
  const settings = await ShuffleStore.getSettings(listId);
  getSwitchNode().checked = settings.isEnabled;
  getLoopNode().checked = settings.isLoop;
  enableOptions(settings.isEnabled);
  await updateFallbackNotice(listId);
}

function enableOptions(isEnabled) {
  getLoopNode().disabled = !isEnabled;
  getReshuffleNode().disabled = !isEnabled;
}

function animateEnableSwitch() {
  getSwitchNode().checked = false;
  setTimeout(() => {
    getSwitchNode().checked = true;
  }, 300);
}

// Tells the user when no song is drawable and the extension is staying out of the way.
// If the exclusion settings have changed since then, the next draw steps in again, so the notice is hidden.
async function updateFallbackNotice(listId) {
  const state = await ShuffleStore.getState(listId);
  const exclusions = await ShuffleStore.getExclusions();
  const isFallback = !!(state && state.fallback && state.fallback === ShuffleCore.exclusionKey(exclusions));
  document.getElementById('fallback').style.display = isFallback ? '' : 'none';
}

function addListEventListeners(listId) {
  getSwitchNode().addEventListener('change', async (e) => {
    // Turning it off and on again continues from where it was instead of making a new order. Use Reshuffle for a new order.
    enableOptions(e.target.checked);
    await ShuffleStore.saveSettings(listId, { isEnabled: e.target.checked });
  });
  getLoopNode().addEventListener('change', async (e) => {
    await ShuffleStore.saveSettings(listId, { isLoop: e.target.checked });
  });
  getReshuffleNode().addEventListener('click', async () => {
    // Removes the saved list and order. The content script on the watch page picks this up, fetches the list again and makes a new order.
    animateEnableSwitch();
    await ShuffleStore.saveSettings(listId, { isEnabled: true });
    await ShuffleStore.removeState(listId);
    enableOptions(true);
    await updateFallbackNotice(listId);
  });
  getClearNode().addEventListener('click', async () => {
    await ShuffleStore.clearListData();
    await adjustOptions(listId);
  });
}

// ---- Exclusion settings (shared by all playlists) ----

async function setupExclusions() {
  const shortsNode = document.getElementById('excludeShorts');
  const endScreenNode = document.getElementById('skipEndScreen');
  const titlesNode = document.getElementById('excludeTitles');
  const exclusions = await ShuffleStore.getExclusions();
  shortsNode.checked = exclusions.excludeShorts;
  endScreenNode.checked = exclusions.skipEndScreen;
  titlesNode.value = exclusions.titleText;

  // There is no save button; every change is saved immediately.
  const save = async () => {
    await ShuffleStore.saveExclusions({
      excludeShorts: shortsNode.checked,
      titleText: titlesNode.value,
      skipEndScreen: endScreenNode.checked,
    });
    const listId = await getActivePlaylistId();
    if (listId) {
      await updateFallbackNotice(listId);
    }
  };
  shortsNode.addEventListener('change', save);
  endScreenNode.addEventListener('change', save);
  titlesNode.addEventListener('input', save);
}
