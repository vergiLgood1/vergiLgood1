import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { fitText, renderSvgTemplate, safeImageUrl } from "./profile-svg.mjs";

const templatePath = new URL("../templates/youtube-music.svg", import.meta.url);
const outputPath = new URL("../profile/youtube-music.svg", import.meta.url);
const apiRoot = "https://api.listenbrainz.org";
const userAgent =
  "vergiLgood1-profile/1.0 (https://github.com/vergiLgood1/vergiLgood1)";
const maxGetAttempts = 3;
const minimumRequestInterval = 1000;
const recentListenCount = 100;
const maxCoverArtBytes = 1_000_000;
const maxCoverArtRedirects = 4;
const retryableStatuses = new Set([429, 500, 502, 503, 504]);
let lastRequestAt = 0;

function requiredEnv(name) {
  const value = process.env[name]?.trim();

  if (!value) {
    throw new Error(`Missing required environment variable: ${name}`);
  }

  return value;
}

function sleep(milliseconds) {
  return new Promise((resolve) => {
    setTimeout(resolve, milliseconds);
  });
}

function getRetryDelay(response, attempt) {
  const retryAfter = response.headers.get("retry-after");

  if (retryAfter) {
    const seconds = Number(retryAfter);

    if (Number.isFinite(seconds)) {
      return Math.max(seconds * 1000, 0);
    }

    const retryDate = Date.parse(retryAfter);

    if (Number.isFinite(retryDate)) {
      return Math.max(retryDate - Date.now(), 0);
    }
  }

  const resetIn = Number(response.headers.get("x-ratelimit-reset-in"));
  if (Number.isFinite(resetIn) && resetIn > 0) {
    return resetIn * 1000;
  }

  return Math.min(1000 * 2 ** attempt, 10_000);
}

async function listenBrainzGet(endpoint) {
  const url = new URL(endpoint, apiRoot);

  for (let attempt = 0; attempt < maxGetAttempts; attempt += 1) {
    const delay = minimumRequestInterval - (Date.now() - lastRequestAt);
    if (delay > 0) {
      await sleep(delay);
    }

    lastRequestAt = Date.now();
    const response = await fetch(url, {
      headers: {
        Accept: "application/json",
        "User-Agent": userAgent,
      },
    });

    if (response.status === 204) {
      return null;
    }

    if (response.ok) {
      return response.json();
    }

    if (
      !retryableStatuses.has(response.status) ||
      attempt === maxGetAttempts - 1
    ) {
      const body = await response.text().catch(() => "");

      throw new Error(
        `ListenBrainz API request failed: ${url.pathname} ` +
          `(HTTP ${response.status})` +
          (body ? ` - ${body.slice(0, 300)}` : ""),
      );
    }

    const retryDelay = Math.max(
      getRetryDelay(response, attempt),
      minimumRequestInterval,
    );

    await response.body?.cancel();
    console.warn(
      `ListenBrainz API returned HTTP ${response.status}. ` +
        `Retrying in ${retryDelay}ms...`,
    );
    await sleep(retryDelay);
  }

  throw new Error("ListenBrainz API request failed after 3 attempts.");
}

function listenedAt(value) {
  const timestamp = Number(value);
  if (!Number.isFinite(timestamp) || timestamp <= 0) {
    return "LISTEN TIME UNAVAILABLE";
  }

  const date = new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    timeZone: "UTC",
  })
    .format(new Date(timestamp * 1000))
    .toUpperCase();

  return `LISTENED ${date} UTC`;
}

function coverArtUrl(metadata) {
  const releaseMbid =
    metadata?.mbid_mapping?.caa_release_mbid ??
    metadata?.mbid_mapping?.release_mbid ??
    metadata?.additional_info?.caa_release_mbid ??
    metadata?.additional_info?.release_mbid;

  if (
    typeof releaseMbid !== "string" ||
    !/^[\da-f-]{36}$/i.test(releaseMbid)
  ) {
    return "";
  }

  return `https://coverartarchive.org/release/${releaseMbid}/front-250`;
}

function isAllowedCoverArtHost(hostname) {
  return (
    hostname === "coverartarchive.org" ||
    hostname === "archive.org" ||
    hostname.endsWith(".archive.org")
  );
}

async function embedCoverArt(source) {
  let url = new URL(source);

  for (let redirects = 0; redirects <= maxCoverArtRedirects; redirects += 1) {
    if (url.protocol !== "https:" || !isAllowedCoverArtHost(url.hostname)) {
      throw new Error("ListenBrainz returned an unsupported cover art URL");
    }

    const response = await fetch(url, { redirect: "manual" });

    if ([301, 302, 303, 307, 308].includes(response.status)) {
      if (redirects === maxCoverArtRedirects) {
        throw new Error("Cover art request exceeded the redirect limit");
      }

      const location = response.headers.get("location");
      if (!location) {
        throw new Error("Cover art redirect did not include a destination");
      }

      await response.body?.cancel();
      url = new URL(location, url);
      continue;
    }

    if (response.status === 404) {
      return "";
    }

    if (!response.ok) {
      throw new Error(
        `Cover art request failed with HTTP ${response.status}`,
      );
    }

    const contentType = response.headers
      .get("content-type")
      ?.split(";")[0]
      .toLowerCase();
    if (!["image/jpeg", "image/png", "image/webp"].includes(contentType)) {
      throw new Error("Cover art response was not a supported image");
    }

    const contentLength = Number(response.headers.get("content-length"));
    if (Number.isFinite(contentLength) && contentLength > maxCoverArtBytes) {
      throw new Error("Cover art image exceeded the 1 MB limit");
    }

    const image = Buffer.from(await response.arrayBuffer());
    if (image.length === 0 || image.length > maxCoverArtBytes) {
      throw new Error("Cover art image was empty or exceeded the 1 MB limit");
    }

    return `data:${contentType};base64,${image.toString("base64")}`;
  }

  throw new Error("Cover art request exceeded the redirect limit");
}

function embeddedCoverArt(metadata, cache) {
  const url = coverArtUrl(metadata);
  if (!url) return Promise.resolve("");

  if (!cache.has(url)) {
    cache.set(url, embedCoverArt(url));
  }

  return cache.get(url);
}

function recentTrackValues(listen, image) {
  const metadata = listen?.track_metadata;

  return {
    track: fitText(metadata?.track_name || "No recent listen", 36),
    artist: fitText(metadata?.artist_name || "No artist information", 40),
    image,
  };
}

export function renderYouTubeMusicCard(data, template) {
  const replacements = {
    display_name: fitText(data.displayName, 28),
    album_image: safeImageUrl(data.albumImage),
    listen_label: fitText(data.listenLabel, 24),
    track_name: fitText(data.trackName, 30),
    artist_name: fitText(data.artistName, 40),
    album_name: fitText(data.albumName, 42),
    listen_time: fitText(data.listenTime, 32),
    top_artist: fitText(data.topArtist, 38),
    time_range: data.topArtistRange,
    top_artist_listens: data.topArtistListens,
    recent_1_image: safeImageUrl(data.recent1.image),
    recent_1_track: fitText(data.recent1.track, 36),
    recent_1_artist: fitText(data.recent1.artist, 40),
    recent_2_image: safeImageUrl(data.recent2.image),
    recent_2_track: fitText(data.recent2.track, 36),
    recent_2_artist: fitText(data.recent2.artist, 40),
  };

  return renderSvgTemplate(template, replacements);
}

export async function getListenBrainzData() {
  const username = requiredEnv("LISTENBRAINZ_USERNAME");
  const encodedUsername = encodeURIComponent(username);

  const listens = await listenBrainzGet(
    `/1/user/${encodedUsername}/listens?count=${recentListenCount}`,
  );
  const topArtists = await listenBrainzGet(
    `/1/stats/user/${encodedUsername}/artists?range=month&count=1`,
  );

  const recentItems = Array.isArray(listens?.payload?.listens)
    ? listens.payload.listens
    : [];
  const topArtist = topArtists?.payload?.artists?.find(
    (artist) =>
      typeof artist?.artist_name === "string" && artist.artist_name.trim(),
  );
  const latestListen = recentItems[0];
  const latestMetadata = latestListen?.track_metadata;
  const recentArtistCounts = new Map();

  for (const listen of recentItems) {
    const rawArtistName = listen?.track_metadata?.artist_name;
    if (typeof rawArtistName !== "string" || !rawArtistName.trim()) continue;
    const artistName = rawArtistName.trim();

    const key = artistName.toLocaleLowerCase();
    const current = recentArtistCounts.get(key);
    recentArtistCounts.set(key, {
      artistName: current?.artistName ?? artistName,
      listenCount: (current?.listenCount ?? 0) + 1,
    });
  }

  const fallbackTopArtist = [...recentArtistCounts.values()].sort(
    (first, second) => second.listenCount - first.listenCount,
  )[0];
  const resolvedTopArtist = topArtist
    ? {
        artistName: topArtist.artist_name,
        listenCount: Number(topArtist.listen_count) || 0,
      }
    : fallbackTopArtist;
  const coverCache = new Map();
  const [albumImage, recent1Image, recent2Image] = await Promise.all([
    embeddedCoverArt(latestMetadata, coverCache),
    embeddedCoverArt(recentItems[0]?.track_metadata, coverCache),
    embeddedCoverArt(recentItems[1]?.track_metadata, coverCache),
  ]);

  return {
    displayName: username,
    albumImage,
    listenLabel: "LATEST LISTEN",
    trackName: latestMetadata?.track_name || "No recent listen",
    artistName:
      latestMetadata?.artist_name || "Start listening to see this area",
    albumName: latestMetadata?.release_name || "",
    listenTime: listenedAt(latestListen?.listened_at),
    topArtist: resolvedTopArtist?.artistName || "No top artist data",
    topArtistListens: resolvedTopArtist?.listenCount || 0,
    topArtistRange: topArtist ? "LAST MONTH" : "RECENT LISTENS",
    recent1: recentTrackValues(recentItems[0], recent1Image),
    recent2: recentTrackValues(recentItems[1], recent2Image),
  };
}

export async function generateYouTubeMusicProfile() {
  console.log("Fetching ListenBrainz listening data for YouTube Music...");

  const [data, template] = await Promise.all([
    getListenBrainzData(),
    readFile(templatePath, "utf8"),
  ]);

  console.log("Rendering YouTube Music listening profile SVG...");
  const svg = renderYouTubeMusicCard(data, template);
  await writeFile(outputPath, svg, "utf8");

  console.log("Successfully updated profile/youtube-music.svg");
  console.log({
    username: data.displayName,
    latestTrack: data.trackName,
    latestArtist: data.artistName,
    topArtist: data.topArtist,
    recentTracks: 2,
  });
}

const isMainModule =
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href;

if (isMainModule) {
  generateYouTubeMusicProfile().catch((error) => {
    console.error("\nYouTube Music profile generation failed:");
    console.error(error.message);

    process.exitCode = 1;
  });
}
