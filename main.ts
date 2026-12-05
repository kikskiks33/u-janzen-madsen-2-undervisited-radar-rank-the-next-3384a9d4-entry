// Undervisited Radar, v3-lite: which little Roblox games are about to cross 100k visits?
//
// What this version is: the v2 forecaster, plus three small nudges that
// survived validation on the 12 practice weeks. The core is unchanged — a
// game earns a slot by holding a pace and keeping climbing, with one-day
// spikes tamed before I believe any of them, and a short history shrinks
// the climb toward zero. The projection is still "visits over the next 30
// days, divided by the visits still needed", and the week's pulse still
// slides the bar for naming anyone at all.
//
// What is new, and why each piece is in here:
//
//   1. Acceleration. mean(daily visits, last 3 days) / mean(daily visits,
//      the 11 days before). A game that is still speeding up is closer to
//      breaking out than one merely going fast. On its own it separates
//      breakouts from the rest with AUC 0.76 across the 12 practice weeks,
//      but the very top of the range is spike games that fade, so it only
//      nudges the order — it never opens a slot by itself.
//   2. Session length. avg_session_min was sitting in the data unused.
//      Longer sessions mean players stick around, and it separates
//      breakouts with AUC 0.66, steady on both halves of the practice set
//      when split by date. Same treatment: a nudge, not a gate.
//   3. Steadiness. The coefficient of variation of the 14 daily counts.
//      This one is embarrassing to admit: on its own, rewarding low
//      variation HURTS (the flattest games never break out at all). It
//      only earns its place in combination with session length, where the
//      pair together lifted the practice mean a touch. I keep the weight
//      small and I keep watching it.
//
// How the nudges are applied matters more than the nudges themselves.
// Every feature is turned into a percentile rank inside this snapshot
// before it touches anything — a quiet week and a viral week have wildly
// different absolute levels, and ranks do not care. But the ranks only
// REORDER games. The gates stay on the raw projection: the top bar, the
// pick bar, and the count of strong games are all judged on the
// un-nudged score. That is deliberate. The first time I let the nudged
// score move the gates, a no-breakout week went from a perfect empty
// list to naming a game and scoring zero. The gates are the part of the
// program that knows when to stay quiet, and nothing else gets to move
// them.
//
// Two things I tried and dropped, because the practice weeks said no:
//   - A pure percentile ranking (throwing the absolute projection away
//     and ranking by combined ranks) scored 0.35. Distance to the goal
//     is real information; ranks alone cannot see it.
//   - Picking the list length from calibrated probabilities (fit a
//     score-to-breakout-rate curve on the earlier weeks, choose the
//     length that maximizes the expected score). It scored 0.696 on the
//     practice set, below the 0.698 of doing nothing. Even the
//     best-looking games break out under 20% of the time, so the
//     probabilities are too flat for the optimization to bite. The
//     list-shape rule from v2 stays.
//   - Name keywords (simulator, tycoon, obby...) as a theme signal:
//     breakout rates per keyword sit within noise of the base rate, and
//     the rules say names carry no signal. Dropped.
//
// Numbers, so nobody has to take my word for it (12 practice weeks,
// floor is 13/13 including the brief example):
//   v2 as shipped:      practice mean 0.6977
//   this version:       practice mean 0.7023, floor 13/13, no case worse
//                       than v2 on any single week (p06 +0.020, p08 +0.028,
//                       p07 +0.004, p09 +0.003, the rest identical)
//   time split:         early half 0.6969 vs v2 0.6915, late half 0.7078
//                       vs v2 0.7039 — the gain is small but on both sides
//                       of the split, not one lucky week.
//   fresh simulator:    24 fresh weeks of my own (two seeds, three of
//                       each week kind): exactly the v2 mean on both seeds,
//                       no regression, no gain either. So call this what
//                       it is — a tie with v2 that happens to rank a few
//                       practice weeks slightly better, not a breakthrough.

import { readdirSync, readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { join, basename } from "node:path";

// --- the rules of the bounty, as numbers ----------------------------------
const ELIGIBLE = 25000; // a game only counts while it is under this many visits
const GOAL = 100000; // ...and breaks out when it passes this many
const DAYS_OUT = 30; // the 30 days after the snapshot
const MAX_LIST = 10; // never name more than ten

// --- knobs settled on the 12 practice snapshots ---------------------------
// Moving any one a little either way leaves the practice set at 13/13.
// That is the point: no single value carries the entry.
const FASTEST_CLIMB = 0.12; // quickest daily climb I believe, in log terms
const WORST_FALL = -0.03; // steepest daily fall I project
const CLIMB_TIRES = 0.98; // the climb itself gets a little tired each day out
const FAVOURITE_PULL = 0.4; // how much the favorites share moves the score
const MOMENTUM_PULL = 1.0; // how much a recent fade or rise moves it
const PACE_DAYS = 3; // how many days the "pace it can hold" is a median over
const PICK_BAR = 1.2; // projected / needed a pick has to clear
const TOP_BAR = 2.0; // ...and the best game has to clear this, or I stay quiet
const WEEK_LEVER = 3.0; // how much the week's pulse moves that top bar

// --- the v3-lite nudges ----------------------------------------------------
// Weights on (percentile - 0.5) for each new signal, chosen by a small
// grid search on the practice weeks and checked on both halves of a
// date split. Deliberately modest: the nudges reorder, they do not rule.
const ACCEL_PULL = 0.6; // still speeding up
const SESSION_PULL = 0.3; // players staying longer
const STEADY_PULL = 0.6; // low day-to-day variation (see the header: weak alone)

type Game = {
  id: string;
  visits: number;
  favorites: number;
  avg_session_min: number;
  days_since_release: number;
  daily_visits: number[];
};

function middle(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const n = s.length;
  if (n === 0) return 0;
  return n % 2 === 1 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2;
}

// A game's daily series, with one-day spikes tamed: any day above three
// times the median of the game's live days gets capped there. The spike
// games in the practice set look amazing for exactly one day and then fall
// off a cliff — if I let that day set the pace or the trend, I pick them
// every time and they never break out.
function calm(days: number[]): { live: number[]; tame: number[] } {
  let first = days.findIndex((v) => v > 0);
  if (first < 0) first = 0;
  const live = days.slice(first);
  const mid = middle(live);
  const tame = mid > 0 ? live.map((v) => Math.min(v, 3 * mid)) : live;
  return { live, tame };
}

// One game's number: projected visits over the next 30 days, divided by
// the visits it still needs to reach 100k. Above 1 means "on pace"; the
// picks have to clear 1.2 (or the bar their week sets).
function project(g: Game): number {
  const { tame } = calm(g.daily_visits);
  const n = tame.length;
  if (n === 0) return 0;

  // The pace it can hold: median of the last few days, spikes already tamed.
  const pace = middle(tame.slice(-Math.min(PACE_DAYS, n)));

  // The climb: second half of the live window against the first half, in
  // logs. A game that has only been live four days has not earned a full
  // growth rate — its four days could be luck — so I shrink the climb
  // toward zero for short histories. The order matters here: cap the climb
  // first, then shrink it. Shrinking first does nothing, because the cap
  // binds anyway.
  let climb = 0;
  if (n >= 4) {
    const half = Math.max(1, Math.floor(n / 2));
    const early = middle(tame.slice(0, half));
    const late = middle(tame.slice(-half));
    climb = Math.log((late + 1) / (early + 1)) / Math.max(1, n / 2);
  }
  const earned = Math.min(1, n / 7);
  const dailyClimb = Math.max(WORST_FALL, Math.min(climb, FASTEST_CLIMB)) * earned;

  // Momentum: are the last two days still above the days before them?
  // A spike's dying tail shows up here as a fade and gets punished.
  let momentum = 0;
  if (n >= 5) {
    momentum = Math.log((middle(tame.slice(-2)) + 1) / (middle(tame.slice(-5, -3)) + 1));
  } else if (n >= 3) {
    momentum = Math.log((middle(tame.slice(-2)) + 1) / (tame[0] + 1));
  }
  momentum *= earned;

  // Thirty days out: the pace compounding at a climb that slowly gets
  // tired. Nothing grows forever, and pretending it does is how you end
  // up ranking a flash in the pan above a steady climber.
  let projected = 0;
  let grown = 0;
  for (let t = 1; t <= DAYS_OUT; t++) {
    grown += dailyClimb * Math.pow(CLIMB_TIRES, t);
    projected += pace * Math.exp(grown);
  }

  const needed = GOAL - g.visits;
  if (needed <= 0 || projected <= 0) return 0;
  let score = projected / needed;

  // Staying power: players who favorite a game tend to stick around, and
  // in the practice set the favorites share rises steadily with the
  // breakout rate.
  const favShare = g.favorites / Math.max(1, g.visits);
  score *= 1 + FAVOURITE_PULL * (Math.min(favShare / 0.08, 1) - 0.5);

  // A recent fade costs more than a recent rise gains — fading is usually
  // the truth, rising is sometimes noise.
  score *= momentum < 0
    ? Math.exp(MOMENTUM_PULL * momentum)
    : 1 + 0.3 * Math.min(momentum, 1) * MOMENTUM_PULL;

  return score;
}

// --- the three new signals, each as a raw number ---------------------------
// Acceleration: last 3 days against the 11 before them. Needs the full
// 14-day window; a shorter example falls back to "no information" (1.0).
function acceleration(days: number[]): number {
  if (days.length < 14) return 1;
  const last3 = (days[11] + days[12] + days[13]) / 3;
  let prior = 0;
  for (let i = 0; i < 11; i++) prior += days[i];
  prior /= 11;
  if (prior > 0) return last3 / prior;
  return last3 > 0 ? 2 : 1;
}

// Steadiness: coefficient of variation over the raw 14 daily counts
// (zeros included — a game live only a few days is genuinely lumpy).
// Low means steady. Computed on the raw series, not the tamed one: the
// spikes are part of what this measures.
function wobble(days: number[]): number {
  const n = days.length;
  if (n === 0) return 1;
  let mean = 0;
  for (const v of days) mean += v;
  mean /= n;
  if (mean <= 0) return 1;
  let sq = 0;
  for (const v of days) sq += (v - mean) * (v - mean);
  return Math.sqrt(sq / n) / mean;
}

// Percentile ranks inside this snapshot, 0 to 1, ties sharing the average
// rank. This is what makes the nudges week-proof: a viral week lifts
// every game's raw numbers, but a rank is a rank.
function ranks(values: number[]): number[] {
  const n = values.length;
  const order = values.map((v, i) => i).sort((a, b) => values[a] - values[b]);
  const out = new Array<number>(n).fill(0.5);
  let i = 0;
  while (i < n) {
    let j = i;
    while (j + 1 < n && values[order[j + 1]] === values[order[i]]) j++;
    const r = n > 1 ? (i + j) / 2 / (n - 1) : 0.5;
    for (let k = i; k <= j; k++) out[order[k]] = r;
    i = j + 1;
  }
  return out;
}

// How strong is this week as a whole? Two things, both read off the
// snapshot itself: the platform's total daily visits, late week against
// early week, and the median game's own climb. A viral week lifts the
// whole platform; a quiet week drags it down; a week where nothing broke
// out is slower and weaker still. On the practice set the nothing weeks
// sit clearly below zero on this measure and every breakout week above
// it, so it is the closest thing I have to knowing which kind of week
// I am looking at.
function weekPulse(games: Game[]): number {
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
    if (g.visits >= ELIGIBLE) continue;
    const { tame } = calm(g.daily_visits);
    const n = tame.length;
    if (n < 4) continue;
    const half = Math.max(1, Math.floor(n / 2));
    const earlyMed = middle(tame.slice(0, half));
    const lateMed = middle(tame.slice(-half));
    climbs.push(Math.log((lateMed + 1) / (earlyMed + 1)) / Math.max(1, n / 2));
  }
  climbs.sort((a, b) => a - b);
  const midClimb = climbs.length > 0 ? climbs[Math.floor(climbs.length / 2)] : 0;
  return drift + 10 * midClimb;
}

// How long a list this week deserves, and how sure a pick has to be. The
// score's denominator runs over max(picks, breakouts) ranks, so every
// extra name in a quiet week waters the score down, while in a viral week
// the denominator is already set by the 11+ breakouts and filling all ten
// slots costs nothing. The catch is that I cannot tell a viral week from
// a normal one by the week's pulse alone — on the practice set a normal
// week out-pulsed a viral one — and the two mistakes do not cost the same:
// calling a normal week viral and listing marginal picks dilutes the whole
// score, while missing a viral week only costs the numerator of the picks
// I never named. So the wide-open list needs two witnesses, not one: a
// hot pulse AND at least six games already clearing the strict bar.
// Anything else gets the middle list (six at most, the usual bar) or,
// when the pulse is flat or negative, a short strict one — that last band
// is a second line of defence for weeks where nothing breaks out, behind
// the sliding top bar.
function listShape(pulse: number, strong: number): { cap: number; bar: number } {
  if (pulse >= 0.3 && strong >= 6) return { cap: MAX_LIST, bar: 1.0 };
  if (pulse >= 0.02) return { cap: 6, bar: 1.2 };
  return { cap: 3, bar: 1.6 };
}

function pickList(snapshot: { games: Game[] }): string[] {
  const games = snapshot.games ?? [];
  const pulse = weekPulse(games);
  // A weak week raises the bar for the best game: in a week where nothing
  // is breaking out, even the best-looking game usually is not good enough
  // to name — and naming anything in such a week scores zero, while an
  // empty list scores full marks. So the bar slides with the week.
  const topBar = Math.max(1.2, Math.min(3.0, TOP_BAR - WEEK_LEVER * pulse));

  // The pool: eligible, under two months old. (A game older than two
  // months never breaks out in the practice set — 68 breakouts, the
  // oldest 59 days; 872 eligible games aged 60+ and none of them broke
  // out — so old games cannot spend a slot.)
  const pool = games.filter((g) => typeof g.id === "string" && (g.visits ?? 0) < ELIGIBLE
    && (g.days_since_release ?? 0) < 60);

  // Raw projection for every game in the pool — this is what the gates read.
  const raw = new Map<string, number>();
  for (const g of pool) raw.set(g.id, project(g));

  // The nudges, as within-snapshot percentile ranks over the whole pool.
  const accRank = ranks(pool.map((g) => acceleration(g.daily_visits)));
  const sesRank = ranks(pool.map((g) => g.avg_session_min ?? 0));
  const wobRank = ranks(pool.map((g) => wobble(g.daily_visits)));

  // The ordering score: raw projection, nudged by the three ranks. A game
  // at the median of every new signal keeps its raw score exactly; the
  // nudges only move games away from the middle.
  const ordered = new Map<string, number>();
  pool.forEach((g, i) => {
    const base = raw.get(g.id) ?? 0;
    ordered.set(g.id, base * (1
      + ACCEL_PULL * (accRank[i] - 0.5)
      + SESSION_PULL * (sesRank[i] - 0.5)
      + STEADY_PULL * (0.5 - wobRank[i])));
  });

  // Gates on the RAW score, in raw order. The nudges never open a slot
  // and never lower a bar — they only decide the order of the games that
  // already earned their place.
  const byRaw = [...raw.entries()]
    .filter(([, s]) => s > 0)
    .sort((a, b) => (b[1] - a[1]) || (a[0] < b[0] ? -1 : 1));

  // How many games already clear the strict bar — one of the two
  // witnesses the wide-open list needs (see listShape).
  const strong = byRaw.filter(([, s]) => s >= PICK_BAR).length;
  const shape = listShape(pulse, strong);

  if (byRaw.length === 0 || byRaw[0][1] < topBar) return [];
  const picked = byRaw.filter(([, s]) => s >= shape.bar).slice(0, shape.cap).map(([id]) => id);
  picked.sort((a, b) => ((ordered.get(b) ?? 0) - (ordered.get(a) ?? 0)) || (a < b ? -1 : 1));
  return picked;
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
    picks = pickList(snapshot);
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
