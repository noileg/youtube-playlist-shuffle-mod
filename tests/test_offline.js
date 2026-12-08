// Unit tests for the parts of the extension that can be checked without a browser. No requests are sent to YouTube.
// Usage: node --test tests/test_offline.js

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const EXT_DIR = path.join(__dirname, '..', 'extension');
const YoutubeApi = require(path.join(EXT_DIR, 'js', 'youtube-api.js'));
const { ShuffleCore, ShuffleStore } = require(path.join(EXT_DIR, 'js', 'manager.js'));

function videos(...ids) {
  return ids.map(id => ({ id, title: `title ${id}` }));
}

function stateOf(videoList, order, pointer = 0) {
  return { generation: 'g', videos: videoList, order: order.slice(), pointer, fallback: null };
}

function excludeIds(...ids) {
  const set = new Set(ids);
  return async (id) => set.has(id);
}

// ---- Title filter ----

test('normalization absorbs the full-width ＃ and letter case', () => {
  assert.equal(ShuffleCore.normalizeText('＃Shorts'), '#shorts');
  assert.ok(ShuffleCore.isTitleExcluded('MV ＃Shorts', ShuffleCore.parsePatterns('#SHORT')));
  assert.ok(!ShuffleCore.isTitleExcluded('MV full ver.', ShuffleCore.parsePatterns('#short')));
});

test('title filter: one per line; surrounding spaces and empty lines are ignored', () => {
  assert.deepEqual(ShuffleCore.parsePatterns('  #short \r\n\n Live\n   \n'), ['#short', 'live']);
  assert.deepEqual(ShuffleCore.parsePatterns(''), []);
  assert.deepEqual(ShuffleCore.parsePatterns(undefined), []);
});

test('exclusionKey: equivalent settings give the same string, a different Shorts switch gives another', () => {
  const a = ShuffleCore.exclusionKey({ excludeShorts: true, titleText: '#Short\n' });
  const b = ShuffleCore.exclusionKey({ excludeShorts: true, titleText: ' #short' });
  const c = ShuffleCore.exclusionKey({ excludeShorts: false, titleText: '#short' });
  assert.equal(a, b);
  assert.notEqual(a, c);
});

// ---- Order ----

test('makeOrder: a permutation with nothing missing or duplicated', () => {
  const ids = ['a', 'b', 'c', 'd', 'e'];
  const order = ShuffleCore.makeOrder(ids);
  assert.deepEqual(order.slice().sort(), ids);
  assert.deepEqual(ids, ['a', 'b', 'c', 'd', 'e']);
});

test('makeOrder: avoidFirst never comes first', () => {
  for (let i = 0; i < 300; i++) {
    const order = ShuffleCore.makeOrder(['a', 'b', 'c'], 'a');
    assert.notEqual(order[0], 'a');
  }
  assert.deepEqual(ShuffleCore.makeOrder(['a'], 'a'), ['a']);
});

test('makeOrder: avoidFirst is swapped away even when the random numbers put it first', () => {
  // First compute the order for a random() that always returns 0, then pass its head as avoidFirst; with the same numbers it would come first before the swap.
  const zero = () => 0;
  const plain = ShuffleCore.makeOrder(['a', 'b', 'c'], undefined, zero);
  const order = ShuffleCore.makeOrder(['a', 'b', 'c'], plain[0], zero);
  assert.notEqual(order[0], plain[0]);
});

// ---- Drawing ----

test('drawNext: skips excluded songs and the current song, in order', async () => {
  const state = stateOf(videos('a', 'b', 'c', 'd'), ['a', 'b', 'c', 'd']);
  const ctx = { isLoop: false, currentVideoId: 'a', isExcluded: excludeIds('c') };
  assert.deepEqual(await ShuffleCore.drawNext(state, ctx), { action: 'play', videoId: 'b' });
  ctx.currentVideoId = 'b';
  assert.deepEqual(await ShuffleCore.drawNext(state, ctx), { action: 'play', videoId: 'd' });
  assert.equal(state.pointer, 4);
});

test('drawNext: stop when Loop is off and the cycle is over', async () => {
  const state = stateOf(videos('a', 'b'), ['a', 'b'], 2);
  const result = await ShuffleCore.drawNext(state, { isLoop: false, currentVideoId: 'b', isExcluded: excludeIds() });
  assert.deepEqual(result, { action: 'stop' });
});

test('drawNext: stop (not fallback) when Loop is off and the rest of the cycle is all excluded', async () => {
  const state = stateOf(videos('a', 'b', 'c'), ['a', 'b', 'c'], 1);
  const result = await ShuffleCore.drawNext(state, { isLoop: false, currentVideoId: 'a', isExcluded: excludeIds('b', 'c') });
  assert.deepEqual(result, { action: 'stop' });
});

test('drawNext: a new order when Loop is on and the cycle is over, without the current song first', async () => {
  for (let i = 0; i < 100; i++) {
    const state = stateOf(videos('a', 'b', 'c'), ['a', 'b', 'c'], 3);
    const result = await ShuffleCore.drawNext(state, { isLoop: true, currentVideoId: 'c', isExcluded: excludeIds() });
    assert.equal(result.action, 'play');
    assert.notEqual(result.videoId, 'c');
    assert.notEqual(state.order[0], 'c');
    assert.equal(state.pointer, 1);
    assert.deepEqual(state.order.slice().sort(), ['a', 'b', 'c']);
  }
});

test('drawNext: fallback (to the first video) when nothing is drawable from the start of a cycle; pointer goes back to the start', async () => {
  const state = stateOf(videos('a', 'b', 'c'), ['c', 'a', 'b'], 0);
  const result = await ShuffleCore.drawNext(state, { isLoop: false, currentVideoId: 'x', isExcluded: excludeIds('a', 'b', 'c') });
  assert.deepEqual(result, { action: 'fallback', videoId: 'a' });
  assert.equal(state.pointer, 0);
});

test('drawNext: fallback when Loop is on and nothing is drawable from mid-cycle through the next cycle', async () => {
  const state = stateOf(videos('a', 'b', 'c'), ['a', 'b', 'c'], 1);
  const result = await ShuffleCore.drawNext(state, { isLoop: true, currentVideoId: 'a', isExcluded: excludeIds('a', 'b', 'c') });
  assert.deepEqual(result, { action: 'fallback', videoId: 'a' });
});

test('drawNext: fallback when the only drawable song is the current one', async () => {
  const state = stateOf(videos('a', 'b'), ['a', 'b'], 0);
  const result = await ShuffleCore.drawNext(state, { isLoop: true, currentVideoId: 'a', isExcluded: excludeIds('b') });
  assert.equal(result.action, 'fallback');
});

test('makeExclusionChecker: no Shorts check for songs excluded by title or when Shorts exclusion is off', async () => {
  const state = stateOf([{ id: 'a', title: 'Song #shorts' }, { id: 'b', title: 'Song' }], ['a', 'b']);
  const asked = [];
  const lookup = async (id) => { asked.push(id); return id === 'b'; };
  const on = ShuffleCore.makeExclusionChecker(state, { excludeShorts: true, titleText: '#short' }, lookup);
  assert.equal(await on('a'), true);
  assert.equal(await on('b'), true);
  assert.deepEqual(asked, ['b']);
  const off = ShuffleCore.makeExclusionChecker(state, { excludeShorts: false, titleText: '' }, lookup);
  assert.equal(await off('b'), false);
  assert.deepEqual(asked, ['b']);
});

test('makeExclusionChecker: songs that cannot be told (null) are kept', async () => {
  const state = stateOf(videos('a'), ['a']);
  const check = ShuffleCore.makeExclusionChecker(state, { excludeShorts: true, titleText: '' }, async () => null);
  assert.equal(await check('a'), false);
});

test('upcomingIds: up to count songs from pointer that are not excluded by title', () => {
  const state = stateOf(
    [{ id: 'a', title: 'x' }, { id: 'b', title: 'y #short' }, { id: 'c', title: 'z' }, { id: 'd', title: 'w' }],
    ['a', 'b', 'c', 'd'], 0);
  assert.deepEqual(ShuffleCore.upcomingIds(state, { currentVideoId: 'a', patterns: ['#short'], count: 3 }), ['c', 'd']);
  assert.deepEqual(ShuffleCore.upcomingIds(state, { currentVideoId: null, patterns: [], count: 2 }), ['a', 'b']);
});

test('isSupportedListId: mixes, Watch later and Liked videos are not supported', () => {
  assert.ok(ShuffleCore.isSupportedListId('PLsezBU1tkb0lHp15BC0gBCW84bWrPNtgE'));
  assert.ok(!ShuffleCore.isSupportedListId('RDabc'));
  assert.ok(!ShuffleCore.isSupportedListId('WL'));
  assert.ok(!ShuffleCore.isSupportedListId('LL'));
  assert.ok(!ShuffleCore.isSupportedListId(null));
});

// ---- Reading browse responses ----

function lockup(id, title) {
  return { lockupViewModel: { contentId: id, metadata: { lockupMetadataViewModel: { title: { content: title } } } } };
}

function continuationVM(token) {
  return { continuationItemViewModel: { continuationCommand: { innertubeCommand: { continuationCommand: { token } } } } };
}

function firstPage(items, extraSection) {
  const sections = [{ itemSectionRenderer: { contents: items } }];
  if (extraSection) {
    sections.push(extraSection);
  }
  return { contents: { twoColumnBrowseResultsRenderer: { tabs: [{ tabRenderer: { content: { sectionListRenderer: { contents: sections } } } }] } } };
}

function continuationPage(items) {
  return { onResponseReceivedActions: [{ appendContinuationItemsAction: { continuationItems: items } }] };
}

test('parseItems: items and continuation token in the new format', () => {
  const parsed = YoutubeApi.parseItems([lockup('a', 'A'), lockup('b', 'B'), continuationVM('T1')]);
  assert.deepEqual(parsed, { videos: [{ id: 'a', title: 'A' }, { id: 'b', title: 'B' }], token: 'T1' });
});

test('parseItems: items and continuation token in the old format', () => {
  const parsed = YoutubeApi.parseItems([
    { playlistVideoRenderer: { videoId: 'a', title: { runs: [{ text: 'A' }, { text: '1' }] } } },
    { continuationItemRenderer: { continuationEndpoint: { continuationCommand: { token: 'T' } } } },
  ]);
  assert.deepEqual(parsed, { videos: [{ id: 'a', title: 'A1' }], token: 'T' });
});

test('firstPageItems: ignores the continuationItemViewModel in sectionListRenderer.contents[1]', () => {
  const json = firstPage([lockup('a', 'A')], continuationVM('WRONG'));
  const parsed = YoutubeApi.parseItems(YoutubeApi.firstPageItems(json));
  assert.equal(parsed.token, null);
  assert.deepEqual(parsed.videos.map(v => v.id), ['a']);
});

test('firstPageItems: old format (items wrapped in playlistVideoListRenderer)', () => {
  const json = firstPage([{ playlistVideoListRenderer: { contents: [{ playlistVideoRenderer: { videoId: 'a', title: { simpleText: 'A' } } }] } }]);
  assert.deepEqual(YoutubeApi.parseItems(YoutubeApi.firstPageItems(json)).videos, [{ id: 'a', title: 'A' }]);
});

test('fetchPlaylist: follows continuation tokens through all pages and merges duplicates; no cookies, hl is sent', async () => {
  const pages = [
    firstPage([lockup('a', 'A'), lockup('b', 'B'), continuationVM('T1')]),
    continuationPage([lockup('b', 'B'), lockup('c', 'C'), continuationVM('T2')]),
    continuationPage([lockup('d', 'D')]),
  ];
  const requests = [];
  const fakeFetch = async (url, init) => {
    requests.push({ url, init, body: JSON.parse(init.body) });
    const json = pages[requests.length - 1];
    return { ok: true, status: 200, json: async () => json };
  };
  const result = await YoutubeApi.fetchPlaylist('PLx', { clientVersion: '2.1', hl: 'ja', gl: 'JP' }, fakeFetch);
  assert.deepEqual(result.map(v => v.id), ['a', 'b', 'c', 'd']);
  assert.equal(requests.length, 3);
  assert.equal(requests[0].url, 'https://www.youtube.com/youtubei/v1/browse?prettyPrint=false');
  assert.equal(requests[0].body.browseId, 'VLPLx');
  assert.deepEqual(requests[0].body.context.client, { clientName: 'WEB', clientVersion: '2.1', hl: 'ja', gl: 'JP' });
  assert.equal(requests[1].body.continuation, 'T1');
  assert.equal(requests[2].body.continuation, 'T2');
  assert.ok(requests.every(r => r.init.credentials === 'omit' && r.init.method === 'POST'));
});

test('fetchPlaylist: uses the fallback clientVersion when none is given; HTTP errors throw', async () => {
  let sentClient;
  const okFetch = async (url, init) => {
    sentClient = JSON.parse(init.body).context.client;
    return { ok: true, status: 200, json: async () => firstPage([]) };
  };
  assert.deepEqual(await YoutubeApi.fetchPlaylist('PLx', {}, okFetch), []);
  assert.deepEqual(sentClient, { clientName: 'WEB', clientVersion: YoutubeApi.FALLBACK_CLIENT_VERSION });
  const badFetch = async () => ({ ok: false, status: 400, json: async () => ({}) });
  await assert.rejects(YoutubeApi.fetchPlaylist('PLx', {}, badFetch), /400/);
});

test('checkShorts: 200 is a Short, opaqueredirect and 3xx are not, anything else is unknown', async () => {
  const respond = (response) => async (url, init) => {
    assert.equal(url, 'https://www.youtube.com/shorts/abc');
    assert.equal(init.method, 'HEAD');
    assert.equal(init.redirect, 'manual');
    return response;
  };
  assert.equal(await YoutubeApi.checkShorts('abc', respond({ type: 'basic', status: 200 })), true);
  assert.equal(await YoutubeApi.checkShorts('abc', respond({ type: 'opaqueredirect', status: 0 })), false);
  assert.equal(await YoutubeApi.checkShorts('abc', respond({ type: 'basic', status: 303 })), false);
  assert.equal(await YoutubeApi.checkShorts('abc', respond({ type: 'basic', status: 404 })), null);
});

test('readClientConfig: reads clientVersion, HL and GL from the embedded ytcfg; falls back to the html lang', () => {
  const doc = (scripts, lang) => ({
    documentElement: { lang },
    querySelectorAll: () => scripts.map(textContent => ({ textContent })),
  });
  const text = 'ytcfg.set({"HL":"ja","GL":"JP","INNERTUBE_CLIENT_VERSION":"2.20261201.00.00"});';
  assert.deepEqual(YoutubeApi.readClientConfig(doc(['var a = 1;', text], 'ja-JP')),
    { clientVersion: '2.20261201.00.00', hl: 'ja', gl: 'JP' });
  assert.deepEqual(YoutubeApi.readClientConfig(doc(['var a = 1;'], 'ja-JP')),
    { clientVersion: null, hl: 'ja-JP', gl: null });
});

// ---- Storage ----

function installFakeStorage() {
  const data = {};
  const local = {
    async get(keys) {
      if (keys === null) {
        return structuredClone(data);
      }
      const list = Array.isArray(keys) ? keys : [keys];
      const out = {};
      for (const key of list) {
        if (key in data) {
          out[key] = structuredClone(data[key]);
        }
      }
      return out;
    },
    async set(items) {
      Object.assign(data, structuredClone(items));
    },
    async remove(keys) {
      for (const key of Array.isArray(keys) ? keys : [keys]) {
        delete data[key];
      }
    },
  };
  globalThis.chrome = { storage: { local } };
  return data;
}

test('ShuffleStore: defaults are Enabled and Loop on, Shorts excluded, empty title filter, skip end screen on', async () => {
  installFakeStorage();
  assert.deepEqual(await ShuffleStore.getSettings('PLx'), { isEnabled: true, isLoop: true });
  assert.deepEqual(await ShuffleStore.getExclusions(), { excludeShorts: true, titleText: '', skipEndScreen: true });
  // Exclusion settings saved before the end screen setting existed get its default (on) filled in.
  await ShuffleStore.saveExclusions({ excludeShorts: false, titleText: 'live' });
  assert.deepEqual(await ShuffleStore.getExclusions(), { excludeShorts: false, titleText: 'live', skipEndScreen: true });
  assert.equal(await ShuffleStore.getShorts('abc'), undefined);
  await ShuffleStore.saveSettings('PLx', { isLoop: false });
  assert.deepEqual(await ShuffleStore.getSettings('PLx'), { isEnabled: true, isLoop: false });
});

test('ShuffleStore.setStateIfCurrent: does not overwrite a state that was removed or recreated meanwhile', async () => {
  installFakeStorage();
  const state = stateOf(videos('a'), ['a']);
  await ShuffleStore.setState('PLx', state);
  assert.equal(await ShuffleStore.setStateIfCurrent('PLx', { ...state, pointer: 1 }), true);
  await ShuffleStore.removeState('PLx');
  assert.equal(await ShuffleStore.setStateIfCurrent('PLx', { ...state, pointer: 1 }), false);
  assert.equal(await ShuffleStore.getState('PLx'), null);
  await ShuffleStore.setState('PLx', { ...state, generation: 'new' });
  assert.equal(await ShuffleStore.setStateIfCurrent('PLx', { ...state, pointer: 1 }), false);
});

test('ShuffleStore.clearListData: removes only per-playlist settings and states, keeping exclusions and Shorts results', async () => {
  const data = installFakeStorage();
  await ShuffleStore.saveSettings('PLx', { isEnabled: false });
  await ShuffleStore.setState('PLx', stateOf(videos('a'), ['a']));
  await ShuffleStore.saveExclusions({ excludeShorts: false, titleText: 'live' });
  await ShuffleStore.setShorts('abc', true);
  await ShuffleStore.clearListData();
  assert.deepEqual(Object.keys(data).sort(), ['exclusions', 'shorts:abc']);
});

// ---- Extension files ----

test('manifest and messages.json parse as JSON and every file the manifest loads exists', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(EXT_DIR, 'manifest.json'), 'utf8'));
  for (const script of manifest.content_scripts.flatMap(c => c.js)) {
    assert.ok(fs.existsSync(path.join(EXT_DIR, script)), script);
  }
  assert.ok(fs.existsSync(path.join(EXT_DIR, manifest.action.default_popup)));
  const en = JSON.parse(fs.readFileSync(path.join(EXT_DIR, '_locales', 'en', 'messages.json'), 'utf8'));
  const ja = JSON.parse(fs.readFileSync(path.join(EXT_DIR, '_locales', 'ja', 'messages.json'), 'utf8'));
  assert.deepEqual(Object.keys(ja).sort(), Object.keys(en).sort());
  const descriptionKey = manifest.description.match(/^__MSG_(.+)__$/)[1];
  assert.ok(en[descriptionKey]);
});

test('every data-i18n key used in index.html exists in messages.json', () => {
  const html = fs.readFileSync(path.join(EXT_DIR, 'index.html'), 'utf8');
  const en = JSON.parse(fs.readFileSync(path.join(EXT_DIR, '_locales', 'en', 'messages.json'), 'utf8'));
  const keys = [...html.matchAll(/data-i18n(?:-title)?="([^"]+)"/g)].map(m => m[1]);
  assert.ok(keys.length > 0);
  for (const key of keys) {
    assert.ok(en[key], key);
  }
});

// ---- Titles in several languages ----

test('titleLanguages: drops empty values and merges languages with the same primary subtag', () => {
  assert.deepEqual(YoutubeApi.titleLanguages('en', 'ja'), ['en', 'ja']);
  assert.deepEqual(YoutubeApi.titleLanguages('en', 'en-US'), ['en']);
  assert.deepEqual(YoutubeApi.titleLanguages(null, 'ja'), ['ja']);
  assert.deepEqual(YoutubeApi.titleLanguages(), []);
});

// A fake browse that returns a different title per hl. Only translated videos change their title with hl.
function fakeBrowseByLanguage({ translated = new Set(['a']), failFor = null } = {}) {
  const requests = [];
  const fetchImpl = async (url, init) => {
    const body = JSON.parse(init.body);
    const hl = body.context.client.hl;
    requests.push(hl);
    if (hl === failFor) {
      return { ok: false, status: 500, json: async () => ({}) };
    }
    const items = ['a', 'b'].map(id => lockup(id, translated.has(id) ? `${id} in ${hl}` : `${id} original`));
    return { ok: true, status: 200, json: async () => firstPage(items) };
  };
  return { fetchImpl, requests };
}

test('fetchPlaylistInLanguages: fetches each language and adds only differing titles; order comes from the first language', async () => {
  const { fetchImpl, requests } = fakeBrowseByLanguage();
  const result = await YoutubeApi.fetchPlaylistInLanguages('PLx', { hl: 'en' }, ['en', 'ja'], fetchImpl);
  assert.deepEqual(requests, ['en', 'ja']);
  assert.deepEqual(result, [
    { id: 'a', titles: ['a in en', 'a in ja'] },
    { id: 'b', titles: ['b original'] },
  ]);
});

test('fetchPlaylistInLanguages: returns the list of the first language even if the second one fails', async () => {
  const { fetchImpl } = fakeBrowseByLanguage({ failFor: 'ja' });
  const originalWarn = console.warn;
  console.warn = () => {};
  try {
    const result = await YoutubeApi.fetchPlaylistInLanguages('PLx', {}, ['en', 'ja'], fetchImpl);
    assert.deepEqual(result.map(v => v.titles), [['a in en'], ['b original']]);
  } finally {
    console.warn = originalWarn;
  }
});

test('exclusion: a song is excluded if its title in any language matches; lists from an earlier version with a single title still work', async () => {
  const state = stateOf([
    { id: 'a', titles: ['[Mirishita] In-game song MV', '【ミリシタ】ゲーム内楽曲 MV'] },
    { id: 'b', title: '【ミリシタ】セカンドヘアスタイル' },
    { id: 'c', titles: ['Other song'] },
  ], ['a', 'b', 'c']);
  const check = ShuffleCore.makeExclusionChecker(state, { excludeShorts: false, titleText: 'ゲーム内楽曲\nセカンドヘア' }, async () => null);
  assert.equal(await check('a'), true);
  assert.equal(await check('b'), true);
  assert.equal(await check('c'), false);
  assert.deepEqual(ShuffleCore.upcomingIds(state, { currentVideoId: null, patterns: ShuffleCore.parsePatterns('ミリシタ'), count: 3 }), ['c']);
});

