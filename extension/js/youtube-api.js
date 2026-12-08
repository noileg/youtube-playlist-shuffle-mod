// Calls to YouTube's internal API: fetching every item of a playlist (browse) and telling whether a video is a Short (HEAD).
// Loaded as a content script, and also required by the Node unit tests.

const YoutubeApi = (() => {
  // Used when clientVersion cannot be read from the page. Every item was fetched with this value on 2026-10-26.
  const FALLBACK_CLIENT_VERSION = '2.20261023.01.00';
  // A playlist holds at most 5000 videos and each response returns 100, so 50 requests are enough. The cap stops the loop even if responses are broken.
  const MAX_PAGES = 60;

  // Content scripts run in an isolated world and cannot read the page's window.ytcfg directly.
  // Instead, the needed values are pulled out of the ytcfg.set({...}) text embedded in the page with regular expressions.
  // hl is used as one of the languages the playlist is fetched in (fetchPlaylistInLanguages).
  function readClientConfig(doc) {
    const config = { clientVersion: null, hl: doc.documentElement?.lang || null, gl: null };
    for (const script of doc.querySelectorAll('script')) {
      const text = script.textContent;
      if (!text || !text.includes('"INNERTUBE_CLIENT_VERSION"')) {
        continue;
      }
      const version = text.match(/"INNERTUBE_CLIENT_VERSION":"([^"]+)"/);
      if (!version) {
        continue;
      }
      config.clientVersion = version[1];
      const hl = text.match(/"HL":"([^"]+)"/);
      const gl = text.match(/"GL":"([^"]+)"/);
      if (hl) {
        config.hl = hl[1];
      }
      config.gl = gl ? gl[1] : null;
      break;
    }
    return config;
  }

  function buildClient(config) {
    const client = {
      clientName: 'WEB',
      clientVersion: (config && config.clientVersion) || FALLBACK_CLIENT_VERSION,
    };
    if (config && config.hl) {
      client.hl = config.hl;
    }
    if (config && config.gl) {
      client.gl = config.gl;
    }
    return client;
  }

  // Returns the array of video items in the first response.
  function firstPageItems(json) {
    const tabs = json?.contents?.twoColumnBrowseResultsRenderer?.tabs || [];
    for (const tab of tabs) {
      const sections = tab?.tabRenderer?.content?.sectionListRenderer?.contents || [];
      // sectionListRenderer.contents[1] also has a continuationItemViewModel, but sending its token returns no items.
      // The items live inside itemSectionRenderer, so only that is read.
      for (const section of sections) {
        const contents = section?.itemSectionRenderer?.contents;
        if (!Array.isArray(contents)) {
          continue;
        }
        // In the old format, the items are wrapped once more in playlistVideoListRenderer.
        const wrapped = contents.find(c => c?.playlistVideoListRenderer);
        if (wrapped) {
          return wrapped.playlistVideoListRenderer.contents || [];
        }
        return contents;
      }
    }
    return [];
  }

  // Returns the array of video items in a continuation response.
  function continuationItems(json) {
    const items = [];
    for (const action of json?.onResponseReceivedActions || []) {
      const appended = action?.appendContinuationItemsAction?.continuationItems;
      if (Array.isArray(appended)) {
        items.push(...appended);
      }
    }
    return items;
  }

  function textOf(value) {
    if (!value) {
      return '';
    }
    if (typeof value.content === 'string') {
      return value.content;
    }
    if (typeof value.simpleText === 'string') {
      return value.simpleText;
    }
    if (Array.isArray(value.runs)) {
      return value.runs.map(r => r.text || '').join('');
    }
    return '';
  }

  // Extracts the videos (id and title) and the continuation token from a list of items.
  // Reads both the new format (lockupViewModel / continuationItemViewModel) and the old one (playlistVideoRenderer / continuationItemRenderer).
  function parseItems(items) {
    const videos = [];
    let token = null;
    for (const item of items || []) {
      if (item?.lockupViewModel) {
        const lockup = item.lockupViewModel;
        if (lockup.contentId) {
          videos.push({
            id: lockup.contentId,
            title: textOf(lockup.metadata?.lockupMetadataViewModel?.title),
          });
        }
      } else if (item?.playlistVideoRenderer) {
        const renderer = item.playlistVideoRenderer;
        if (renderer.videoId) {
          videos.push({ id: renderer.videoId, title: textOf(renderer.title) });
        }
      } else if (item?.continuationItemViewModel) {
        token = item.continuationItemViewModel.continuationCommand?.innertubeCommand?.continuationCommand?.token
          || token;
      } else if (item?.continuationItemRenderer) {
        token = item.continuationItemRenderer.continuationEndpoint?.continuationCommand?.token || token;
      }
    }
    return { videos, token };
  }

  // Fetches every item of a playlist, in playlist order. A video that appears twice is kept once.
  // Cookies are not sent: only logged-out responses have been verified, and the behavior with login cookies is unknown.
  async function fetchPlaylist(listId, config, fetchImpl = fetch, origin = 'https://www.youtube.com') {
    const client = buildClient(config);
    const url = `${origin}/youtubei/v1/browse?prettyPrint=false`;
    let body = { context: { client }, browseId: 'VL' + listId };
    const videos = [];
    const seen = new Set();
    for (let page = 0; page < MAX_PAGES; page++) {
      const response = await fetchImpl(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        credentials: 'omit',
      });
      if (!response.ok) {
        throw new Error(`browse returned ${response.status}`);
      }
      const json = await response.json();
      const items = page === 0 ? firstPageItems(json) : continuationItems(json);
      const parsed = parseItems(items);
      for (const video of parsed.videos) {
        if (!seen.has(video.id)) {
          seen.add(video.id);
          videos.push(video);
        }
      }
      if (!parsed.token) {
        break;
      }
      body = { context: { client }, continuation: parsed.token };
    }
    return videos;
  }

  // The languages to fetch the playlist in. Languages with the same primary subtag (en and en-US) are merged into one.
  function titleLanguages(...candidates) {
    const result = [];
    const seen = new Set();
    for (const candidate of candidates) {
      if (!candidate) {
        continue;
      }
      const primary = String(candidate).toLowerCase().split(/[-_]/)[0];
      if (!seen.has(primary)) {
        seen.add(primary);
        result.push(candidate);
      }
    }
    return result;
  }

  // browse auto-translates some titles into the hl language, while videos already in that language keep their original titles.
  // So the playlist is fetched in several languages and each video keeps its titles in all of them; a title filter matches if any of them matches.
  // The playlist order comes from the first language. If a later language fails, what was fetched so far is returned.
  async function fetchPlaylistInLanguages(listId, config, languages, fetchImpl = fetch, origin = 'https://www.youtube.com') {
    const [first, ...rest] = languages.length > 0 ? languages : [config && config.hl];
    const base = await fetchPlaylist(listId, { ...config, hl: first }, fetchImpl, origin);
    const videos = base.map(video => ({ id: video.id, titles: video.title ? [video.title] : [] }));
    const byId = new Map(videos.map(video => [video.id, video]));
    for (const hl of rest) {
      let other;
      try {
        other = await fetchPlaylist(listId, { ...config, hl }, fetchImpl, origin);
      } catch (error) {
        console.warn(`[Youtube Playlist Shuffle (mod)] failed to load titles in ${hl}`, error);
        continue;
      }
      for (const video of other) {
        const target = byId.get(video.id);
        if (target && video.title && !target.titles.includes(video.title)) {
          target.titles.push(video.title);
        }
      }
    }
    return videos;
  }

  // youtube.com/shorts/<ID> returns 200 for a Short and a 303 to /watch?v=<ID> for a regular video.
  // HEAD has no body. Returns true for a Short, false for a regular video, and null when it cannot tell.
  async function checkShorts(videoId, fetchImpl = fetch, origin = 'https://www.youtube.com') {
    const response = await fetchImpl(`${origin}/shorts/${encodeURIComponent(videoId)}`, {
      method: 'HEAD',
      redirect: 'manual',
      credentials: 'omit',
      cache: 'no-store',
    });
    // With redirect: 'manual', the browser's fetch returns a redirect as an opaqueredirect response with status 0.
    // Node's fetch returns the 3xx response as is.
    if (response.type === 'opaqueredirect') {
      return false;
    }
    if (response.status >= 300 && response.status < 400) {
      return false;
    }
    if (response.status === 200) {
      return true;
    }
    return null;
  }

  return {
    FALLBACK_CLIENT_VERSION,
    readClientConfig,
    buildClient,
    firstPageItems,
    continuationItems,
    parseItems,
    fetchPlaylist,
    titleLanguages,
    fetchPlaylistInLanguages,
    checkShorts,
  };
})();

if (typeof module !== 'undefined' && module.exports) {
  module.exports = YoutubeApi;
}
