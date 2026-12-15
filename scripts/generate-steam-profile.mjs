import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { fitText, renderSvgTemplate, safeImageUrl } from "./profile-svg.mjs";

const templatePath = new URL("../templates/steam.svg", import.meta.url);
const outputPath = new URL("../profile/steam.svg", import.meta.url);
const steamId = "76561199059422206";
const maxAvatarBytes = 1_000_000;
const steamAvatarHosts = new Set([
  "avatars.steamstatic.com",
  "avatars.akamai.steamstatic.com",
]);

const personaStates = [
  { status: "Offline", color: "#9aa5ce" },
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

function getLastPlayedActivity(games) {
  const playedGames = games
    .map((game) => ({ game, timestamp: Number(game.rtime_last_played) }))
    .filter(({ timestamp }) => Number.isFinite(timestamp) && timestamp > 0)
    .sort((first, second) => second.timestamp - first.timestamp);

  const recentGames = playedGames.slice(0, 2).map(({ game, timestamp }) => {
    const date = new Date(timestamp * 1000);
    const formattedDate = Number.isNaN(date.getTime())
      ? "date unavailable"
      : new Intl.DateTimeFormat("en-US", {
          month: "short",
          day: "numeric",
          year: "numeric",
          timeZone: "UTC",
        }).format(date);

    return {
      name: game.name || `App ${game.appid ?? "unknown"}`,
      lastPlayedAt: `Last played ${formattedDate}`,
      playtime: formatHours(game.playtime_forever),
    };
  });

  while (recentGames.length < 2) {
    recentGames.push({
      name: "No recorded play activity",
      lastPlayedAt: "No last-played date available",
      playtime: "Unavailable",
    });
  }

  return {
    recentGames,
    gamesWithHistory: playedGames.length,
  };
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
    recent_1_name: fitText(data.recentGames[0].name, 22),
    recent_1_last_played: fitText(data.recentGames[0].lastPlayedAt, 30),
    recent_1_playtime: data.recentGames[0].playtime,
    recent_2_name: fitText(data.recentGames[1].name, 22),
    recent_2_last_played: fitText(data.recentGames[1].lastPlayedAt, 30),
    recent_2_playtime: data.recentGames[1].playtime,
    games_with_history: data.gamesWithHistory,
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

async function embedSteamAvatar(avatarUrl) {
  const imageUrl = safeImageUrl(avatarUrl);
  if (!imageUrl) return "";

  const { hostname } = new URL(imageUrl);
  if (!steamAvatarHosts.has(hostname)) {
    throw new Error("Steam returned an unsupported avatar host");
  }

  const response = await fetch(imageUrl);
  if (!response.ok) {
    throw new Error(`Steam avatar request failed with HTTP ${response.status}`);
  }

  const contentType = response.headers.get("content-type")?.split(";")[0].toLowerCase();
  if (!["image/jpeg", "image/png", "image/webp"].includes(contentType)) {
    throw new Error("Steam avatar response was not a supported image");
  }

  const contentLength = Number(response.headers.get("content-length"));
  if (Number.isFinite(contentLength) && contentLength > maxAvatarBytes) {
    throw new Error("Steam avatar image exceeded the 1 MB limit");
  }

  const image = Buffer.from(await response.arrayBuffer());
  if (image.length === 0 || image.length > maxAvatarBytes) {
    throw new Error("Steam avatar image was empty or exceeded the 1 MB limit");
  }

  return `data:${contentType};base64,${image.toString("base64")}`;
}

export async function getSteamData() {
  const apiKey = requiredEnv("STEAM_API_KEY");
  const [summaryData, levelData, ownedGamesData] = await Promise.all([
    steamGet("ISteamUser/GetPlayerSummaries/v2/", apiKey, { steamids: steamId }),
    steamGet("IPlayerService/GetSteamLevel/v1/", apiKey, { steamid: steamId }),
    steamGet("IPlayerService/GetOwnedGames/v1/", apiKey, {
      steamid: steamId,
      include_appinfo: "true",
      include_played_free_games: "true",
    }),
  ]);

  const player = summaryData.response?.players?.[0];
  if (!player) {
    throw new Error("Steam returned no player summary; check profile visibility and Steam ID");
  }
  const avatarUrl = await embedSteamAvatar(
    [player.avatarfull, player.avatarmedium, player.avatar]
      .map(safeImageUrl)
      .find(Boolean),
  );

  const owned = ownedGamesData.response ?? {};
  const ownedGames = Array.isArray(owned.games) ? owned.games : [];
  const hasOwnedGames = Number.isFinite(owned.game_count);
  const activity = getLastPlayedActivity(ownedGames);
  const state = personaStates[Number(player.personastate)] ?? {
    status: "Unknown",
    color: "#9aa5ce",
  };

  return {
    username: player.personaname || "Steam user",
    avatarUrl,
    statusColor: state.color,
    status: state.status,
    level: Number.isFinite(levelData.response?.player_level)
      ? levelData.response.player_level
      : "Unavailable",
    gamesCount: hasOwnedGames ? owned.game_count : "Private",
    totalPlaytime: hasOwnedGames
      ? formatHours(sumPlaytime(ownedGames, "playtime_forever"))
      : "Private",
    ...activity,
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
