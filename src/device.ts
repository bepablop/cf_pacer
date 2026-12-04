// The bar's own HTTP API, called with plain fetch: the app needs three endpoints, so it does not
// pull busy-lib's whole client into the bundle.

import manifest from "./appmeta/manifest.json";

export const APP = manifest.id;

const BASE = `http://${__BUSY_ADDR__}/api`;

/** One display element as the draw endpoint takes it. */
export type Element = { id: string; type: string; [key: string]: unknown };

let inFlight = 0;

/** Draw requests still unanswered. The bar works through them one at a time, so callers hold frames while this is above zero. */
export function outstanding(): number {
  return inFlight;
}

async function send(method: string, path: string, body: unknown): Promise<void> {
  inFlight++;
  try {
    const res = await fetch(`${BASE}${path}`, {
      method,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!res.ok) throw new Error(`${method} ${path}: HTTP ${res.status}`);
  } finally {
    inFlight--;
  }
}

export function displayDraw(elements: Element[]): Promise<void> {
  return send("POST", "/display/draw", { application_name: APP, priority: 50, elements });
}

export function displayClear(ids: string[]): Promise<void> {
  return send("DELETE", "/display/draw", { application_name: APP, element_ids: ids });
}

/** The values the user stored on the settings screen, or null if they cannot be read or belong to another settings version. */
export async function readSettings(version: number): Promise<Record<string, unknown> | null> {
  try {
    const res = await fetch(`${BASE}/apps/settings?app_id=${encodeURIComponent(APP)}`);
    if (!res.ok) return null;
    const doc = (await res.json()) as { version?: number; values?: Record<string, unknown> };
    if (doc.version !== version || !doc.values) return null;
    return doc.values;
  } catch {
    return null;
  }
}
