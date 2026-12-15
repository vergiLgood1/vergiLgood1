import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { fitText, renderSvgTemplate, safeImageUrl } from "./profile-svg.mjs";

const templatePath = new URL("../templates/steam.svg", import.meta.url);
const outputPath = new URL("../profile/steam.svg", import.meta.url);
const steamId = "76561199059422206";

const personaStates = [
  { status: "Offline", color: "#565f89" },
  { status: "Online", color: "#9ece6a" },
  { status: "Busy", color: "#f7768e" },
  { status: "Away", color: "#e0af68" },
  { status: "Snooze", color: "#bb9af7" },
  { status: "Looking to trade", color: "#7aa2f7" },
  { status: "Looking to play", color: "#7aa2f7" },
];

function requiredEnv(name) {
  const value = process.env[name];
  if (!value) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value;
}

function formatHours(minutes) {
  const totalMinutes = Number(minutes);
  return Number.isFinite(totalMinutes) && totalMinutes >= 0
    ? `${(totalMinutes / 60).toFixed(1)}h`
    : "Unavailable";
}

function sumPlaytime(games, field) {
  return games.reduce((sum, game) => {
    const minutes = Number(game[field]);
    return sum + (Number.isFinite(minutes) && minutes > 0 ? minutes : 0);
  }, 0);
}

export function renderSteamCard(data, template) {
  const replacements = {
    username: fitText(data.username, 24),
    avatar_url: safeImageUrl(data.avatarUrl),
    status_color: data.statusColor,
    status: fitText(data.status, 22),
    level: data.level,
    games_count: data.gamesCount,
    total_playtime: data.totalPlaytime,
    recent_game: fitText(data.recentGame, 38),
    recent_playtime: data.recentPlaytime,
    recent_game_count: data.recentGameCount,
    steam_id: data.steamId,
  };

  return renderSvgTemplate(template, replacements);
}

async function steamGet(method, apiKey, params = {}) {
  const query = new URLSearchParams({
    key: apiKey,
    ...params,
  });
  const response = await fetch(`https://api.steampowered.com/${method}?${query}`);

  if (!response.ok) {
    throw new Error(`Steam ${method} request failed with HTTP ${response.status}`);
  }
  return response.json();
}

export async function getSteamData() {
  const apiKey = requiredEnv("STEAM_API_KEY");
  const [summaryData, levelData, ownedGamesData, recentGamesData] = await Promise.all([
    steamGet("ISteamUser/GetPlayerSummaries/v2/", apiKey, { steamids: steamId }),
    steamGet("IPlayerService/GetSteamLevel/v1/", apiKey, { steamid: steamId }),
    steamGet("IPlayerService/GetOwnedGames/v1/", apiKey, {
      steamid: steamId,
      include_appinfo: "false",
      include_played_free_games: "true",
    }),
    steamGet("IPlayerService/GetRecentlyPlayedGames/v1/", apiKey, {
      steamid: steamId,
      count: "100",
    }),
  ]);

  const player = summaryData.response?.players?.[0];
  if (!player) {
    throw new Error("Steam returned no player summary; check profile visibility and Steam ID");
  }

  const owned = ownedGamesData.response ?? {};
  const ownedGames = Array.isArray(owned.games) ? owned.games : [];
  const hasOwnedGames = Number.isFinite(owned.game_count);
  const recent = recentGamesData.response ?? {};
  const recentGames = Array.isArray(recent.games) ? recent.games : [];
  const recentGameCount = Number.isFinite(recent.total_count)
    ? recent.total_count
    : recentGames.length;
  const state = personaStates[Number(player.personastate)] ?? {
    status: "Unknown",
    color: "#565f89",
  };

  return {
    username: player.personaname || "Steam user",
    avatarUrl: player.avatarfull || "",
    statusColor: state.color,
    status: state.status,
    level: Number.isFinite(levelData.response?.player_level)
      ? levelData.response.player_level
      : "Unavailable",
    gamesCount: hasOwnedGames ? owned.game_count : "Private",
    totalPlaytime: hasOwnedGames
      ? formatHours(sumPlaytime(ownedGames, "playtime_forever"))
      : "Private",
    recentGame: recentGames[0]?.name || "No recent games",
    recentPlaytime: recentGameCount
      ? `${formatHours(sumPlaytime(recentGames, "playtime_2weeks"))} in the last 2 weeks`
      : "No recent activity in the last 2 weeks",
    recentGameCount,
    steamId,
  };
}

export async function generateSteamProfile() {
  const [data, template] = await Promise.all([
    getSteamData(),
    readFile(templatePath, "utf8"),
  ]);
  await writeFile(outputPath, renderSteamCard(data, template), "utf8");
  console.log("Updated profile/steam.svg");
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  generateSteamProfile().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
