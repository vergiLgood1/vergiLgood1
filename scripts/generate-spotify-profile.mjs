import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { fitText, renderSvgTemplate, safeImageUrl } from "./profile-svg.mjs";

// -----------------------------------------------------------------------------
// Configuration
// -----------------------------------------------------------------------------

const templatePath = new URL("../templates/spotify.svg", import.meta.url);
const outputPath = new URL("../profile/spotify.svg", import.meta.url);

const config = {
  progressBarWidth: 338,
  maxGetAttempts: 3,
  maxRetryDelay: 30_000,
  topArtistLimit: 1,
  topTrackLimit: 10,
  recentTrackLimit: 2,
  timeRange: "short_term",
};

const retryableStatuses = new Set([429, 500, 502, 503, 504]);

// -----------------------------------------------------------------------------
// Environment
// -----------------------------------------------------------------------------

function requiredEnv(name) {
  const value = process.env[name]?.trim();

  if (!value) {
    throw new Error(`Missing required environment variable: ${name}`);
  }

  return value;
}

// -----------------------------------------------------------------------------
// Utilities
// -----------------------------------------------------------------------------

function formatDuration(milliseconds) {
  const value = Number(milliseconds);

  if (!Number.isFinite(value) || value < 0) {
    return "0:00";
  }

  const totalSeconds = Math.floor(value / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = String(totalSeconds % 60).padStart(2, "0");

  return `${minutes}:${seconds}`;
}

function artistNames(track) {
  const artists = track?.artists;

  if (!Array.isArray(artists)) {
    return "";
  }

  return artists
    .map((artist) => artist?.name)
    .filter((name) => typeof name === "string" && name.trim())
    .join(", ");
}

function recentTrackValues(item) {
  const track = item?.track;

  return {
    track: fitText(track?.name || "No recent play", 36),

    artist: fitText(artistNames(track) || "No artist information", 40),

    image: safeImageUrl(track?.album?.images?.[0]?.url),
  };
}

function getRetryDelay(response, attempt) {
  const retryAfter = response.headers.get("retry-after");

  if (retryAfter) {
    const seconds = Number(retryAfter);

    if (Number.isFinite(seconds)) {
      return Math.min(Math.max(seconds * 1000, 0), config.maxRetryDelay);
    }

    const retryDate = Date.parse(retryAfter);

    if (Number.isFinite(retryDate)) {
      return Math.min(
        Math.max(retryDate - Date.now(), 0),
        config.maxRetryDelay,
      );
    }
  }

  return Math.min(1000 * 2 ** attempt, 10_000);
}

function sleep(milliseconds) {
  return new Promise((resolve) => {
    setTimeout(resolve, milliseconds);
  });
}

// -----------------------------------------------------------------------------
// SVG Rendering
// -----------------------------------------------------------------------------

export function renderSpotifyCard(data, template) {
  const replacements = {
    display_name: fitText(data.displayName, 28),

    album_image: safeImageUrl(data.albumImage),

    playback_status: fitText(data.playbackStatus, 24),

    track_name: fitText(data.trackName, 30),

    artist_name: fitText(data.artistName, 40),

    album_name: fitText(data.albumName, 42),

    progress_width: data.progressWidth,

    progress_time: data.progressTime,

    duration: data.duration,

    top_artist: fitText(data.topArtist, 38),

    time_range: "4 WEEKS",

    top_track_count: data.topTrackCount,

    recent_1_image: safeImageUrl(data.recent1.image),

    recent_1_track: fitText(data.recent1.track, 36),

    recent_1_artist: fitText(data.recent1.artist, 40),

    recent_2_image: safeImageUrl(data.recent2.image),

    recent_2_track: fitText(data.recent2.track, 36),

    recent_2_artist: fitText(data.recent2.artist, 40),
  };

  return renderSvgTemplate(template, replacements);
}

// -----------------------------------------------------------------------------
// Spotify OAuth
// -----------------------------------------------------------------------------

async function getAccessToken() {
  const clientId = requiredEnv("SPOTIFY_CLIENT_ID");
  const clientSecret = requiredEnv("SPOTIFY_CLIENT_SECRET");
  const refreshToken = requiredEnv("SPOTIFY_REFRESH_TOKEN");

  const credentials = Buffer.from(`${clientId}:${clientSecret}`).toString(
    "base64",
  );

  const response = await fetch("https://accounts.spotify.com/api/token", {
    method: "POST",

    headers: {
      Authorization: `Basic ${credentials}`,
      "Content-Type": "application/x-www-form-urlencoded",
    },

    body: new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: refreshToken,
    }),
  });

  const data = await response.json().catch(() => ({}));

  if (!response.ok) {
    if (data.error === "invalid_grant") {
      throw new Error(
        "Spotify refresh token is invalid, expired, or revoked. " +
          "Generate a new refresh token and update SPOTIFY_REFRESH_TOKEN.",
      );
    }

    if (data.error === "invalid_client") {
      throw new Error(
        "Invalid Spotify client credentials. " +
          "Check SPOTIFY_CLIENT_ID and SPOTIFY_CLIENT_SECRET.",
      );
    }

    throw new Error(
      `Spotify token refresh failed with HTTP ${response.status}: ` +
        `${data.error ?? "unknown_error"} - ` +
        `${data.error_description ?? "Unknown error"}`,
    );
  }

  if (!data.access_token) {
    throw new Error("Spotify did not return an access token.");
  }

  return data.access_token;
}

// -----------------------------------------------------------------------------
// Spotify API
// -----------------------------------------------------------------------------

async function spotifyGet(endpoint, accessToken) {
  const url = `https://api.spotify.com/v1/${endpoint}`;

  for (let attempt = 0; attempt < config.maxGetAttempts; attempt += 1) {
    const response = await fetch(url, {
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
    });

    // No active playback.
    if (response.status === 204) {
      return null;
    }

    // Successful response.
    if (response.ok) {
      return response.json();
    }

    // Retry rate limits and temporary server errors.
    if (
      !retryableStatuses.has(response.status) ||
      attempt === config.maxGetAttempts - 1
    ) {
      const body = await response.text().catch(() => "");

      throw new Error(
        `Spotify API request failed: ${endpoint} ` +
          `(HTTP ${response.status})` +
          (body ? ` - ${body.slice(0, 300)}` : ""),
      );
    }

    const delay = getRetryDelay(response, attempt);

    await response.body?.cancel();

    console.warn(
      `Spotify API returned HTTP ${response.status}. ` +
        `Retrying in ${delay}ms...`,
    );

    await sleep(delay);
  }

  throw new Error(
    `Spotify API request failed after ${config.maxGetAttempts} attempts.`,
  );
}

// -----------------------------------------------------------------------------
// Spotify Data
// -----------------------------------------------------------------------------

export async function getSpotifyData() {
  const accessToken = await getAccessToken();

  const [profile, topArtists, topTracks, playback, recent] = await Promise.all([
    spotifyGet("me", accessToken),

    spotifyGet(
      `me/top/artists?limit=${config.topArtistLimit}&time_range=${config.timeRange}`,
      accessToken,
    ),

    spotifyGet(
      `me/top/tracks?limit=${config.topTrackLimit}&time_range=${config.timeRange}`,
      accessToken,
    ),

    spotifyGet("me/player/currently-playing", accessToken),

    spotifyGet(
      `me/player/recently-played?limit=${config.recentTrackLimit}`,
      accessToken,
    ),
  ]);

  // ---------------------------------------------------------------------------
  // Profile
  // ---------------------------------------------------------------------------

  const displayName = profile?.display_name || "Spotify user";

  // ---------------------------------------------------------------------------
  // Current Playback
  // ---------------------------------------------------------------------------

  const currentTrack = playback?.item ?? null;

  const durationMs = Math.max(0, Number(currentTrack?.duration_ms) || 0);

  const progressMs = Math.min(
    Math.max(Number(playback?.progress_ms) || 0, 0),
    durationMs,
  );

  const isPlaying = playback?.is_playing === true;

  const progressWidth =
    durationMs > 0
      ? Math.min(
          config.progressBarWidth,
          Math.round((progressMs / durationMs) * config.progressBarWidth * 10) /
            10,
        )
      : 0;

  // ---------------------------------------------------------------------------
  // Top Artist & Tracks
  // ---------------------------------------------------------------------------

  const topArtist = topArtists?.items?.[0]?.name || "No top artist data";

  const topTrackCount = Array.isArray(topTracks?.items)
    ? topTracks.items.length
    : 0;

  // ---------------------------------------------------------------------------
  // Recently Played
  // ---------------------------------------------------------------------------

  const recentItems = Array.isArray(recent?.items) ? recent.items : [];

  const recent1 = recentTrackValues(recentItems[0]);

  const recent2 = recentTrackValues(recentItems[1]);

  // ---------------------------------------------------------------------------
  // Return
  // ---------------------------------------------------------------------------

  return {
    displayName,

    albumImage: currentTrack?.album?.images?.[0]?.url || "",

    playbackStatus: currentTrack
      ? isPlaying
        ? "NOW PLAYING"
        : "PAUSED"
      : "NOT PLAYING",

    trackName: currentTrack?.name || "Nothing playing right now",

    artistName: artistNames(currentTrack) || "Start listening to see this area",

    albumName: currentTrack?.album?.name || "",

    progressWidth,

    progressTime: formatDuration(progressMs),

    duration: formatDuration(durationMs),

    topArtist,

    topTrackCount,

    recent1,

    recent2,
  };
}

// -----------------------------------------------------------------------------
// Generator
// -----------------------------------------------------------------------------

export async function generateSpotifyProfile() {
  console.log("Fetching Spotify listening data...");

  const [data, template] = await Promise.all([
    getSpotifyData(),

    readFile(templatePath, "utf8"),
  ]);

  console.log("Rendering Spotify profile SVG...");

  const svg = renderSpotifyCard(data, template);

  await writeFile(outputPath, svg, "utf8");

  console.log("Successfully updated profile/spotify.svg");

  console.log({
    username: data.displayName,
    playback: data.playbackStatus,
    track: data.trackName,
    artist: data.artistName,
    topArtist: data.topArtist,
    recentTracks: 2,
  });
}

// -----------------------------------------------------------------------------
// CLI Entry Point
// -----------------------------------------------------------------------------

const isMainModule =
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href;

if (isMainModule) {
  generateSpotifyProfile().catch((error) => {
    console.error("\nSpotify profile generation failed:");
    console.error(error.message);

    process.exitCode = 1;
  });
}
