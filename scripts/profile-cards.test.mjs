import assert from "node:assert/strict";
import test from "node:test";
import { renderSpotifyCard } from "./generate-spotify-profile.mjs";
import { renderSteamCard } from "./generate-steam-profile.mjs";

test("Spotify card escapes API data and shows empty state", () => {
  const svg = renderSpotifyCard({
    topTrack: {
      name: "<Track & One>",
      artists: [{ name: "Artist" }],
    },
    recentTrack: null,
  });

  assert.match(svg, /&lt;Track &amp; One&gt; - Artist/);
  assert.match(svg, /No listening data/);
});

test("Steam card escapes game names and formats recent playtime", () => {
  const svg = renderSteamCard({
    name: "Game <One>",
    playtime_2weeks: 90,
  });

  assert.match(svg, /Game &lt;One&gt;/);
  assert.match(svg, /1\.5 hrs/);
});

test("Steam card shows an honest empty state", () => {
  const svg = renderSteamCard(null);

  assert.match(svg, /No recent games/);
  assert.match(svg, /No recent activity/);
});
