import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test, { mock } from "node:test";
import {
  getListenBrainzData,
  renderYouTubeMusicCard,
} from "./generate-youtube-music-profile.mjs";
import { getSteamData, renderSteamCard } from "./generate-steam-profile.mjs";

const youtubeMusicTemplate = await readFile(new URL("../templates/youtube-music.svg", import.meta.url), "utf8");
const steamTemplate = await readFile(new URL("../templates/steam.svg", import.meta.url), "utf8");

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function setTestEnv(values) {
  const previous = new Map(Object.keys(values).map((key) => [key, process.env[key]]));
  Object.assign(process.env, values);
  return () => {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  };
}

test("YouTube Music profile template fills data and escapes values", () => {
  const svg = renderYouTubeMusicCard({
    displayName: "Diyo & <Friends>",
    albumImage: "https://i.scdn.co/image/cover?a=1&b=2",
    listenLabel: "LATEST LISTEN",
    trackName: "Track <One>",
    artistName: "Artist & Band",
    albumName: "Album",
    listenTime: "LISTENED NOV 14, 22:13 UTC",
    topArtist: "Top Artist",
    topArtistListens: 10,
    topArtistRange: "LAST MONTH",
    recent1: {
      image: "javascript:alert(1)",
      track: "Recent Track",
      artist: "Recent Artist",
    },
    recent2: {
      image: "",
      track: "Second Track",
      artist: "Second Artist",
    },
  }, youtubeMusicTemplate);

  assert.match(svg, /Diyo &amp; &lt;Friends&gt;/);
  assert.match(svg, /Track &lt;One&gt;/);
  assert.match(svg, /Artist &amp; Band/);
  assert.match(svg, /LISTENED NOV 14, 22:13 UTC/);
  assert.match(svg, /10 LISTENS/);
  assert.doesNotMatch(svg, /<linearGradient\b|url\(#background\)/);
  assert.match(svg, /fill="#1a1b26"/);
  assert.match(svg, /YOUTUBE MUSIC/);
  assert.doesNotMatch(svg, /#ff0033/);
  assert.match(svg, /href=""/);
  assert.doesNotMatch(svg, /\{\{[a-z_]+\}\}/);
});

test("ListenBrainz generator fetches recent listens and monthly top artist", async () => {
  const restoreEnv = setTestEnv({ LISTENBRAINZ_USERNAME: "yo dev" });
  const requestedUrls = [];
  const requestHeaders = [];
  const fetchMock = mock.method(globalThis, "fetch", async (input, options) => {
    const url = new URL(input);
    requestedUrls.push(url);
    requestHeaders.push({ hostname: url.hostname, headers: options?.headers });

    if (
      url.pathname === "/1/user/yo%20dev/listens" &&
      url.searchParams.get("count") === "100"
    ) {
      return jsonResponse({
        payload: {
          listens: [
            {
              listened_at: 1700000000,
              track_metadata: {
                track_name: "Recent",
                artist_name: "Recent Artist",
                release_name: "Recent Album",
                mbid_mapping: {
                  release_mbid: "11111111-1111-4111-8111-111111111111",
                  caa_release_mbid: "22222222-2222-4222-8222-222222222222",
                },
              },
            },
            {
              listened_at: 1699999000,
              track_metadata: {
                track_name: "Second",
                artist_name: "Second Artist",
              },
            },
          ],
        },
      });
    }
    if (url.pathname === "/1/stats/user/yo%20dev/artists") {
      return jsonResponse({
        payload: {
          artists: [{ artist_name: "Top Artist", listen_count: 42 }],
        },
      });
    }
    if (url.hostname === "coverartarchive.org") {
      return new Response(null, {
        status: 307,
        headers: { location: "https://archive.org/test-cover.jpg" },
      });
    }
    if (url.hostname === "archive.org") {
      return new Response(new Uint8Array([1, 2, 3, 4]), {
        headers: { "content-type": "image/jpeg" },
      });
    }
    throw new Error(`Unexpected ListenBrainz request: ${url.pathname}`);
  });

  try {
    const data = await getListenBrainzData();

    assert.equal(data.displayName, "yo dev");
    assert.equal(data.topArtist, "Top Artist");
    assert.equal(data.topArtistListens, 42);
    assert.equal(data.listenLabel, "LATEST LISTEN");
    assert.equal(data.trackName, "Recent");
    assert.equal(data.artistName, "Recent Artist");
    assert.match(data.listenTime, /^LISTENED NOV 14, 22:13 UTC$/);
    assert.equal(data.recent1.track, "Recent");
    assert.equal(data.recent2.track, "Second");
    assert.equal(
      data.albumImage,
      "data:image/jpeg;base64,AQIDBA==",
    );
    assert.equal(data.recent1.image, "data:image/jpeg;base64,AQIDBA==");
    assert.ok(
      requestedUrls.some(
        (url) =>
          url.hostname === "coverartarchive.org" &&
          url.pathname.includes("22222222-2222-4222-8222-222222222222"),
      ),
    );
    const apiUrls = requestedUrls.filter(
      (url) => url.hostname === "api.listenbrainz.org",
    );
    assert.equal(apiUrls.length, 2);
    assert.ok(
      apiUrls.every(
        (url) =>
          url.searchParams.get("range") === (url.pathname.includes("/artists") ? "month" : null),
      ),
    );
    assert.ok(
      requestHeaders
        .filter(({ hostname }) => hostname === "api.listenbrainz.org")
        .every(({ headers }) =>
          headers["User-Agent"].includes("vergiLgood1-profile/1.0"),
        ),
    );
  } finally {
    fetchMock.mock.restore();
    restoreEnv();
  }
});

test("ListenBrainz generator retries a temporary 503 response", async () => {
  const restoreEnv = setTestEnv({ LISTENBRAINZ_USERNAME: "listener" });
  let listenRequests = 0;
  const fetchMock = mock.method(globalThis, "fetch", async (input) => {
    const url = new URL(input);

    if (url.pathname.endsWith("/listens")) {
      listenRequests += 1;
      if (listenRequests === 1) {
        return new Response("Temporary outage", {
          status: 503,
          headers: { "retry-after": "0" },
        });
      }
      return jsonResponse({ payload: { listens: [] } });
    }
    if (url.pathname.endsWith("/artists")) {
      return jsonResponse({ payload: { artists: [] } });
    }
    throw new Error(`Unexpected ListenBrainz request: ${url.pathname}`);
  });

  try {
    const data = await getListenBrainzData();
    assert.equal(data.trackName, "No recent listen");
    assert.equal(listenRequests, 2);
  } finally {
    fetchMock.mock.restore();
    restoreEnv();
  }
});

test("ListenBrainz generator derives a top artist when stats are not ready", async () => {
  const restoreEnv = setTestEnv({ LISTENBRAINZ_USERNAME: "listener" });
  const fetchMock = mock.method(globalThis, "fetch", async (input) => {
    const url = new URL(input);

    if (url.pathname.endsWith("/listens")) {
      return jsonResponse({
        payload: {
          listens: [
            { track_metadata: { artist_name: "Frequent Artist" } },
            { track_metadata: { artist_name: "Other Artist" } },
            { track_metadata: { artist_name: "frequent artist" } },
          ],
        },
      });
    }
    if (url.pathname.endsWith("/artists")) {
      return new Response(null, { status: 204 });
    }
    throw new Error(`Unexpected ListenBrainz request: ${url.pathname}`);
  });

  try {
    const data = await getListenBrainzData();
    assert.equal(data.topArtist, "Frequent Artist");
    assert.equal(data.topArtistListens, 2);
    assert.equal(data.topArtistRange, "RECENT LISTENS");
    assert.equal(data.recent1.track, "No recent listen");
  } finally {
    fetchMock.mock.restore();
    restoreEnv();
  }
});

test("ListenBrainz generator bounds retries when a 503 persists", async () => {
  const restoreEnv = setTestEnv({ LISTENBRAINZ_USERNAME: "listener" });
  let listenRequests = 0;
  const fetchMock = mock.method(globalThis, "fetch", async (input) => {
    const url = new URL(input);

    if (url.pathname.endsWith("/listens")) {
      listenRequests += 1;
      return new Response("Temporary outage", {
        status: 503,
        headers: { "retry-after": "0" },
      });
    }
    throw new Error(`Unexpected ListenBrainz request: ${url.pathname}`);
  });

  try {
    await assert.rejects(
      getListenBrainzData(),
      /ListenBrainz API request failed: \/1\/user\/listener\/listens \(HTTP 503\)/,
    );
    assert.equal(listenRequests, 3);
  } finally {
    fetchMock.mock.restore();
    restoreEnv();
  }
});

test("Steam generator fills profile statistics and escapes API values", () => {
  const svg = renderSteamCard({
    username: "Player <One> & Co",
    avatarUrl: "data:image/jpeg;base64,AQIDBA==",
    statusColor: "#9ece6a",
    status: "Online",
    level: 23,
    gamesCount: 47,
    totalPlaytime: "812.4h",
    recentGames: [
      {
        name: "Game <One>",
        lastPlayedAt: "Last played Nov 15, 2026",
        playtime: "812.4h",
      },
      {
        name: "Second Game",
        lastPlayedAt: "Last played Nov 14, 2026",
        playtime: "45.0h",
      },
    ],
    gamesWithHistory: 3,
    steamId: "76561199059422206",
  }, steamTemplate);

  assert.match(svg, /Player &lt;One&gt; &amp; Co/);
  assert.match(svg, /Game &lt;One&gt;/);
  assert.match(svg, /Second Game/);
  assert.match(svg, /href="data:image\/jpeg;base64,AQIDBA=="/);
  assert.match(svg, /812\.4h/);
  assert.match(svg, /45\.0h/);
  assert.doesNotMatch(svg, /<linearGradient\b|url\(#bg\)/);
  assert.match(svg, /fill="#1a1b26"/);
  assert.doesNotMatch(svg, /\{\{[a-z_]+\}\}/);
});

test("Steam generator aggregates account and recent-play data", async () => {
  const restoreEnv = setTestEnv({ STEAM_API_KEY: "test-steam-key" });
  const requestedUrls = [];
  const fetchMock = mock.method(globalThis, "fetch", async (input) => {
    const url = new URL(input);
    requestedUrls.push(url);

    if (url.hostname === "avatars.steamstatic.com") {
      return new Response(new Uint8Array([1, 2, 3, 4]), {
        headers: { "content-type": "image/jpeg" },
      });
    }
    if (url.pathname.endsWith("/ISteamUser/GetPlayerSummaries/v2/")) {
      return jsonResponse({
        response: {
          players: [{
            personaname: "Gamer",
            avatarfull: "https://avatars.steamstatic.com/avatar.jpg",
            personastate: 1,
          }],
        },
      });
    }
    if (url.pathname.endsWith("/IPlayerService/GetSteamLevel/v1/")) {
      return jsonResponse({ response: { player_level: 12 } });
    }
    if (url.pathname.endsWith("/IPlayerService/GetOwnedGames/v1/")) {
      return jsonResponse({
        response: {
          game_count: 2,
          games: [
            {
              name: "Recent Game",
              playtime_forever: 180,
              rtime_last_played: Date.parse("2026-11-15T00:00:00Z") / 1000,
            },
            {
              name: "Older Game",
              playtime_forever: 60,
              rtime_last_played: Date.parse("2026-09-01T00:00:00Z") / 1000,
            },
          ],
        },
      });
    }
    throw new Error(`Unexpected Steam request: ${url.pathname}`);
  });

  try {
    const data = await getSteamData();

    assert.equal(data.username, "Gamer");
    assert.equal(data.level, 12);
    assert.equal(data.gamesCount, 2);
    assert.equal(data.totalPlaytime, "4.0h");
    assert.deepEqual(
      data.recentGames.map((game) => game.name),
      ["Recent Game", "Older Game"],
    );
    assert.equal(data.recentGames[0].lastPlayedAt, "Last played Nov 15, 2026");
    assert.equal(data.gamesWithHistory, 2);
    assert.equal(data.avatarUrl, "data:image/jpeg;base64,AQIDBA==");
    const apiUrls = requestedUrls.filter((url) => url.hostname === "api.steampowered.com");
    assert.equal(apiUrls.length, 3);
    assert.ok(apiUrls.every((url) => url.searchParams.get("key") === "test-steam-key"));
    assert.ok(apiUrls.some((url) =>
      url.pathname.endsWith("/IPlayerService/GetOwnedGames/v1/")
      && url.searchParams.get("include_appinfo") === "true"));
    assert.ok(apiUrls.every((url) =>
      !url.pathname.endsWith("/IPlayerService/GetRecentlyPlayedGames/v1/")));
    assert.ok(requestedUrls.some((url) => url.hostname === "avatars.steamstatic.com"));
  } finally {
    fetchMock.mock.restore();
    restoreEnv();
  }
});
