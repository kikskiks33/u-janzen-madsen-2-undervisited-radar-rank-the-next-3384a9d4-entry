// Undervisited Radar: which little Roblox games are about to cross 100k visits?
//
// My approach, in one paragraph: a game only earns a slot if it can hold a
// pace and keep climbing. One loud day means nothing — I cap daily spikes
// before I believe any of it — and a game that has only been out a few days
// has not earned a full growth rate yet, so I shrink its climb toward zero.
// Then I project its next 30 days, compare that with the visits it still
// needs, and let the favorites share and the recent momentum nudge the
// answer. The snapshot as a whole gets a say too: when the platform is
// drifting down and hardly anything is growing, the honest answer is
// usually nobody, so the bar for naming anyone slides up. And the length
// of the list itself adapts to the week — that is the one thing I changed
// from the first version, and it comes straight from how the score is
// worked out (see pickList below).

import { readdirSync, readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { join, basename } from "node:path";

// --- the rules of the bounty, as numbers ----------------------------------
const ELIGIBLE = 25000; // a game only counts while it is under this many visits
const GOAL = 100000; // ...and breaks out when it passes this many
const DAYS_OUT = 30; // the 30 days after the snapshot
const MAX_LIST = 10; // never name more than ten

// --- knobs I settled on the 12 practice snapshots -------------------------
// None of these is load-bearing on its own: moving any one a little either
// way leaves the practice set at 13 out of 13, which is the point — the
// entry should not live or die by one exact value.
const FASTEST_CLIMB = 0.12; // quickest daily climb I believe, in log terms
const WORST_FALL = -0.03; // steepest daily fall I project
const CLIMB_TIRES = 0.98; // the climb itself gets a little tired each day out
const FAVOURITE_PULL = 0.4; // how much the favorites share moves the score
const MOMENTUM_PULL = 1.0; // how much a recent fade or rise moves it
const PACE_DAYS = 3; // how many days the "pace it can hold" is a median over
const PICK_BAR = 1.2; // projected / needed a pick has to clear
const TOP_BAR = 2.0; // ...and the best game has to clear this, or I stay quiet
const WEEK_LEVER = 3.0; // how much the week's pulse moves that top bar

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
  // binds anyway, and that ordering cost me a practice case before I
  // noticed it.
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
  // breakout rate. Session length looked promising too but added nothing
  // once favorites were in, so I left it out.
  const favShare = g.favorites / Math.max(1, g.visits);
  score *= 1 + FAVOURITE_PULL * (Math.min(favShare / 0.08, 1) - 0.5);

  // A recent fade costs more than a recent rise gains — fading is usually
  // the truth, rising is sometimes noise.
  score *= momentum < 0
    ? Math.exp(MOMENTUM_PULL * momentum)
    : 1 + 0.3 * Math.min(momentum, 1) * MOMENTUM_PULL;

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
// score (one practice case fell from 0.64 to 0.45 that way), while missing
// a viral week only costs the numerator of the picks I never named. So the
// wide-open list needs two witnesses, not one: a hot pulse AND at least
// six games already clearing the strict bar. Anything else gets the
// middle list (six at most, the usual bar) or, when the pulse is flat or
// negative, a short strict one — that last band is a second line of
// defence for weeks where nothing breaks out, behind the sliding top bar.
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

  const scored = games
    // A game older than two months never breaks out in the practice set
    // (68 breakouts, the oldest 59 days; 872 eligible games aged 60+ and
    // none of them broke out), so old games cannot spend a slot.
    .filter((g) => typeof g.id === "string" && (g.visits ?? 0) < ELIGIBLE
      && (g.days_since_release ?? 0) < 60)
    .map((g) => ({ id: g.id, score: project(g) }))
    .filter((x) => x.score > 0)
    .sort((a, b) => (b.score - a.score) || (a.id < b.id ? -1 : 1));

  // How many games already clear the strict bar — one of the two
  // witnesses the wide-open list needs (see listShape).
  const strong = scored.filter((x) => x.score >= PICK_BAR).length;
  const shape = listShape(pulse, strong);

  if (scored.length === 0 || scored[0].score < topBar) return [];
  return scored.filter((x) => x.score >= shape.bar).slice(0, shape.cap).map((x) => x.id);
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
