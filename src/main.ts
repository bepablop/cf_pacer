import * as cf from "./cf.ts";
import { APP, displayClear, displayDraw, outstanding, readSettings, type Element } from "./device.ts";
import { buildSchedule, computeBudgets, currentState, DEFAULT_LIMITS, type Limits } from "./pacing.ts";
import * as render from "./render.ts";

// ---------------------------------------------------------------- settings

/** Must match "version" in appmeta/settings.json. */
const SETTINGS_VERSION = 2;

type Settings = { handle: string; contestId: number; limits: Limits; background: boolean };

function intOr(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback;
}

async function loadSettings(): Promise<Settings> {
  const v = (await readSettings(SETTINGS_VERSION)) ?? {};
  return {
    handle: typeof v["handle"] === "string" ? v["handle"].trim() : "",
    contestId: intOr(v["contest_id"], 0),
    limits: { per500: intOr(v["minutes_per_500"], DEFAULT_LIMITS.per500) },
    background: v["background"] !== false,
  };
}

// ---------------------------------------------------------------- lifecycle

let stopped = false;
let unbindInput: BusyUnbind | undefined;

function report(err: unknown, context: string) {
  console.error(`${APP}: ${context}: ${err instanceof Error ? err.message : String(err)}`);
}

/** Wait handle: one at a time, since the flow below runs one step after another. */
let waitTimer: ReturnType<typeof setTimeout> | undefined;
let endWait: ((pressed: boolean) => void) | undefined;
/** The button that ends the current wait early: only where the screen names it. */
let waitKey: "ok" | "start" | null = null;

/** Resolves after `ms`; with `key`, early and with true when that button is pressed. Other waits ignore the buttons. */
function wait(ms: number, key: "ok" | "start" | null = null): Promise<boolean> {
  return new Promise((resolve) => {
    waitKey = key;
    endWait = (pressed) => {
      if (waitTimer !== undefined) clearTimeout(waitTimer);
      waitTimer = undefined;
      endWait = undefined;
      resolve(pressed);
    };
    waitTimer = setTimeout(() => endWait?.(false), Math.max(0, ms));
  });
}

function stop() {
  if (stopped) return;
  stopped = true;
  setTicker(0);
  endWait?.(false);
  pickDone?.(-1);
  const unbind = unbindInput;
  unbindInput = undefined;
  // The input handler calls this; unbinding the last handle from inside it would end the app mid-callback.
  if (unbind !== undefined) setTimeout(unbind, 0);
}

// ---------------------------------------------------------------- painting

/** What the screen shows now; called on every tick and the result diffed against what was sent. */
let screen: () => Element[] = () => render.messageScreen("LOADING");
let sent: Record<string, string> = {};
let held = false;
let resendTimer: ReturnType<typeof setTimeout> | undefined;
let ticker: ReturnType<typeof setInterval> | undefined;
let tickerMs = 0;

function setTicker(ms: number) {
  if (ms === tickerMs) return;
  if (ticker !== undefined) clearInterval(ticker);
  ticker = undefined;
  tickerMs = ms;
  if (ms > 0 && !stopped) ticker = setInterval(paint, ms);
}

function show(next: () => Element[], tickMs = 1000) {
  screen = next;
  setTicker(tickMs);
  paint();
}

function settled() {
  if (held) paint();
}

function failedDraw(err: unknown) {
  report(err, "draw");
  // Not known what the bar holds now: send everything again, a little later.
  sent = {};
  if (resendTimer === undefined && !stopped) {
    resendTimer = setTimeout(() => {
      resendTimer = undefined;
      paint();
    }, 1000);
  }
}

function paint() {
  if (stopped) return;
  // The bar answers draws one at a time: keep only the newest frame while one is in flight.
  if (outstanding() > 0) {
    held = true;
    return;
  }
  held = false;

  let elements: Element[];
  try {
    elements = screen();
  } catch (err) {
    report(err, "render");
    return;
  }

  const changed: Element[] = [];
  const seen: Record<string, boolean> = {};
  for (let i = 0; i < elements.length; i++) {
    const el = elements[i]!;
    seen[el.id] = true;
    const json = JSON.stringify(el);
    if (sent[el.id] !== json) {
      sent[el.id] = json;
      changed.push(el);
    }
  }
  const stale: string[] = [];
  for (const id in sent) {
    if (!seen[id]) {
      stale.push(id);
      delete sent[id];
    }
  }

  if (changed.length > 0) displayDraw(changed).then(settled, failedDraw);
  if (stale.length > 0) displayClear(stale).then(settled, failedDraw);
}

// ---------------------------------------------------------------- picking a contest

let picking: { choices: cf.Contest[]; i: number } | undefined;
let pickDone: ((i: number) => void) | undefined;

/** Several rounds at once (Div. 1 and Div. 2 start together): the wheel picks, OK confirms. */
function pick(choices: cf.Contest[]): Promise<cf.Contest | null> {
  picking = { choices, i: 0 };
  show(() => {
    const p = picking!;
    const c = p.choices[p.i]!;
    return render.pickScreen(c.name, p.i + 1, p.choices.length, c.phase === "CODING" ? null : c.start - cf.now());
  });
  return new Promise((resolve) => {
    pickDone = (i) => {
      pickDone = undefined;
      picking = undefined;
      resolve(i >= 0 ? choices[i]! : null);
    };
  });
}

// ---------------------------------------------------------------- finding the contest

type Target = {
  contest: cf.Contest;
  kind: cf.Kind;
  /** When the participation started; null for a virtual run the user has not started yet. */
  start: number | null;
};

/** Rounds longer than this (week-long marathons, practice rounds) are only followed when pinned in the settings. */
const MAX_AUTO_DURATION = 6 * 3600;

async function findContest(s: Settings): Promise<Target | null> {
  if (s.contestId > 0) {
    try {
      const { contest } = await cf.snapshot(s.contestId);
      if (contest.phase !== "FINISHED") return { contest, kind: "contestant", start: contest.start };
      // A finished round: replayed as a virtual contest.
      const last = await cf.lastSubmission(s.handle);
      const running = last && last.contestId === contest.id && last.kind === "virtual" && last.start + contest.duration > cf.now();
      return { contest, kind: "virtual", start: running ? last.start : null };
    } catch (err) {
      if (!(err instanceof cf.CFError) || !/not started/i.test(err.message)) throw err;
      const open = await cf.openContests();
      const contest = open.find((c) => c.id === s.contestId);
      return contest ? { contest, kind: "contestant", start: contest.start } : null;
    }
  }

  // The newest submission says for sure where the user is, virtual runs included.
  const last = await cf.lastSubmission(s.handle);
  if (last && last.kind === "virtual" && last.start > 0 && cf.now() - last.start < MAX_AUTO_DURATION) {
    const { contest } = await cf.snapshot(last.contestId);
    if (last.start + contest.duration > cf.now()) return { contest, kind: "virtual", start: last.start };
  }

  const open = (await cf.openContests()).filter(
    (c) => c.duration <= MAX_AUTO_DURATION && (c.phase === "CODING" || c.phase === "BEFORE"),
  );
  if (last && last.kind === "contestant") {
    const mine = open.find((c) => c.id === last.contestId && c.phase === "CODING");
    if (mine) return { contest: mine, kind: "contestant", start: mine.start };
  }

  let choices = open.filter((c) => c.phase === "CODING");
  if (choices.length === 0) {
    const upcoming = open.filter((c) => c.phase === "BEFORE" && c.start > 0);
    let earliest = Infinity;
    for (const c of upcoming) earliest = Math.min(earliest, c.start);
    choices = upcoming.filter((c) => c.start === earliest);
  }
  if (choices.length === 0) return null;
  choices.sort((a, b) => a.id - b.id);

  const contest = choices.length === 1 ? choices[0]! : await pick(choices);
  return contest ? { contest, kind: "contestant", start: contest.start } : null;
}

// ---------------------------------------------------------------- one contest, start to finish

const POLL_MS = 10_000;
const CELEBRATION_MS = 90_000;
const RATING_POLL_MS = 120_000;
const RESULT_ANIMATION_MS = 60_000;

/** Frame of an animation running at `ms` per frame, picked from the clock so no counter is kept. */
function frameOf(frames: string[], ms: number): string {
  return frames[Math.floor(Date.now() / ms) % frames.length]!;
}

async function untilStart(target: Target): Promise<number | null> {
  const contest = target.contest;
  if (target.start !== null) {
    while (!stopped && cf.now() < target.start) {
      show(() => render.countdownScreen(contest.name, target.start! - cf.now()));
      await wait(Math.min(60_000, (target.start - cf.now()) * 1000));
    }
    return target.start;
  }

  // A virtual run that has not begun: OK when you click Start on Codeforces, or the first submission tells.
  show(() => render.virtualWaitScreen(contest.name));
  while (!stopped) {
    if (await wait(30_000, "start")) return Math.floor(cf.now());
    try {
      const last = await cf.lastSubmission(lastSettings.handle);
      if (last && last.contestId === contest.id && last.kind === "virtual" && last.start > 0) return last.start;
    } catch (err) {
      report(err, "virtual start");
    }
  }
  return null;
}

async function follow(target: Target, s: Settings): Promise<void> {
  let start = await untilStart(target);
  if (start === null || stopped) return;

  show(() => render.messageScreen("STARTING"));
  let snap: cf.Snapshot | undefined;
  for (let attempt = 0; !snap && !stopped; attempt++) {
    try {
      snap = await cf.snapshot(target.contest.id);
    } catch (err) {
      report(err, "contest");
      await wait(Math.min(30_000, 3000 * (attempt + 1)));
    }
  }
  if (!snap || stopped) return;

  const problems = snap.problems;
  const duration = snap.contest.duration;
  const budgets = computeBudgets(problems, s.limits);
  let end = start + duration;
  let solved: Record<string, number> = {};

  const poll = async () => {
    try {
      const r = await cf.solved(target.contest.id, s.handle, target.kind);
      solved = r.times;
      // A virtual start the user pressed OK for is close; the one Codeforces recorded is exact.
      if (target.kind === "virtual" && r.start) {
        start = r.start;
        end = start + duration;
      }
    } catch (err) {
      report(err, "submissions");
    }
  };

  show(() => {
    const now = cf.now();
    const schedule = buildSchedule(problems, budgets, start!, solved, end);
    const state = currentState(schedule, solved, now, start!, budgets);
    const bg = s.background ? frameOf(render.RAIN, 250) : null;
    return render
      .frontScreen(state, schedule, solved, now, start!, end, budgets, bg)
      .concat(render.backScreen(schedule, budgets, solved, state, start!));
  }, s.background ? 250 : 1000);

  while (!stopped && cf.now() < end) {
    await poll();
    await wait(Math.min(POLL_MS, (end - cf.now()) * 1000));
  }
  if (stopped) return;
  await poll();

  let count = 0;
  for (const _ in solved) count++;
  const total = problems.length;
  const name = target.contest.name;

  show(() => render.celebrationScreen(count, total, frameOf(render.FIREWORKS, 150)), 150);
  await wait(CELEBRATION_MS);
  if (stopped) return;

  if (target.kind === "virtual") {
    show(() => render.endScreen(count, total, null, null, "done").concat(render.endBackScreen(null, name)));
    while (!stopped && !(await wait(3_600_000, "ok")));
    return;
  }

  // Codeforces posts rating changes minutes to hours after the end; unrated rounds never do. OK moves on.
  show(() => render.endScreen(count, total, null, null).concat(render.endBackScreen(null, name)));
  let rank: cf.RatingChange | null = null;
  while (!stopped && rank === null) {
    try {
      rank = await cf.ratingChange(target.contest.id, s.handle);
    } catch (err) {
      report(err, "rating");
    }
    if (rank === null && (await wait(RATING_POLL_MS))) return;
  }
  if (stopped || rank === null) return;

  const result = rank;
  const frames = result.newRating >= result.oldRating ? render.MEDAL : render.CRY;
  show(() => render.endScreen(count, total, result, frameOf(frames, 150)).concat(render.endBackScreen(result, name)), 150);
  if (await wait(RESULT_ANIMATION_MS, "ok")) return;
  show(() => render.endScreen(count, total, result, frames[0]!).concat(render.endBackScreen(result, name)));
  while (!stopped && !(await wait(3_600_000, "ok")));
}

// ---------------------------------------------------------------- main flow

let lastSettings: Settings = { handle: "", contestId: 0, limits: DEFAULT_LIMITS, background: true };

async function run() {
  let backoff = 0;
  while (!stopped) {
    lastSettings = await loadSettings();
    const s = lastSettings;
    if (stopped) return;

    if (!s.handle) {
      show(() => render.messageScreen("SET HANDLE", "in app settings"));
      await wait(15_000);
      continue;
    }

    let target: Target | null;
    try {
      show(() => render.messageScreen("SEARCHING", s.handle));
      target = await findContest(s);
      backoff = 0;
    } catch (err) {
      report(err, "search");
      if (stopped) return;
      if (err instanceof cf.CFError && /not found/i.test(err.message)) {
        show(() => render.messageScreen("NO USER", s.handle));
        await wait(60_000);
      } else {
        show(() => render.messageScreen(err instanceof cf.OfflineError ? "OFFLINE" : "CF ERROR", "retrying"));
        backoff = Math.min(backoff + 1, 6);
        await wait(5000 * 2 ** (backoff - 1));
      }
      continue;
    }
    if (stopped) return;

    if (target === null) {
      show(() => render.messageScreen("NO CONTEST", "OK to check again"));
      await wait(5 * 60_000, "ok");
      continue;
    }

    await follow(target, s);
  }
}

function main(): void {
  unbindInput = listen("input", (event) => {
    if (stopped) return;
    if (event.key === "back") {
      if (event.action === "short") stop();
      return;
    }
    if (event.key === "encoder") {
      if (picking) {
        const n = picking.choices.length;
        picking.i = (picking.i + event.delta + n) % n;
        paint();
      }
      return;
    }
    // A button acts only where the screen names it: Start begins a virtual run, OK picks or moves on.
    if (event.action !== "short") return;
    if (event.key === "ok" && picking && pickDone) pickDone(picking.i);
    else if (event.key === waitKey) endWait?.(true);
  });

  paint();
  run().catch((err) => report(err, "run"));
}

main();
