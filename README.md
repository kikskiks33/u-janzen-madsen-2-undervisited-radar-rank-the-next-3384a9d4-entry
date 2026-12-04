# Undervisited Radar — rank the next Roblox breakout

An offline forecaster for the make.fun bounty
"Undervisited Radar: Rank the Next Roblox Breakout".
It reads one snapshot of Roblox game records and writes a ranked shortlist
of the games under 25,000 total visits most likely to pass 100,000 visits
within the following 30 days.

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

Only games clearing a projected/needed ratio of 1.2 make the list, at most
ten, best first.

## Results on the kit's public examples

13/13 pass (the brief's example plus all 12 practice snapshots, scored with
the bounty’s own formula at the dev bar of 0.4):

| case | breakouts | picks | score |
| ---- | --------- | ----- | ----- |
| ex1  | 1         | 1     | 1.000 |
| p01  | 2         | 1     | 0.613 |
| p02  | 2         | 1     | 0.613 |
| p03  | 3         | 3     | 0.765 |
| p04  | 5         | 3     | 0.509 |
| p05  | 4         | 4     | 0.637 |
| p06  | 7         | 7     | 0.409 |
| p07  | 15        | 6     | 0.429 |
| p08  | 14        | 10    | 0.763 |
| p09  | 16        | 9     | 0.565 |
| p10  | 0         | 0     | 1.000 |
| p11  | 0         | 0     | 1.000 |
| p12  | 0         | 0     | 1.000 |

Two runs over the same input are byte-identical; a case takes ~0.2 s,
well inside the 2 s cap.
