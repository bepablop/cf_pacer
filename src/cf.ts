// Codeforces API, sized for a 256 KiB heap.
//
// Some answers the app needs are far bigger than the heap: contest.list is ~400 KB and
// contest.standings of a running round is the whole table, megabytes. What the app wants from them
// sits at the very start (open contests come first; the contest and its problems precede the rows),
// so those are read as a stream: the bytes are scanned for "leaf" objects (objects with no object
// inside them), each one is parsed alone, and the download is dropped once the caller has enough.

const API = "https://codeforces.com/api";

/** Codeforces allows one call per 2 s from an address; a margin keeps the bar out of "call limit exceeded". */
const MIN_GAP_MS = 2500;

/** A leaf bigger than this is not one the app reads (contest, problem, rating row are all well under 1 KB). */
const MAX_LEAF = 4096;

export class CFError extends Error {}
export class OfflineError extends Error {}

export type Contest = {
  id: number;
  name: string;
  phase: string;
  /** Unix seconds. */
  start: number;
  duration: number;
};

export type Problem = { index: string; points?: number };

export type Snapshot = { contest: Contest; problems: Problem[] };

export type RatingChange = { rank: number; oldRating: number; newRating: number };

/** Who a submission was made as. */
export type Kind = "contestant" | "virtual" | "other";

export type LastSubmission = { contestId: number; kind: Kind; start: number };

let nextSlot = 0;

/** Wall clock in Unix seconds. The bar keeps its clock in sync over the network. */
export function now(): number {
  return Date.now() / 1000;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function takeSlot(): Promise<void> {
  const t = Date.now();
  const wait = nextSlot - t;
  nextSlot = Math.max(t, nextSlot) + MIN_GAP_MS;
  if (wait > 0) await sleep(wait);
}

function query(params: Record<string, string | number>): string {
  const parts: string[] = [];
  for (const key in params) parts.push(`${key}=${encodeURIComponent(String(params[key]))}`);
  return parts.join("&");
}

async function request(method: string, params: Record<string, string | number>): Promise<Response> {
  await takeSlot();
  try {
    return await fetch(`${API}/${method}?${query(params)}`);
  } catch (err) {
    throw new OfflineError(`${method}: ${err instanceof Error ? err.message : String(err)}`);
  }
}

function failed(body: { status?: string; comment?: string }, method: string): CFError | undefined {
  if (body.status === "FAILED") return new CFError(body.comment || `${method} failed`);
  return undefined;
}

/** A small answer, read whole. */
async function getJson<T>(method: string, params: Record<string, string | number>): Promise<T> {
  const res = await request(method, params);
  let body: { status?: string; comment?: string; result?: T };
  try {
    body = await res.json();
  } catch {
    throw new CFError(`${method}: HTTP ${res.status}`);
  }
  const err = failed(body, method);
  if (err) throw err;
  return body.result as T;
}

/**
 * Feeds every leaf object of the answer to `onLeaf` in order, until it returns true or the answer
 * ends. Non-ASCII bytes become "?": the device fonts are ASCII anyway.
 */
async function streamLeaves(
  method: string,
  params: Record<string, string | number>,
  onLeaf: (leaf: Record<string, unknown>) => boolean,
): Promise<void> {
  const res = await request(method, params);

  let inString = false;
  let escaped = false;
  let capturing = false;
  let cap: number[] = [];
  let done = false;
  let error: CFError | undefined;

  const emit = () => {
    let text = "";
    for (let i = 0; i < cap.length; i += 256) {
      text += String.fromCharCode.apply(null, cap.slice(i, i + 256));
    }
    cap = [];
    let leaf: Record<string, unknown>;
    try {
      leaf = JSON.parse(text);
    } catch {
      return;
    }
    error = failed(leaf, method);
    if (error || onLeaf(leaf)) done = true;
  };

  const feed = (bytes: ArrayLike<number>) => {
    for (let i = 0; i < bytes.length && !done; i++) {
      const b = bytes[i]!;
      if (capturing) {
        if (b < 0x80) cap.push(b);
        else if (b >= 0xc0) cap.push(63); // "?" for the lead byte; continuation bytes are dropped
        if (cap.length > MAX_LEAF) {
          capturing = false;
          cap = [];
        }
      }
      if (inString) {
        if (escaped) escaped = false;
        else if (b === 92) escaped = true;
        else if (b === 34) inString = false;
        continue;
      }
      if (b === 34) {
        inString = true;
      } else if (b === 123) {
        // An object opening inside a captured one means the outer one is not a leaf: start over here.
        capturing = true;
        cap = [123];
      } else if (b === 125 && capturing) {
        capturing = false;
        emit();
      }
    }
  };

  const reader = res.body && typeof res.body.getReader === "function" ? res.body.getReader() : undefined;
  if (reader === undefined) {
    // A runtime without streams: only safe for answers that fit in memory.
    const text = await res.text();
    const codes: number[] = [];
    for (let i = 0; i < text.length; i++) codes.push(text.charCodeAt(i));
    feed(codes);
  } else {
    try {
      while (!done) {
        const { value, done: ended } = await reader.read();
        if (ended || value === undefined) break;
        if (typeof value === "string") {
          const s = value as string;
          const codes: number[] = [];
          for (let i = 0; i < s.length; i++) codes.push(s.charCodeAt(i));
          feed(codes);
        } else {
          feed(value);
        }
      }
    } catch (err) {
      throw new OfflineError(`${method}: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      if (done) {
        try {
          await reader.cancel();
        } catch {
          // The rest of the answer is not needed either way.
        }
      }
    }
  }

  if (error) throw error;
}

function toContest(leaf: Record<string, unknown>): Contest {
  return {
    id: Number(leaf["id"]),
    name: String(leaf["name"] ?? ""),
    phase: String(leaf["phase"] ?? ""),
    start: Number(leaf["startTimeSeconds"] ?? 0),
    duration: Number(leaf["durationSeconds"] ?? 0),
  };
}

/** Not-finished contests (running, upcoming, in testing). They are at the head of the list, newest first. */
export async function openContests(): Promise<Contest[]> {
  const open: Contest[] = [];
  let finishedRun = 0;
  await streamLeaves("contest.list", { gym: "false" }, (leaf) => {
    if (leaf["phase"] === undefined) return false;
    if (leaf["phase"] === "FINISHED") {
      finishedRun++;
      // A few finished ones in a row: the open ones are behind us.
      return finishedRun >= 15;
    }
    finishedRun = 0;
    open.push(toContest(leaf));
    return false;
  });
  return open;
}

/** The contest and its problems from the head of its standings. Fails with "has not started" before the start. */
export async function snapshot(contestId: number): Promise<Snapshot> {
  let contest: Contest | undefined;
  const problems: Problem[] = [];
  await streamLeaves("contest.standings", { contestId }, (leaf) => {
    if (leaf["rejectedAttemptCount"] !== undefined || leaf["handle"] !== undefined) return true; // the rows began
    if (contest === undefined && leaf["phase"] !== undefined) {
      contest = toContest(leaf);
      return false;
    }
    if (typeof leaf["index"] === "string" && leaf["type"] !== undefined) {
      const points = Number(leaf["points"]);
      problems.push({ index: leaf["index"], points: points > 0 ? points : undefined });
    }
    return false;
  });
  if (contest === undefined) throw new CFError(`contest ${contestId}: no data`);
  return { contest, problems };
}

function kindOf(type: unknown): Kind {
  if (type === "CONTESTANT" || type === "OUT_OF_COMPETITION") return "contestant";
  if (type === "VIRTUAL") return "virtual";
  return "other";
}

type Submission = {
  contestId?: number;
  creationTimeSeconds: number;
  verdict?: string;
  problem: { index: string };
  author: { participantType?: string; startTimeSeconds?: number };
};

/** The handle's newest submission, which tells which contest (and as whom) they are in. Throws CFError for an unknown handle. */
export async function lastSubmission(handle: string): Promise<LastSubmission | null> {
  const subs = await getJson<Submission[]>("user.status", { handle, from: 1, count: 1 });
  const sub = subs[0];
  if (!sub || !sub.contestId) return null;
  return {
    contestId: sub.contestId,
    kind: kindOf(sub.author.participantType),
    start: Number(sub.author.startTimeSeconds ?? 0),
  };
}

export type Solved = {
  /** Problem index -> unix seconds of its first accepted submission. */
  times: Record<string, number>;
  /** When this participation started, if a submission said so (virtual runs start whenever the user clicked). */
  start?: number;
};

/** Accepted problems of `handle` in the contest, counting only submissions made as `kind`. */
export async function solved(contestId: number, handle: string, kind: Kind): Promise<Solved> {
  const subs = await getJson<Submission[]>("contest.status", { contestId, handle });
  const times: Record<string, number> = {};
  let start: number | undefined;
  for (let i = 0; i < subs.length; i++) {
    const sub = subs[i]!;
    if (kindOf(sub.author.participantType) !== kind) continue;
    if (sub.author.startTimeSeconds) start = sub.author.startTimeSeconds;
    if (sub.verdict !== "OK") continue;
    const idx = sub.problem.index;
    const t = sub.creationTimeSeconds;
    if (times[idx] === undefined || t < times[idx]!) times[idx] = t;
  }
  return { times, start };
}

/** The handle's rating change for the contest, or null until Codeforces posts it. */
export async function ratingChange(contestId: number, handle: string): Promise<RatingChange | null> {
  let found: RatingChange | null = null;
  await streamLeaves("user.rating", { handle }, (leaf) => {
    if (Number(leaf["contestId"]) !== contestId) return false;
    found = {
      rank: Number(leaf["rank"]),
      oldRating: Number(leaf["oldRating"]),
      newRating: Number(leaf["newRating"]),
    };
    return true;
  });
  return found;
}
