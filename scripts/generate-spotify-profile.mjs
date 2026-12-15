import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { writeFile } from "node:fs/promises";

const outputPath = "profile/spotify.svg";

function requiredEnv(name) {
  const value = process.env[name];
  if (!value) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value;
}

function escapeXml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function fitText(value, maxLength = 36) {
  const text = Array.from(value ?? "").join("");
  return text.length > maxLength ? `${text.slice(0, maxLength - 1)}…` : text;
}

function trackName(track) {
  if (!track) return "No listening data";
  const artists = track.artists?.map((artist) => artist.name).filter(Boolean).join(", ");
  return fitText(artists ? `${track.name} - ${artists}` : track.name);
}

export function renderSpotifyCard({ topTrack, recentTrack }) {
  const top = escapeXml(trackName(topTrack));
  const recent = escapeXml(trackName(recentTrack));

  return `<svg width="460" height="220" viewBox="0 0 460 220" fill="none" xmlns="http://www.w3.org/2000/svg" role="img" aria-labelledby="title desc">
  <title id="title">Spotify listening profile</title>
  <desc id="desc">Top track and most recent listen from Spotify</desc>
  <rect x="1" y="1" width="458" height="218" rx="12" fill="#1a1b26" stroke="#34354a"/>
  <circle cx="54" cy="54" r="24" fill="#1ed760"/>
  <path d="M42 48C49 51 61 51 68 46M44 56C51 59 63 59 67 54M46 64C52 66 59 66 64 63" stroke="#1a1b26" stroke-width="4" stroke-linecap="round"/>
  <text x="94" y="48" fill="#9aa5ce" font-family="Arial, Helvetica, sans-serif" font-size="14" font-weight="700">MUSIC</text>
  <text x="94" y="76" fill="#c0caf5" font-family="Arial, Helvetica, sans-serif" font-size="25" font-weight="700">Spotify</text>
  <line x1="28" y1="104" x2="432" y2="104" stroke="#34354a"/>
  <text x="28" y="136" fill="#9aa5ce" font-family="Arial, Helvetica, sans-serif" font-size="13">Top track (4 weeks)</text>
  <text x="432" y="136" text-anchor="end" fill="#c0caf5" font-family="Arial, Helvetica, sans-serif" font-size="13" font-weight="700">${top}</text>
  <text x="28" y="166" fill="#9aa5ce" font-family="Arial, Helvetica, sans-serif" font-size="13">Recent listen</text>
  <text x="432" y="166" text-anchor="end" fill="#c0caf5" font-family="Arial, Helvetica, sans-serif" font-size="13" font-weight="700">${recent}</text>
  <text x="28" y="198" fill="#7aa2f7" font-family="Arial, Helvetica, sans-serif" font-size="12" font-weight="700">UPDATED FROM SPOTIFY</text>
</svg>
`;
}

async function getSpotifyData() {
  const clientId = requiredEnv("SPOTIFY_CLIENT_ID");
  const clientSecret = requiredEnv("SPOTIFY_CLIENT_SECRET");
  const refreshToken = requiredEnv("SPOTIFY_REFRESH_TOKEN");
  const credentials = Buffer.from(`${clientId}:${clientSecret}`).toString("base64");
  const tokenResponse = await fetch("https://accounts.spotify.com/api/token", {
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

  if (!tokenResponse.ok) {
    throw new Error(`Spotify token refresh failed with HTTP ${tokenResponse.status}`);
  }

  const tokenData = await tokenResponse.json();
  if (!tokenData.access_token) {
    throw new Error("Spotify did not return an access token");
  }

  const headers = { Authorization: `Bearer ${tokenData.access_token}` };
  const [topResponse, recentResponse] = await Promise.all([
    fetch("https://api.spotify.com/v1/me/top/tracks?limit=1&time_range=short_term", { headers }),
    fetch("https://api.spotify.com/v1/me/player/recently-played?limit=1", { headers }),
  ]);

  if (!topResponse.ok) {
    throw new Error(`Spotify top tracks request failed with HTTP ${topResponse.status}`);
  }
  if (!recentResponse.ok) {
    throw new Error(`Spotify recently played request failed with HTTP ${recentResponse.status}`);
  }

  const [topData, recentData] = await Promise.all([topResponse.json(), recentResponse.json()]);
  return {
    topTrack: topData.items?.[0] ?? null,
    recentTrack: recentData.items?.[0]?.track ?? null,
  };
}

export async function generateSpotifyProfile() {
  const data = await getSpotifyData();
  await writeFile(outputPath, renderSpotifyCard(data));
  console.log(`Updated ${outputPath}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  generateSpotifyProfile().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
