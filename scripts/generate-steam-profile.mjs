import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { writeFile } from "node:fs/promises";

const outputPath = "profile/steam.svg";
const steamId = "76561199059422206";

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

export function renderSteamCard(game) {
  const gameName = escapeXml(game ? fitText(game.name) : "No recent games");
  const hours = game
    ? `${(game.playtime_2weeks / 60).toFixed(1)} hrs`
    : "No recent activity";

  return `<svg width="460" height="220" viewBox="0 0 460 220" fill="none" xmlns="http://www.w3.org/2000/svg" role="img" aria-labelledby="title desc">
  <title id="title">Steam gaming profile</title>
  <desc id="desc">Recently played game and playtime over the last two weeks</desc>
  <rect x="1" y="1" width="458" height="218" rx="12" fill="#1a1b26" stroke="#34354a"/>
  <circle cx="54" cy="54" r="24" fill="#7aa2f7"/>
  <path d="M54 38V70M38 54H70" stroke="#1a1b26" stroke-width="4" stroke-linecap="round"/>
  <circle cx="54" cy="54" r="7" fill="#1a1b26"/>
  <text x="94" y="48" fill="#9aa5ce" font-family="Arial, Helvetica, sans-serif" font-size="14" font-weight="700">GAMING</text>
  <text x="94" y="76" fill="#c0caf5" font-family="Arial, Helvetica, sans-serif" font-size="25" font-weight="700">Steam</text>
  <line x1="28" y1="104" x2="432" y2="104" stroke="#34354a"/>
  <text x="28" y="136" fill="#9aa5ce" font-family="Arial, Helvetica, sans-serif" font-size="13">Recently played</text>
  <text x="432" y="136" text-anchor="end" fill="#c0caf5" font-family="Arial, Helvetica, sans-serif" font-size="13" font-weight="700">${gameName}</text>
  <text x="28" y="166" fill="#9aa5ce" font-family="Arial, Helvetica, sans-serif" font-size="13">Playtime (last 2 weeks)</text>
  <text x="432" y="166" text-anchor="end" fill="#c0caf5" font-family="Arial, Helvetica, sans-serif" font-size="13" font-weight="700">${escapeXml(hours)}</text>
  <text x="28" y="198" fill="#7aa2f7" font-family="Arial, Helvetica, sans-serif" font-size="12" font-weight="700">UPDATED FROM STEAM</text>
</svg>
`;
}

async function getRecentlyPlayedGame() {
  const params = new URLSearchParams({
    key: requiredEnv("STEAM_API_KEY"),
    steamid: steamId,
    count: "1",
  });
  const response = await fetch(
    `https://api.steampowered.com/IPlayerService/GetRecentlyPlayedGames/v1/?${params}`,
  );

  if (!response.ok) {
    throw new Error(`Steam recently played request failed with HTTP ${response.status}`);
  }

  const data = await response.json();
  return data.response?.games?.[0] ?? null;
}

export async function generateSteamProfile() {
  const game = await getRecentlyPlayedGame();
  await writeFile(outputPath, renderSteamCard(game));
  console.log(`Updated ${outputPath}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  generateSteamProfile().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
