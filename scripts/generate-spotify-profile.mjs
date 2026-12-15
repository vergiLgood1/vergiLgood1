import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { fitText, renderSvgTemplate, safeImageUrl } from "./profile-svg.mjs";

const templatePath = new URL("../templates/spotify.svg", import.meta.url);
const outputPath = new URL("../profile/spotify.svg", import.meta.url);
const progressBarWidth = 342;
const maxGetAttempts = 3;
const retryableStatuses = new Set([429, 500, 502, 503, 504]);

function requiredEnv(name) {
  const value = process.env[name];
  if (!value) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value;
}

function formatDuration(milliseconds) {
  const totalSeconds = Math.floor(Math.max(0, Number(milliseconds) || 0) / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = String(totalSeconds % 60).padStart(2, "0");
  return `${minutes}:${seconds}`;
}

function artistNames(track) {
  return track?.artists?.map((artist) => artist.name).filter(Boolean).join(", ") || "";
}

function recentTrackValues(item) {
  const track = item?.track;
  return {
    track: fitText(track?.name || "No recent play", 36),
    artist: fitText(artistNames(track) || "Play something on Spotify", 40),
    image: safeImageUrl(track?.album?.images?.[0]?.url),
  };
}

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

async function getAccessToken() {
  const clientId = requiredEnv("SPOTIFY_CLIENT_ID");
  const clientSecret = requiredEnv("SPOTIFY_CLIENT_SECRET");
  const refreshToken = requiredEnv("SPOTIFY_REFRESH_TOKEN");
  const credentials = Buffer.from(`${clientId}:${clientSecret}`).toString("base64");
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

  if (!response.ok) {
    const body = await response.text();
    let detail = "OAuth server returned an error response";
    if (body) {
      try {
        const error = JSON.parse(body);
        const code = typeof error.error === "string" ? error.error : "";
        const description = typeof error.error_description === "string"
          ? error.error_description
          : "";
        detail = [code, description].filter(Boolean).join(": ") || detail;
      } catch {
        detail = "OAuth server returned a non-JSON error response";
      }
    }
    throw new Error(`Spotify token refresh failed with HTTP ${response.status}: ${detail}`);
  }

  const data = await response.json();
  if (!data.access_token) {
    throw new Error("Spotify did not return an access token");
  }
  return data.access_token;
}

async function spotifyGet(endpoint, accessToken) {
  for (let attempt = 0; attempt < maxGetAttempts; attempt += 1) {
    const response = await fetch(`https://api.spotify.com/v1/${endpoint}`, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });

    if (response.status === 204) return null;
    if (response.ok) return response.json();

    if (!retryableStatuses.has(response.status) || attempt === maxGetAttempts - 1) {
      throw new Error(
        `Spotify ${endpoint} request failed with HTTP ${response.status} after ${attempt + 1} attempt(s)`,
      );
    }

    const retryAfter = response.headers.get("retry-after");
    const retryAfterSeconds = Number(retryAfter);
    const retryAt = Date.parse(retryAfter ?? "");
    const delay = Number.isFinite(retryAfterSeconds) && retryAfter !== null
      ? Math.min(Math.max(0, retryAfterSeconds * 1000), 30_000)
      : Number.isFinite(retryAt)
        ? Math.min(Math.max(0, retryAt - Date.now()), 30_000)
        : Math.min(1000 * 2 ** attempt, 10_000);

    await response.body?.cancel();
    await new Promise((resolve) => setTimeout(resolve, delay));
  }

  throw new Error(`Spotify ${endpoint} request failed after ${maxGetAttempts} attempts`);
}

export async function getSpotifyData() {
  const accessToken = await getAccessToken();
  const [profile, topArtists, topTracks, playback, recent] = await Promise.all([
    spotifyGet("me", accessToken),
    spotifyGet("me/top/artists?limit=1&time_range=short_term", accessToken),
    spotifyGet("me/top/tracks?limit=10&time_range=short_term", accessToken),
    spotifyGet("me/player/currently-playing", accessToken),
    spotifyGet("me/player/recently-played?limit=2", accessToken),
  ]);

  const currentTrack = playback?.item;
  const durationMs = currentTrack?.duration_ms ?? 0;
  const progressMs = Math.max(0, Math.min(Number(playback?.progress_ms) || 0, durationMs));
  const recentItems = recent?.items ?? [];
  const recent1 = recentTrackValues(recentItems[0]);
  const recent2 = recentTrackValues(recentItems[1]);

  return {
    displayName: profile?.display_name || "Spotify user",
    albumImage: currentTrack?.album?.images?.[0]?.url || "",
    playbackStatus: currentTrack
      ? playback.is_playing
        ? "NOW PLAYING"
        : "PAUSED"
      : "NOT PLAYING",
    trackName: currentTrack?.name || "Nothing playing right now",
    artistName: artistNames(currentTrack) || "Start listening to see this area",
    albumName: currentTrack?.album?.name || "",
    progressWidth: durationMs
      ? Math.round((progressMs / durationMs) * progressBarWidth * 10) / 10
      : 0,
    progressTime: formatDuration(progressMs),
    duration: formatDuration(durationMs),
    topArtist: topArtists?.items?.[0]?.name || "No top artist data",
    topTrackCount: topTracks?.items?.length ?? 0,
    recent1,
    recent2,
  };
}

export async function generateSpotifyProfile() {
  const [data, template] = await Promise.all([
    getSpotifyData(),
    readFile(templatePath, "utf8"),
  ]);
  await writeFile(outputPath, renderSpotifyCard(data, template), "utf8");
  console.log("Updated profile/spotify.svg");
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  generateSpotifyProfile().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
