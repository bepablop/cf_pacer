// Screens as display elements: front 72x16 RGB, back 160x80 grey. Coordinates were tuned on a real
// BUSY Bar. Device fonts are ASCII only.

import type { Element } from "./device.ts";
import type { Budgets, Entry, State } from "./pacing.ts";

const WHITE = "#FFFFFFFF";
const GREEN = "#39D35AFF";
const RED = "#FF4136FF";
const DIM = "#666666FF";
const GOLD = "#FFD700FF";
const TEAR = "#4FC3F7FF";

/** Background images sit under everything else. */
const BG_Z = 0;
const FG_Z = 1;

export const LOGO = "images/logo.png";

function frames(prefix: string, count: number): string[] {
  const out: string[] = [];
  for (let i = 1; i <= count; i++) out.push(`images/${prefix}_${i < 10 ? "0" : ""}${i}.png`);
  return out;
}

export const RAIN = frames("rain", 12);
export const FIREWORKS = frames("fw", 6);
export const MEDAL = frames("medal", 8);
export const CRY = frames("cry", 8);

function text(id: string, x: number, y: number, value: string, font: string, color: string, display = "front"): Element {
  return { id, type: "text", x, y, text: value, font, color, display, z_index: FG_Z };
}

function rect(id: string, x: number, y: number, width: number, height: number, color: string): Element {
  return { id, type: "rectangle", x, y, width, height, fill: "solid", fill_colors: [color], border_width: 0, z_index: FG_Z };
}

function outline(id: string, x: number, y: number, width: number, height: number, color: string): Element {
  return { id, type: "rectangle", x, y, width, height, fill: "none", border_width: 1, border_color: color, z_index: FG_Z };
}

function image(id: string, x: number, y: number, path: string, z = FG_Z): Element {
  return { id, type: "image", x, y, path, display: "front", z_index: z };
}

const pad2 = (n: number) => (n < 10 ? "0" : "") + n;


function mmss(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  return `${pad2(Math.floor(s / 60))}:${pad2(s % 60)}`;
}

/** The round's time left in at most 4 characters, for the corner under the bar: "1h23", "19m", "45s". */
function shortLeft(secondsLeft: number): string {
  const s = Math.max(0, Math.floor(secondsLeft));
  if (s >= 3600) return `${Math.floor(s / 3600)}h${pad2(Math.floor((s % 3600) / 60))}`;
  if (s >= 60) return `${Math.floor(s / 60)}m`;
  return `${s}s`;
}

/** With units, so hours never pass for minutes: "1d 5h", "2h 15m", "14m 30s", "45s". `gap` "" packs it tighter. */
function countdown(secondsLeft: number, gap = " "): string {
  const s = Math.max(0, Math.floor(secondsLeft));
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (d > 0) return `${d}d${gap}${h}h`;
  if (h > 0) return `${h}h${gap}${m}m`;
  if (m > 0) return `${m}m${gap}${pad2(s % 60)}s`;
  return `${s}s`;
}

/** Light yellow for easy, deep orange for hard: hue and lightness both move, since saturation alone was too subtle at 1 px. */
function difficultyColor(budget: number, min: number, max: number): string {
  const frac = Math.max(0, Math.min(1, (budget - min) / Math.max(1e-6, max - min)));
  const h = (50 - 25 * frac) / 360;
  const l = 0.75 - 0.25 * frac;
  const s = 0.9;
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const channel = (t: number) => {
    if (t < 0) t += 1;
    if (t > 1) t -= 1;
    let v: number;
    if (t < 1 / 6) v = p + (q - p) * 6 * t;
    else if (t < 1 / 2) v = q;
    else if (t < 2 / 3) v = p + (q - p) * (2 / 3 - t) * 6;
    else v = p;
    const hex = Math.round(v * 255).toString(16).toUpperCase();
    return hex.length < 2 ? "0" + hex : hex;
  };
  return `#${channel(h + 1 / 3)}${channel(h)}${channel(h - 1 / 3)}FF`;
}

/** "Codeforces Round 1139 (Div. 2)" -> "CF1139". */
export function roundLabel(name: string): string {
  const m = /\d+/.exec(name);
  return m ? `CF${m[0]}` : name.slice(0, 8);
}

export function messageScreen(message: string, hint?: string): Element[] {
  const out = [text("msg", 1, hint ? 0 : 4, message, "small", hint ? WHITE : DIM)];
  if (hint) out.push(text("hint", 1, 9, hint, "tiny", DIM));
  return out;
}

/** A contest name that scrolls when it does not fit, under a "1/2"-style counter. */
export function pickScreen(name: string, position: number, count: number, startsIn: number | null): Element[] {
  return [
    text("pick_pos", 1, 0, `${position}/${count}`, "tiny", DIM),
    text("pick_when", 30, 0, startsIn === null ? "LIVE" : `in ${countdown(startsIn)}`, "tiny", startsIn === null ? GREEN : DIM),
    { ...text("pick_name", 1, 8, name, "small", WHITE), width: 70, scroll_rate: 1500, scroll_start_delay: 1000, scroll_repeat_delay: 1500 },
  ];
}

export function countdownScreen(contestName: string, secondsLeft: number): Element[] {
  return [
    text("upcoming_name", 1, 0, roundLabel(contestName), "tiny", DIM),
    image("logo", 1, 6, LOGO),
    text("starts_label", 36, 0, "starts in", "tiny", DIM),
    text("starts_in", 36, 7, countdown(secondsLeft), "small", WHITE),
  ];
}

/**
 * A virtual run that has not begun. Codeforces tells when it began only with the first
 * submission, so Start starts the clock at once; without it, the first submission does.
 */
export function virtualWaitScreen(contestName: string): Element[] {
  return [
    text("upcoming_name", 1, 0, `${roundLabel(contestName)} VIRTUAL`, "tiny", DIM),
    image("logo", 1, 6, LOGO),
    text("virt", 16, 7, "START: go", "small", WHITE),
    { ...text("virt_back", 4, 4, "Virtual contest", "small", WHITE), display: "back" },
    { ...text("virt_back2", 4, 20, "Press START the moment you click", "small", DIM), display: "back" },
    { ...text("virt_back3", 4, 32, "Start on Codeforces.", "small", DIM), display: "back" },
    { ...text("virt_back4", 4, 48, "Or just begin: your first", "small", DIM), display: "back" },
    { ...text("virt_back5", 4, 60, "submission starts the clock.", "small", DIM), display: "back" },
  ];
}

const BAR_WIDTH = 40;
const PACE_X = 25;
const MARK_Y = 11;
const MARK_H = 5;

export function frontScreen(
  state: State,
  schedule: Entry[],
  solved: Record<string, number>,
  now: number,
  start: number,
  end: number,
  budgets: Budgets,
  background: string | null,
): Element[] {
  const duration = Math.max(1, end - start);
  const barX = (t: number) => {
    const frac = Math.max(0, Math.min(1, (t - start) / duration));
    return 1 + Math.min(BAR_WIDTH - 1, Math.round(frac * BAR_WIDTH));
  };

  const out: Element[] = [];
  if (background) out.push(image("contest_bg", 0, 0, background, BG_Z));

  out.push(text("solved", 3, 0, `${state.solved}/${state.total}`, "normal", WHITE));
  out.push(text("contest_end", BAR_WIDTH + 4, 11, shortLeft(end - now), "tiny", DIM));

  const current = state.current;
  const overdue = current !== null && current.overrunSeconds > 0;
  if (current === null) out.push(text("pace", PACE_X, 0, "DONE", "small", GREEN));
  // "B 4:12": time left on B. "B+1:30": B is a minute and a half over its time.
  else {
    const s = Math.abs(Math.floor(current.overrunSeconds));
    const t = `${Math.floor(s / 60)}:${pad2(s % 60)}`;
    out.push(text("pace", PACE_X, 0, overdue ? `${current.index}+${t}` : `${current.index} ${t}`, "small", overdue ? RED : GREEN));
  }

  // The fill is how far into the contest we are; its color is the overall pace.
  const elapsed = Math.max(0, Math.min(1, (now - start) / duration));
  out.push(outline("bar_bg", 1, 12, BAR_WIDTH, 3, DIM));
  out.push(rect("bar_fill", 1, 12, Math.max(1, Math.round(elapsed * BAR_WIDTH)), 3, state.paceRatio < 1 ? RED : GREEN));

  let minBudget = Infinity;
  let maxBudget = -Infinity;
  for (const idx in budgets) {
    minBudget = Math.min(minBudget, budgets[idx]!);
    maxBudget = Math.max(maxBudget, budgets[idx]!);
  }
  if (minBudget === Infinity) minBudget = maxBudget = 1;
  const colorOf = (idx: string) => difficultyColor(budgets[idx] ?? minBudget, minBudget, maxBudget);

  // Solve marks where each problem was actually solved; a collision nudges outward to a free pixel.
  const order = Object.keys(solved).sort((a, b) => solved[a]! - solved[b]!);
  const used: Record<number, boolean> = {};
  for (const idx of order) {
    let x = barX(solved[idx]!);
    let step = 1;
    while (used[x]) {
      x = Math.min(BAR_WIDTH, Math.max(1, x + step));
      step = -step + (step > 0 ? 1 : -1);
      if (Math.abs(step) > BAR_WIDTH) break;
    }
    used[x] = true;
    // Above the bar's frame and fill, so each mark is one solid line.
    out.push({ ...rect(`mark_${idx}`, x, MARK_Y, 1, MARK_H, colorOf(idx)), z_index: FG_Z + 1 });
  }

  // Where the current problem is due.
  if (current !== null) out.push({ ...rect("next_deadline", barX(current.deadline), MARK_Y, 1, MARK_H, overdue ? RED : DIM), z_index: FG_Z + 1 });

  // Checklist on the right: a stripe per problem in its difficulty color, a green pixel once solved.
  for (let i = 0; i < schedule.length && i * 2 <= 15; i++) {
    const idx = schedule[i]!.index;
    out.push(rect(`chk_${idx}`, 65, i * 2, 6, 1, colorOf(idx)));
    if (solved[idx] !== undefined) out.push(rect(`chk_done_${idx}`, 71, i * 2, 1, 1, GREEN));
  }
  return out;
}

/** One row per problem on the back: solved time, the running overrun, or the budget. */
export function backScreen(schedule: Entry[], budgets: Budgets, solved: Record<string, number>, state: State, start: number): Element[] {
  const current = state.current;
  const out: Element[] = [];
  for (let i = 0; i < schedule.length && i < 8; i++) {
    const idx = schedule[i]!.index;
    let line: string;
    let color: string;
    if (solved[idx] !== undefined) {
      line = `${idx}  solved at ${mmss(solved[idx]! - start)}`;
      color = GREEN;
    } else if (current !== null && idx === current.index) {
      const over = current.overrunSeconds > 0;
      line = `${idx}  now: ${mmss(Math.abs(current.overrunSeconds))} ${over ? "over" : "left"}`;
      color = over ? RED : WHITE;
    } else {
      line = `${idx}  ${Math.round(budgets[idx]!)} min`;
      color = DIM;
    }
    out.push(text(`row_${idx}`, 2, 2 + i * 10, line, "small", color, "back"));
  }
  return out;
}

export function celebrationScreen(solved: number, total: number, frame: string): Element[] {
  return [image("celebration_bg", 0, 0, frame, BG_Z), text("celebration_count", 50, 3, `${solved}/${total}`, "normal", WHITE)];
}

export type Rank = { rank: number; oldRating: number; newRating: number };

/**
 * After the round: solved count and a status until the rating change lands, then the delta in
 * green or red with the medal or the crying face.
 */
export function endScreen(solved: number, total: number, rank: Rank | null, icon: string | null, status = "wait"): Element[] {
  if (rank === null) {
    return [
      outline("end_border", 1, 0, 70, 16, GOLD),
      text("end_count", 4, 3, `${solved}/${total}`, "normal", WHITE),
      text("end_status", 44, 5, status, "tiny", DIM),
    ];
  }
  const delta = rank.newRating - rank.oldRating;
  const good = delta >= 0;
  const color = good ? GREEN : RED;
  const out = [
    outline("end_border", 1, 0, 70, 16, color),
    text("end_delta", 4, 3, `${good ? "+" : ""}${delta}`, "normal", color),
  ];
  if (icon) out.push(image("end_icon", 50, 0, icon));
  else if (!good) out.push(rect("tear_1", 54, 4, 2, 3, TEAR), rect("tear_2", 59, 7, 2, 3, TEAR));
  return out;
}

/** The back screen after the round: rank and rating. */
export function endBackScreen(rank: Rank | null, contestName: string): Element[] {
  const out = [text("back_title", 2, 2, roundLabel(contestName), "small", WHITE, "back")];
  if (rank) {
    out.push(text("back_rank", 2, 22, `rank ${rank.rank}`, "small", WHITE, "back"));
    out.push(text("back_rating", 2, 42, `${rank.oldRating} -> ${rank.newRating}`, "small", rank.newRating >= rank.oldRating ? GREEN : RED, "back"));
  }
  return out;
}
