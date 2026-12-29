import { splitB2bPair } from "./b2bPair";

/**
 * Which of several videos that ALL passed the matching rules to prefer (PR
 * 2B, owner principles 2026-12-28): a solo recording, or for a B2B pair the
 * identical matchup, before a recording with someone else; then the format
 * the event announces; then the latest performance. Never decides whether a
 * video is acceptable.
 */
export type PerformanceFormat = "dj" | "live";

export interface RankableVideo {
  title: string;
  publishedAt: string;
}

const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The title with the artist's own name replaced, so "Niki & The Dove" or an artist called "1991" says nothing about billing or date. */
function withPlainName(title: string, artistName: string): string {
  const name = artistName.trim();
  if (!name) return title;
  return title.replace(new RegExp(`(^|[^\\p{L}\\p{N}])${escapeRegExp(name)}(?=[^\\p{L}\\p{N}]|$)`, "giu"), "$1ARTIST");
}

/** Someone else plays too. A pair is only ever matched to its identical matchup, so a pair's video never counts as shared. */
export function isSharedBilling(title: string, artistName: string): boolean {
  if (splitB2bPair(artistName)) return false;
  const plain = withPlainName(title, artistName);
  if (/\b(?:b2b|f2f)\b/i.test(plain)) return true;
  const billing = plain.split(/\||@|\s[-–—]\s|\bat\b|\blive\b|\bdj set\b|\bfull set\b/i).find((part) => part.includes("ARTIST")) ?? "";
  return /[,&+]|\bx\b|\bvs\b/i.test(billing);
}

/** Only what the title says outright; "LIVE at Tomorrowland" is how DJs title a DJ set, so it is not a format. */
export function titleFormat(title: string): PerformanceFormat | null {
  if (/\bdj[\s-]?(?:set|session)\b|\bb2b\b/i.test(title)) return "dj";
  if (/\blive[\s-](?:set|act|band|pa)\b|\(live\)|\bfull (?:concert|performance)\b|\b(?:concert|koncert)\b/i.test(title)) return "live";
  return null;
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const MONTH = String.raw`(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?`;
const DAY_FIRST = new RegExp(String.raw`\b(\d{1,2})(?:st|nd|rd|th)?\s+${MONTH}\s*[/,]?\s*(\d{4})\b`, "i");
const MONTH_FIRST = new RegExp(String.raw`\b${MONTH}\s+(\d{1,2})(?:st|nd|rd|th)?\s*[/,]?\s*(\d{4})\b`, "i");
const NUMERIC = /\b(\d{1,2})[./-](\d{1,2})[./-](\d{4}|\d{2})\b/;
const DAY_MS = 24 * 60 * 60 * 1000;

function utc(year: number, month: number, day: number): number | null {
  const time = Date.UTC(year, month - 1, day);
  const d = new Date(time);
  return d.getUTCMonth() === month - 1 && d.getUTCDate() === day ? time : null;
}

/**
 * When the performance took place: the date in the title, else the year in
 * the title when it is before the upload year (an archive recording), else
 * the upload time. A date after the upload is a misread and is ignored. For
 * 09-05-2026 both readings are tried, and the one closest before the upload
 * wins. null when nothing is known.
 */
export function performanceTime(video: RankableVideo, artistName: string): number | null {
  const parsed = Date.parse(video.publishedAt);
  const uploaded = Number.isNaN(parsed) ? null : parsed;
  const title = withPlainName(video.title, artistName);
  const dates: (number | null)[] = [];
  const dayFirst = DAY_FIRST.exec(title);
  if (dayFirst) dates.push(utc(Number(dayFirst[3]), MONTHS.indexOf(dayFirst[2].toLowerCase()) + 1, Number(dayFirst[1])));
  const monthFirst = MONTH_FIRST.exec(title);
  if (monthFirst) dates.push(utc(Number(monthFirst[3]), MONTHS.indexOf(monthFirst[1].toLowerCase()) + 1, Number(monthFirst[2])));
  const numeric = NUMERIC.exec(title);
  if (numeric) {
    const [a, b, y] = [Number(numeric[1]), Number(numeric[2]), Number(numeric[3])];
    const year = y < 100 ? 2000 + y : y;
    dates.push(utc(year, b, a), utc(year, a, b));
  }
  const valid = dates.filter((d): d is number => d !== null && (uploaded === null || d <= uploaded + DAY_MS));
  if (valid.length > 0) return Math.max(...valid);
  if (uploaded === null) return null;
  const uploadYear = new Date(uploaded).getUTCFullYear();
  const years = [...title.matchAll(/\b(19[89]\d|20\d\d)\b/g)].map((m) => Number(m[1])).filter((y) => y <= uploadYear);
  const year = years.length > 0 ? Math.max(...years) : uploadYear;
  return year < uploadYear ? Date.UTC(year, 11, 31) : uploaded;
}

/** The preferred video, or null for an empty list. A tie keeps YouTube's own order. */
export function selectPreferredVideo<T extends RankableVideo>(videos: readonly T[], artistName: string, format: PerformanceFormat | null): T | null {
  const rank = (v: T): [number, number, number] => {
    const f = titleFormat(v.title);
    return [isSharedBilling(v.title, artistName) ? 0 : 1, format === null || f === null ? 1 : f === format ? 2 : 0, performanceTime(v, artistName) ?? -Infinity];
  };
  let best: { video: T; rank: [number, number, number] } | null = null;
  for (const video of videos) {
    const r = rank(video);
    const i = best ? r.findIndex((x, j) => x !== best!.rank[j]) : 0;
    if (!best || (i >= 0 && r[i] > best.rank[i])) best = { video, rank: r };
  }
  return best?.video ?? null;
}
