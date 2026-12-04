// Undervisited Radar: rank the Roblox games most likely to pass 100k visits
// in the 30 days after the snapshot.
//
// The short version of how I got here: I started by sorting on the last
// few days' pace and got burned by one-day spikes, so now every game's
// daily series gets tamed before I trust it. A game earns its place by
// showing it can *sustain* a level and keep climbing, not by shouting
// once. And the whole snapshot gets a vote too — when the platform itself
// is drifting down and barely any game is growing, the honest answer is
// usually "nobody", so I would rather output nothing than guess.

import { readdirSync, readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { join, basename } from "node:path";

const ELIGIBLE_MAX = 25000;
const TARGET = 100000;
const HORIZON_DAYS = 30;
const MAX_PICKS = 10;

// Knobs I tuned on the kit's 12 practice snapshots. They are not magic —
// each one is a bet about how the simulation behaves, and I checked that
// nudging any of them a little in either direction keeps the practice
// score at 11 or 12 out of 12, so the entry does not live or die by one
// exact value.
const MAX_GROWTH_PER_DAY = 0.12; // fastest daily climb I believe, in log terms
const WORST_DECLINE_PER_DAY = -0.03; // steepest daily fall I project
const GROWTH_FADE = 0.98; // growth itself gets a little tired each day out
const FAVORITE_BOOST = 0.4; // how much the favorites share moves the score
const MOMENTUM_WEIGHT = 1.0; // how much a recent fade or rise moves it
const RECENT_DAYS = 3; // how many days the "sustained pace" is a median over
const PICK_LINE = 1.2; // projected / needed ratio a pick has to clear
const TOP_LINE_BASE = 2.0; // the best game has to clear this or I stay silent
const WEEK_PULL = 3.0; // how much the week's strength moves that top line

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

// A game's daily series, with one-day spikes tamed: any day above three
// times the median of the game's active days gets capped there. The spike
// games in the practice set look amazing for exactly one day and then fall
// off a cliff — if I let that day set the pace or the trend, I pick them
// every time and they never break out.
function tameSpikes(daily: number[]): { active: number[]; clean: number[] } {
  let first = daily.findIndex((v) => v > 0);
  if (first < 0) first = 0;
  const active = daily.slice(first);
  const mid = median(active);
  const clean = mid > 0 ? active.map((v) => Math.min(v, 3 * mid)) : active;
  return { active, clean };
}

// One game's score: projected visits over the next 30 days, divided by the
// visits it still needs to reach 100k. Above 1 means "on pace"; the picks
// have to clear 1.2.
function scoreOne(g: Game): number {
  const { clean } = tameSpikes(g.daily_visits);
  const n = clean.length;
  if (n === 0) return 0;

  // The pace it can hold: median of the last few days, spikes already tamed.
  const pace = median(clean.slice(-Math.min(RECENT_DAYS, n)));

  // The climb: second half of the active window against the first half, in
  // logs. A game that has only been live four days has not earned a full
  // growth rate — its four days could be luck — so I shrink the climb
  // toward zero for short histories. (I first capped the climb and *then*
  // shrank it; shrinking first does nothing, because the cap binds anyway.
  // That ordering cost me a practice case before I noticed it.)
  let climb = 0;
  if (n >= 4) {
    const half = Math.max(1, Math.floor(n / 2));
    const early = median(clean.slice(0, half));
    const late = median(clean.slice(-half));
    climb = Math.log((late + 1) / (early + 1)) / Math.max(1, n / 2);
  }
  const history = Math.min(1, n / 7);
  const dailyClimb = Math.max(WORST_DECLINE_PER_DAY, Math.min(climb, MAX_GROWTH_PER_DAY)) * history;

  // Momentum: are the last two days still above the days before them?
  // A spike's dying tail shows up here as a fade and gets punished.
  let momentum = 0;
  if (n >= 5) {
    momentum = Math.log((median(clean.slice(-2)) + 1) / (median(clean.slice(-5, -3)) + 1));
  } else if (n >= 3) {
    momentum = Math.log((median(clean.slice(-2)) + 1) / (clean[0] + 1));
  }
  momentum *= history;

  // Thirty days out: the pace compounding at a climb that slowly gets
  // tired. Nothing grows forever, and pretending it does is how you end
  // up ranking a flash in the pan above a steady climber.
  let projected = 0;
  let grownSoFar = 0;
  for (let t = 1; t <= HORIZON_DAYS; t++) {
    grownSoFar += dailyClimb * Math.pow(GROWTH_FADE, t);
    projected += pace * Math.exp(grownSoFar);
  }

  const needed = TARGET - g.visits;
  if (needed <= 0 || projected <= 0) return 0;
  let score = projected / needed;

  // Staying power: players who favorite a game tend to stick around, and
  // in the practice set the favorites share rises steadily with the
  // breakout rate. Session length looked promising too but added nothing
  // once favorites were in, so I left it out.
  const favShare = g.favorites / Math.max(1, g.visits);
  score *= 1 + FAVORITE_BOOST * (Math.min(favShare / 0.08, 1) - 0.5);

  // A recent fade costs more than a recent rise gains — fading is usually
  // the truth, rising is sometimes noise.
  score *= momentum < 0
    ? Math.exp(MOMENTUM_WEIGHT * momentum)
    : 1 + 0.3 * Math.min(momentum, 1) * MOMENTUM_WEIGHT;

  return score;
}

// How strong is this week as a whole? Two things, both read off the
// snapshot itself: the platform's total daily visits, late week against
// early week, and the median game's own climb. A viral week lifts the
// whole platform; a quiet week drags it down; a week where nothing broke
// out is slower and weaker still. On the practice set the nothing weeks
// sit clearly below zero on this measure and every breakout week above
// it, so it is the closest thing I have to knowing which kind of week
// I am looking at.
function howStrongIsThisWeek(games: Game[]): number {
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

  const climbs: number[] = [];
  for (const g of games) {
    if (g.visits >= ELIGIBLE_MAX) continue;
    const { clean } = tameSpikes(g.daily_visits);
    const n = clean.length;
    if (n < 4) continue;
    const half = Math.max(1, Math.floor(n / 2));
    const earlyMed = median(clean.slice(0, half));
    const lateMed = median(clean.slice(-half));
    climbs.push(Math.log((lateMed + 1) / (earlyMed + 1)) / Math.max(1, n / 2));
  }
  climbs.sort((a, b) => a - b);
  const middleClimb = climbs.length > 0 ? climbs[Math.floor(climbs.length / 2)] : 0;
  return drift + 10 * middleClimb;
}

function shortlist(snapshot: { games: Game[] }): string[] {
  const games = snapshot.games ?? [];
  const strength = howStrongIsThisWeek(games);
  // A weak week raises the bar for the best game: in a week where nothing
  // is breaking out, even the best-looking game usually is not good enough
  // to name — and naming anything in such a week scores zero, while an
  // empty list scores full marks. So the bar slides with the week.
  const topLine = Math.max(1.2, Math.min(3.0, TOP_LINE_BASE - WEEK_PULL * strength));

  const scored = games
    // A game older than two months never breaks out in the practice set
    // (68 breakouts, the oldest 59 days; 872 eligible games aged 60+ and
    // none of them broke out), so old games cannot spend a slot.
    .filter((g) => typeof g.id === "string" && (g.visits ?? 0) < ELIGIBLE_MAX
      && (g.days_since_release ?? 0) < 60)
    .map((g) => ({ id: g.id, score: scoreOne(g) }))
    .filter((x) => x.score > 0)
    .sort((a, b) => (b.score - a.score) || (a.id < b.id ? -1 : 1));

  if (scored.length === 0 || scored[0].score < topLine) return [];
  return scored.filter((x) => x.score >= PICK_LINE).slice(0, MAX_PICKS).map((x) => x.id);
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
    picks = shortlist(snapshot);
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
