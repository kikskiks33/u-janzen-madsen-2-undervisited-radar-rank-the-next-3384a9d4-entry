// Undervisited Radar: rank the Roblox games most likely to pass 100k visits
// in the 30 days after the snapshot.
//
// How it works, in one paragraph: for every game under 25,000 total visits we
// estimate the daily visits it can *sustain* (the median of its last three
// days, after capping any single-day spike), how fast that level is growing
// (a log trend over its active days, shrunk when the game has only a few days
// of history), and whether it is still accelerating or already fading (recent
// momentum). We project that level forward 30 days with the growth decaying
// over time, and rank by projected visits divided by the visits still needed
// to reach 100,000, nudged up for games whose players actually favorite them
// (a noisy sign of staying power). Then the whole snapshot gets a say: if the
// platform as a whole is drifting down and almost no game is growing, the
// week probably has no breakout at all, so we raise the bar for picking
// anything - and output an empty list rather than guess. Only games whose
// projected score clears the bar make the shortlist, at most ten, best first.

import { readdirSync, readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { join, basename } from "node:path";

const ELIGIBLE_MAX = 25000;
const TARGET = 100000;
const HORIZON_DAYS = 30;
const MAX_PICKS = 10;

// --- tunables, fitted on the kit's 12 practice snapshots -----------------
const GROWTH_CAP = 0.12; // fastest daily log-growth we believe, per day
const GROWTH_FLOOR = -0.03; // steepest daily decline we project
const GROWTH_DECAY = 0.98; // growth itself fades a little each projected day
const FAV_WEIGHT = 0.4; // how much the favorites share moves the score
const MOMENTUM_WEIGHT = 1.0; // how much a recent fade/rise moves the score
const LEVEL_WINDOW = 3; // days the "sustained level" is a median over
const PICK_BAR = 1.2; // projected/needed ratio a pick must clear
const TOP_BAR_BASE = 2.0; // the best game must clear this, or we stay silent
const WEEK_SLOPE = 3.0; // how much the week's strength moves the top bar

type Game = {
  id: string;
  visits: number;
  favorites: number;
  avg_session_min: number;
  days_since_release: number;
  daily_visits: number[];
};

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const n = s.length;
  if (n === 0) return 0;
  return n % 2 === 1 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2;
}

// A game's daily series, cleaned of one-day spikes: any day above three
// times the median of its active days is capped at that level. A spike that
// fades within days must not set the game's level or its trend.
function winsorized(daily: number[]): { active: number[]; clean: number[] } {
  let first = daily.findIndex((v) => v > 0);
  if (first < 0) first = 0;
  const active = daily.slice(first);
  const mid = median(active);
  const clean = mid > 0 ? active.map((v) => Math.min(v, 3 * mid)) : active;
  return { active, clean };
}

function scoreGame(g: Game): number {
  const { clean } = winsorized(g.daily_visits);
  const n = clean.length;
  if (n === 0) return 0;

  // Sustained level: median of the last few days, spike-capped.
  const level = median(clean.slice(-Math.min(LEVEL_WINDOW, n)));

  // Trend: second half of the active window vs the first half, in logs.
  // Short histories are noisy, so shrink the trend toward zero - a game
  // that has only been live four days has not earned a full growth rate.
  let growth = 0;
  if (n >= 4) {
    const half = Math.max(1, Math.floor(n / 2));
    const early = median(clean.slice(0, half));
    const late = median(clean.slice(-half));
    growth = Math.log((late + 1) / (early + 1)) / Math.max(1, n / 2);
  }
  const history = Math.min(1, n / 7);
  const dailyGrowth = Math.max(GROWTH_FLOOR, Math.min(growth, GROWTH_CAP)) * history;

  // Momentum: are the last two days still above the days before them?
  // A spike's decay tail shows up here as a fade and gets punished.
  let momentum = 0;
  if (n >= 5) {
    momentum = Math.log((median(clean.slice(-2)) + 1) / (median(clean.slice(-5, -3)) + 1));
  } else if (n >= 3) {
    momentum = Math.log((median(clean.slice(-2)) + 1) / (clean[0] + 1));
  }
  momentum *= history;

  // Project 30 days: level compounding at a slowly fading growth rate.
  let projected = 0;
  let cumGrowth = 0;
  for (let t = 1; t <= HORIZON_DAYS; t++) {
    cumGrowth += dailyGrowth * Math.pow(GROWTH_DECAY, t);
    projected += level * Math.exp(cumGrowth);
  }

  const needed = TARGET - g.visits;
  if (needed <= 0 || projected <= 0) return 0;
  let score = projected / needed;

  // Staying power: players who favorite a game tend to stick around.
  const favShare = g.favorites / Math.max(1, g.visits);
  score *= 1 + FAV_WEIGHT * (Math.min(favShare / 0.08, 1) - 0.5);

  // Recent fade costs more than a recent rise gains.
  score *= momentum < 0
    ? Math.exp(MOMENTUM_WEIGHT * momentum)
    : 1 + 0.3 * Math.min(momentum, 1) * MOMENTUM_WEIGHT;

  return score;
}

// How strong is this week as a whole? The platform's total daily visits,
// late week vs early week, plus the median game's own growth. Quiet and
// nothing weeks drift down; viral weeks drift up. Used to set the bar for
// picking anything at all.
function weekStrength(games: Game[]): number {
  const days = games[0]?.daily_visits.length ?? 14;
  let early = 0;
  let late = 0;
  for (const g of games) {
    for (let i = 0; i < days; i++) {
      const v = g.daily_visits[i] ?? 0;
      if (i < Math.floor(days / 2)) early += v;
      else late += v;
    }
  }
  const drift = early > 0 ? late / early - 1 : 0;

  const growths: number[] = [];
  for (const g of games) {
    if (g.visits >= ELIGIBLE_MAX) continue;
    const { clean } = winsorized(g.daily_visits);
    const n = clean.length;
    if (n < 4) continue;
    const half = Math.max(1, Math.floor(n / 2));
    const earlyMed = median(clean.slice(0, half));
    const lateMed = median(clean.slice(-half));
    growths.push(Math.log((lateMed + 1) / (earlyMed + 1)) / Math.max(1, n / 2));
  }
  growths.sort((a, b) => a - b);
  const medianGrowth = growths.length > 0 ? growths[Math.floor(growths.length / 2)] : 0;
  return drift + 10 * medianGrowth;
}

function rank(snapshot: { games: Game[] }): string[] {
  const games = snapshot.games ?? [];
  const strength = weekStrength(games);
  // A weak week raises the bar: in a week where nothing is breaking out,
  // the best-looking game still is not good enough to name.
  const topBar = Math.max(1.2, Math.min(3.0, TOP_BAR_BASE - WEEK_SLOPE * strength));

  const scored = games
    .filter((g) => typeof g.id === "string" && (g.visits ?? 0) < ELIGIBLE_MAX)
    .map((g) => ({ id: g.id, score: scoreGame(g) }))
    .filter((x) => x.score > 0)
    .sort((a, b) => (b.score - a.score) || (a.id < b.id ? -1 : 1));

  if (scored.length === 0 || scored[0].score < topBar) return [];
  return scored.filter((x) => x.score >= PICK_BAR).slice(0, MAX_PICKS).map((x) => x.id);
}

// --- input / output -------------------------------------------------------
// The grader mounts one case at /input/<id>.in and reads /output/<id>.out.
// The mount's location reaches the program through the environment
// (MAKEFUN_INPUT_DIR / MAKEFUN_OUTPUT_DIR): in the container those are
// /input and /output; on the process driver they are host directories. So
// read the variables first, fall back to the container paths, and finally
// to stdin -> stdout so the program can be tried by hand.
function main(): void {
  let raw = "";
  let caseId = "";
  let outPath = "";

  const inputDir = process.env.MAKEFUN_INPUT_DIR ?? "/input";
  const outputDir = process.env.MAKEFUN_OUTPUT_DIR ?? "/output";
  try {
    const names = existsSync(inputDir) ? readdirSync(inputDir).filter((f) => f.endsWith(".in")) : [];
    if (names.length > 0) {
      names.sort();
      caseId = basename(names[0], ".in");
      raw = readFileSync(join(inputDir, names[0]), "utf8");
      outPath = join(outputDir, `${caseId}.out`);
    }
  } catch {
    // fall through to stdin
  }

  if (!raw) {
    raw = readFileSync(0, "utf8");
  }

  let picks: string[] = [];
  try {
    const snapshot = JSON.parse(raw) as { games: Game[] };
    picks = rank(snapshot);
  } catch {
    picks = [];
  }

  const answer = JSON.stringify({ ranked: picks });
  if (outPath) {
    mkdirSync(outputDir, { recursive: true });
    writeFileSync(outPath, answer + "\n", "utf8");
  } else {
    process.stdout.write(answer + "\n");
  }
}

main();
