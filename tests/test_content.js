// Checks how content.js decides whether to move to the next song, on a fake document and chrome. No requests are sent to YouTube.
// Usage: node --test tests/test_content.js

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const EXT_DIR = path.join(__dirname, '..', 'extension');
const { ShuffleCore } = require(path.join(EXT_DIR, 'js', 'manager.js'));
const CONTENT_SOURCE = fs.readFileSync(path.join(EXT_DIR, 'js', 'content.js'), 'utf8');

class FakeElement {}

class FakeVideo extends FakeElement {
  constructor(props) {
    super();
    Object.assign(this, { loop: false, duration: 100, currentTime: 99 }, props);
    this.classList = { contains: name => name === 'html5-main-video' };
  }
}

// Loads content.js and returns the event handlers registered on document.
// Drawing is treated as Enabled off, so that no song actually changes.
// endScreen: whether the player shows an end screen. skipEndScreen: the saved "skip to the next song when the end screen appears" value.
async function loadContent({ endScreen = false, skipEndScreen = true } = {}) {
  const handlers = {};
  const page = { endScreen };
  const context = {
    console,
    URL,
    URLSearchParams,
    HTMLVideoElement: FakeVideo,
    Element: FakeElement,
    location: {
      hostname: 'www.youtube.com', pathname: '/watch', search: '?v=a&list=PLx', origin: 'https://www.youtube.com',
      href: 'https://www.youtube.com/watch?v=a&list=PLx',
    },
    document: {
      addEventListener: (type, handler) => { handlers[type] = handler; },
      querySelector: selector => (page.endScreen && selector.includes('ytp-ce-element-show') ? {} : null),
      querySelectorAll: () => [],
    },
    chrome: { storage: { onChanged: { addListener() {} } }, i18n: { getUILanguage: () => 'ja' } },
    ShuffleCore,
    ShuffleStore: {
      EXCLUSIONS_KEY: 'exclusions',
      getSettings: async () => ({ isEnabled: false, isLoop: true }),
      getExclusions: async () => ({ ...ShuffleCore.DEFAULT_EXCLUSIONS, skipEndScreen }),
    },
    YoutubeApi: {},
  };
  vm.createContext(context);
  vm.runInContext(CONTENT_SOURCE, context);
  // Wait until the stored values are read on load (loadPlaybackOptions).
  await new Promise(resolve => setImmediate(resolve));
  const lastAdvanceAt = () => vm.runInContext('session.lastAdvanceAt', context);
  const resetAdvance = () => vm.runInContext('session.lastAdvanceAt = 0', context);
  return { handlers, lastAdvanceAt, resetAdvance, page };
}

test('end of song: starts moving to the next song when the video loop is off', async () => {
  const { handlers, lastAdvanceAt } = await loadContent();
  handlers.timeupdate({ target: new FakeVideo({ loop: false }) });
  assert.ok(lastAdvanceAt() > 0);
});

test('end of song: does not move on when the video loop is on', async () => {
  const { handlers, lastAdvanceAt } = await loadContent();
  handlers.timeupdate({ target: new FakeVideo({ loop: true }) });
  assert.equal(lastAdvanceAt(), 0);
});

test('end of song: does not move on while more than 2 seconds are left', async () => {
  const { handlers, lastAdvanceAt } = await loadContent();
  handlers.timeupdate({ target: new FakeVideo({ currentTime: 90 }) });
  assert.equal(lastAdvanceAt(), 0);
});

// A video with 20 seconds left (where the end screen starts).
const AT_END_SCREEN = { duration: 160, currentTime: 140 };

test('end screen: starts moving to the next song as soon as it appears', async () => {
  const { handlers, lastAdvanceAt } = await loadContent({ endScreen: true });
  handlers.timeupdate({ target: new FakeVideo(AT_END_SCREEN) });
  assert.ok(lastAdvanceAt() > 0);
});

test('end screen: does not move on when the switch is off', async () => {
  const { handlers, lastAdvanceAt } = await loadContent({ endScreen: true, skipEndScreen: false });
  handlers.timeupdate({ target: new FakeVideo(AT_END_SCREEN) });
  assert.equal(lastAdvanceAt(), 0);
});

test('end screen: does not move on when the video loop is on', async () => {
  const { handlers, lastAdvanceAt } = await loadContent({ endScreen: true });
  handlers.timeupdate({ target: new FakeVideo({ ...AT_END_SCREEN, loop: true }) });
  assert.equal(lastAdvanceAt(), 0);
});

test('end screen: does not move on when no end screen is shown', async () => {
  const { handlers, lastAdvanceAt } = await loadContent({ endScreen: false });
  handlers.timeupdate({ target: new FakeVideo(AT_END_SCREEN) });
  assert.equal(lastAdvanceAt(), 0);
});

test('end screen: tries only once per video (the end-of-song check still works)', async () => {
  const { handlers, lastAdvanceAt, resetAdvance } = await loadContent({ endScreen: true });
  handlers.timeupdate({ target: new FakeVideo(AT_END_SCREEN) });
  assert.ok(lastAdvanceAt() > 0);
  resetAdvance();
  handlers.timeupdate({ target: new FakeVideo(AT_END_SCREEN) });
  assert.equal(lastAdvanceAt(), 0);
  handlers.timeupdate({ target: new FakeVideo({ duration: 160, currentTime: 159 }) });
  assert.ok(lastAdvanceAt() > 0);
});
