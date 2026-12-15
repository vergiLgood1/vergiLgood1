import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test, { mock } from "node:test";
import { getSpotifyData, renderSpotifyCard } from "./generate-spotify-profile.mjs";
import { getSteamData, renderSteamCard } from "./generate-steam-profile.mjs";

const spotifyTemplate = await readFile(new URL("../templates/spotify.svg", import.meta.url), "utf8");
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

test("Spotify generator fills the dashboard template and escapes API values", () => {
  const svg = renderSpotifyCard({
    displayName: "Diyo & <Friends>",
    albumImage: "https://i.scdn.co/image/cover?a=1&b=2",
    playbackStatus: "NOW PLAYING",
    trackName: "Track <One>",
    artistName: "Artist & Band",
    albumName: "Album",
    progressWidth: 120.5,
    progressTime: "1:23",
    duration: "3:45",
    topArtist: "Top Artist",
    topTrackCount: 10,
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
  }, spotifyTemplate);

  assert.match(svg, /Diyo &amp; &lt;Friends&gt;/);
  assert.match(svg, /Track &lt;One&gt;/);
  assert.match(svg, /Artist &amp; Band/);
  assert.match(svg, /width="120\.5"/);
  assert.match(svg, /href=""/);
  assert.doesNotMatch(svg, /\{\{[a-z_]+\}\}/);
});

test("Spotify generator fetches every data section and handles no active playback", async () => {
  const restoreEnv = setTestEnv({
    SPOTIFY_CLIENT_ID: "test-client",
    SPOTIFY_CLIENT_SECRET: "test-secret",
    SPOTIFY_REFRESH_TOKEN: "test-refresh-token",
  });
  const requestedUrls = [];
  const fetchMock = mock.method(globalThis, "fetch", async (input) => {
    const url = new URL(input);
    requestedUrls.push(url);

    if (url.hostname === "accounts.spotify.com") {
      return jsonResponse({ access_token: "test-access-token" });
    }
    if (url.pathname === "/v1/me") return jsonResponse({ display_name: "Listener" });
    if (url.pathname === "/v1/me/top/artists") {
      return jsonResponse({ items: [{ name: "Top Artist" }] });
    }
    if (url.pathname === "/v1/me/top/tracks") {
      return jsonResponse({ items: [{ name: "Track" }, { name: "Track 2" }] });
    }
    if (url.pathname === "/v1/me/player/currently-playing") {
      return new Response(null, { status: 204 });
    }
    if (url.pathname === "/v1/me/player/recently-played") {
      return jsonResponse({ items: [{ track: { name: "Recent" } }] });
    }
    throw new Error(`Unexpected Spotify request: ${url.pathname}`);
  });

  try {
    const data = await getSpotifyData();

    assert.equal(data.displayName, "Listener");
    assert.equal(data.topArtist, "Top Artist");
    assert.equal(data.topTrackCount, 2);
    assert.equal(data.playbackStatus, "NOT PLAYING");
    assert.equal(data.trackName, "Nothing playing right now");
    assert.equal(data.recent1.track, "Recent");
    assert.equal(data.recent2.track, "No recent play");
    assert.equal(requestedUrls.length, 6);
  } finally {
    fetchMock.mock.restore();
    restoreEnv();
  }
});

test("Spotify generator retries a temporary 503 response", async () => {
  const restoreEnv = setTestEnv({
    SPOTIFY_CLIENT_ID: "test-client",
    SPOTIFY_CLIENT_SECRET: "test-secret",
    SPOTIFY_REFRESH_TOKEN: "test-refresh-token",
  });
  let topTrackRequests = 0;
  const fetchMock = mock.method(globalThis, "fetch", async (input) => {
    const url = new URL(input);

    if (url.hostname === "accounts.spotify.com") {
      return jsonResponse({ access_token: "test-access-token" });
    }
    if (url.pathname === "/v1/me") return jsonResponse({ display_name: "Listener" });
    if (url.pathname === "/v1/me/top/artists") return jsonResponse({ items: [] });
    if (url.pathname === "/v1/me/top/tracks") {
      topTrackRequests += 1;
      if (topTrackRequests === 1) {
        return new Response("Temporary outage", {
          status: 503,
          headers: { "retry-after": "0" },
        });
      }
      return jsonResponse({ items: [{ name: "Recovered track" }] });
    }
    if (url.pathname === "/v1/me/player/currently-playing") {
      return new Response(null, { status: 204 });
    }
    if (url.pathname === "/v1/me/player/recently-played") {
      return jsonResponse({ items: [] });
    }
    throw new Error(`Unexpected Spotify request: ${url.pathname}`);
  });

  try {
    const data = await getSpotifyData();
    assert.equal(data.topTrackCount, 1);
    assert.equal(topTrackRequests, 2);
  } finally {
    fetchMock.mock.restore();
    restoreEnv();
  }
});

test("Spotify generator bounds retries when a 503 persists", async () => {
  const restoreEnv = setTestEnv({
    SPOTIFY_CLIENT_ID: "test-client",
    SPOTIFY_CLIENT_SECRET: "test-secret",
    SPOTIFY_REFRESH_TOKEN: "test-refresh-token",
  });
  let topTrackRequests = 0;
  const fetchMock = mock.method(globalThis, "fetch", async (input) => {
    const url = new URL(input);

    if (url.hostname === "accounts.spotify.com") {
      return jsonResponse({ access_token: "test-access-token" });
    }
    if (url.pathname === "/v1/me") return jsonResponse({ display_name: "Listener" });
    if (url.pathname === "/v1/me/top/artists") return jsonResponse({ items: [] });
    if (url.pathname === "/v1/me/top/tracks") {
      topTrackRequests += 1;
      return new Response("Temporary outage", {
        status: 503,
        headers: { "retry-after": "0" },
      });
    }
    if (url.pathname === "/v1/me/player/currently-playing") {
      return new Response(null, { status: 204 });
    }
    if (url.pathname === "/v1/me/player/recently-played") {
      return jsonResponse({ items: [] });
    }
    throw new Error(`Unexpected Spotify request: ${url.pathname}`);
  });

  try {
    await assert.rejects(
      getSpotifyData(),
      /Spotify me\/top\/tracks\?limit=10&time_range=short_term request failed with HTTP 503 after 3 attempt/,
    );
    assert.equal(topTrackRequests, 3);
  } finally {
    fetchMock.mock.restore();
    restoreEnv();
  }
});

test("Spotify token refresh reports OAuth errors without exposing credentials", async () => {
  const restoreEnv = setTestEnv({
    SPOTIFY_CLIENT_ID: "test-client",
    SPOTIFY_CLIENT_SECRET: "test-secret",
    SPOTIFY_REFRESH_TOKEN: "test-refresh-token",
  });
  const fetchMock = mock.method(globalThis, "fetch", async () => jsonResponse({
    error: "invalid_grant",
    error_description: "Invalid refresh token",
  }, 400));

  try {
    await assert.rejects(getSpotifyData(), (error) => {
      assert.match(error.message, /HTTP 400/);
      assert.match(error.message, /invalid_grant/);
      assert.match(error.message, /Invalid refresh token/);
      assert.doesNotMatch(error.message, /test-secret|test-refresh-token/);
      return true;
    });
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
    lastPlayedGame: "Game <One>",
    lastPlayedAt: "Last played Nov 15, 2026",
    gamesWithHistory: 3,
    steamId: "76561199059422206",
  }, steamTemplate);

  assert.match(svg, /Player &lt;One&gt; &amp; Co/);
  assert.match(svg, /Game &lt;One&gt;/);
  assert.match(svg, /href="data:image\/jpeg;base64,AQIDBA=="/);
  assert.match(svg, /812\.4h/);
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
    assert.equal(data.lastPlayedGame, "Recent Game");
    assert.equal(data.lastPlayedAt, "Last played Nov 15, 2026");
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
