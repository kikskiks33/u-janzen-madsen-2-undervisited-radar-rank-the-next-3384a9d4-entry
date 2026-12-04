# Undervisited Radar — rank the next Roblox breakout

An offline forecaster for the make.fun bounty
"Undervisited Radar: Rank the Next Roblox Breakout".
It reads one snapshot of Roblox game records and writes a ranked shortlist
of the games under 25,000 total visits most likely to pass 100,000 visits
within the following 30 days.

This is a rebuild: the first version was rejected in round 1 not for its
score but for its transcripts — the build session had started before the
recording did — so every file here was written again from scratch in one
recorded session.

## Run

```
node main.ts
```

The grader mounts one case at `/input/<id>.in` and reads `/output/<id>.out`.
Run by hand it reads the snapshot from stdin and writes
`{"ranked": [...]}` to stdout. Node 22, no dependencies, no network,
deterministic: the same input always produces the same bytes.

## How it picks

Each eligible game gets one number: its projected visits over the next
30 days divided by the visits it still needs to reach 100,000.

- **Sustained level, not the loudest day.** The level is the median of the
  last three days after capping any day above three times the median of the
  game's active days. A one-day spike that fades within days must not set
  the level or the trend.
- **Growth, with a short-history discount.** The trend is the log ratio of
  the second half of the active window to the first half, capped at 0.12/day
  and shrunk toward zero when the game has only a few days of history — a
  four-day-old launch has not earned a full growth rate. Growth is projected
  forward 30 days with the rate itself fading a little each day.
- **Momentum.** The last two days against the days before them: a game
  already fading gets punished, a game still rising gets a small bonus.
- **Staying power.** The favorites share nudges the score — players who
  favorite a game tend to stick around. Session length turned out not to
  add anything on the practice set, so it is not used.
- **Old games are out.** No breakout in the practice set is older than
  59 days (68 breakouts; 872 eligible games aged 60+ and none broke out),
  so games released 60+ days before the snapshot never take a slot.
- **The week gets a vote.** The platform's total daily visits (late week
  vs early week) plus the median game's own growth estimate whether the
  week is strong or weak. In a weak week the bar for the best game rises,
  and if nothing clears it the answer is an empty list — in a week where
  nothing broke out, any pick scores zero, so staying silent is the play.
- **The list itself adapts to the week.** The score's denominator runs over
  max(picks, breakouts) ranks, so every extra name in a quiet week waters
  the score down, while in a viral week the denominator is already set by
  the 11+ breakouts and filling all ten slots costs nothing. But the
  week's pulse alone cannot tell a viral week from a normal one — on the
  practice set a normal week out-pulsed a viral one — and the two mistakes
  do not cost the same: calling a normal week viral dilutes the whole
  score, while missing a viral week only costs the picks never named. So
  the wide-open list (ten picks, bar 1.0) needs two witnesses: a hot pulse
  and at least six games already clearing the strict bar. Anything else
  gets six picks at most at the usual bar of 1.2, or three picks at 1.6
  when the pulse is flat or negative.

## Results on the kit's public examples

13/13 pass (the brief's example plus all 12 practice snapshots, scored with
the bounty’s own checker at the dev bar of 0.4):

| case | breakouts | picks | score |
| ---- | --------- | ----- | ----- |
| ex1  | 1         | 1     | 1.000 |
| p01  | 2         | 1     | 0.613 |
| p02  | 2         | 1     | 0.613 |
| p03  | 3         | 3     | 0.765 |
| p04  | 5         | 3     | 0.509 |
| p05  | 4         | 4     | 0.637 |
| p06  | 7         | 6     | 0.409 |
| p07  | 15        | 10    | 0.498 |
| p08  | 14        | 10    | 0.763 |
| p09  | 16        | 9     | 0.565 |
| p10  | 0         | 0     | 1.000 |
| p11  | 0         | 0     | 1.000 |
| p12  | 0         | 0     | 1.000 |

Mean practice score 0.698 (the first version scored 0.692); the one change
that moved anything is the viral week p07, 0.429 → 0.498, with no case
going backwards.

As a check against overfitting the practice set, I also ran it on 12
fresh weeks from a simulator I wrote from the rules' own description of
how the snapshots are made (three quiet, three normal, three viral, three
where nothing broke out — not the real hidden sim, only a stand-in): 9/12
pass at the 0.4 bar, mean 0.576, against 9/12 and 0.570 for the first
version, again with no case going backwards. The shared misses there — a
normal week at 0.27, a viral week at 0.22, and one nothing week where a
strong-looking game cleared the bar — are the algorithm's limits, not
regressions: nothing in the snapshot shows a game about to fade, or one
about to wake up.

Two runs over the same input are byte-identical; a case takes ~0.2 s,
well inside the 2 s cap.
