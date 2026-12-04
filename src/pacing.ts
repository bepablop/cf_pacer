// Turns a problem list and solve times into a pacing plan. Times are Unix seconds, budgets minutes.

import type { Problem } from "./cf.ts";

export type Budgets = Record<string, number>;

/** Minutes a problem worth 500 points gets; the rest scale with their points. */
export type Limits = { per500: number };

export const DEFAULT_LIMITS: Limits = { per500: 10 };

const MIN_MINUTES = 1;
const MAX_MINUTES = 180;

/**
 * Each problem gets time in proportion to its points: with 10 minutes per 500 points, a 500-point A gets 10, a
 * 1000-point B 20. Rounds without points (ICPC rules: Div. 3, Div. 4, Educational) go by the problem's place in the
 * list instead, as if A were worth 500, B 1000 and so on.
 */
export function computeBudgets(problems: Problem[], limits: Limits = DEFAULT_LIMITS): Budgets {
  const budgets: Budgets = {};
  problems.forEach((p, i) => {
    const pts = p.points ?? (i + 1) * 500;
    const minutes = Math.round((pts / 500) * limits.per500);
    budgets[p.index] = Math.min(MAX_MINUTES, Math.max(MIN_MINUTES, minutes));
  });
  return budgets;
}

export type Entry = { index: string; windowStart: number; deadline: number };

/**
 * Cumulative per-problem windows, capped so no deadline runs past `end`.
 *
 * The first unsolved problem's window starts from the most recent actual solve, whichever problem
 * that was: there is no way to say "I switched from X to Y", so the best guess is that the time
 * since the last solve went into the current problem. Problems after it cascade the plan normally.
 * Once the plan reaches the end of the round, later windows collapse onto `end`.
 */
export function buildSchedule(
  problems: Problem[],
  budgets: Budgets,
  start: number,
  solved: Record<string, number>,
  end: number,
): Entry[] {
  let lastSolve = start;
  for (const idx in solved) lastSolve = Math.max(lastSolve, solved[idx]!);

  const schedule: Entry[] = [];
  let cursor = start;
  let reachedCurrent = false;
  for (const p of problems) {
    if (solved[p.index] === undefined && !reachedCurrent) {
      cursor = lastSolve;
      reachedCurrent = true;
    }
    let windowStart = cursor;
    let deadline = windowStart + Math.floor(budgets[p.index]! * 60);
    windowStart = Math.min(windowStart, end);
    deadline = Math.min(deadline, end);
    schedule.push({ index: p.index, windowStart, deadline });
    cursor = deadline;
  }
  return schedule;
}

export type Current = { index: string; overrunSeconds: number; deadline: number };

export type State = { solved: number; total: number; paceRatio: number; current: Current | null };

export function currentState(
  schedule: Entry[],
  solved: Record<string, number>,
  now: number,
  start: number,
  budgets: Budgets,
): State {
  let solvedCount = 0;
  // Order-independent: a solved problem counts for its full budget whatever order it came in.
  let budgetSolved = 0;
  for (const idx in solved) {
    solvedCount++;
    if (budgets[idx] !== undefined) budgetSolved += Math.floor(budgets[idx]! * 60);
  }
  const elapsed = now - start;

  let cur: Entry | undefined;
  for (const e of schedule) {
    if (solved[e.index] === undefined) {
      cur = e;
      break;
    }
  }

  let paceRatio: number;
  if (elapsed <= 0) {
    paceRatio = 1;
  } else if (cur === undefined) {
    paceRatio = budgetSolved / elapsed;
  } else {
    const span = Math.max(1, cur.deadline - cur.windowStart);
    const credited = Math.max(0, Math.min(now - cur.windowStart, span));
    paceRatio = (budgetSolved + credited) / elapsed;
  }

  return {
    solved: solvedCount,
    total: schedule.length,
    paceRatio,
    current: cur === undefined ? null : { index: cur.index, overrunSeconds: Math.floor(now - cur.deadline), deadline: cur.deadline },
  };
}
