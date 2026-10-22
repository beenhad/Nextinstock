import type { RestockTask } from "./types";

/** A task can be armed while the local watcher is stopped. */
export function listingState(task: RestockTask, watching = false): { tone: string; label: string } {
  const states: Partial<Record<RestockTask["status"], { tone: string; label: string }>> = {
    paused: { tone: "is-off", label: "Paused" },
    awaiting_approval: { tone: "is-wait", label: "Waiting for your OK" },
    scheduled: { tone: "is-busy", label: "Restock scheduled" },
    processing: { tone: "is-busy", label: "Restocking now" },
    error: { tone: "is-bad", label: "Check failed" },
    attention: { tone: "is-wait", label: "Needs attention" },
    dry_run_ready: { tone: "is-wait", label: "Test plan ready" },
  };
  if (states[task.status]) return states[task.status]!;
  if (!task.queuedCopies.length) return { tone: "is-off", label: "Queue empty" };
  return watching ? { tone: "is-ok", label: "Watching for a sale" } : { tone: "is-off", label: "Ready · watcher offline" };
}

export function durationLabel(seconds: number): string {
  if (seconds < 60) return `${seconds} sec`;
  if (seconds % 86400 === 0) return `${seconds / 86400} ${seconds === 86400 ? "day" : "days"}`;
  if (seconds % 3600 === 0) return `${seconds / 3600} hr`;
  if (seconds % 60 === 0) return `${seconds / 60} min`;
  return `${Math.floor(seconds / 60)} min ${seconds % 60} sec`;
}

export function validPriceInput(value: string): boolean {
  const text = value.trim();
  return !text || (/^(?:\d{1,6}(?:\.\d{0,2})?|\.\d{1,2})$/.test(text) && Number(text) >= 0.01 && Number(text) <= 999999.99);
}

/** Accept a plain item number or a full ebay.com listing URL without joining unrelated URL digits. */
export function ebayItemId(value: string): string | null {
  const text = value.trim();
  if (/^\d{9,15}$/.test(text)) return text;
  try {
    const url = new URL(text);
    if (!/^https?:$/.test(url.protocol) || !/(^|\.)ebay\.(?:com(?:\.au)?|co\.uk|[a-z]{2})$/i.test(url.hostname)) return null;
    return url.pathname.match(/\/itm\/(?:[^/]+\/)?(\d{9,15})(?:\/|$)/)?.[1] ?? null;
  } catch { return null; }
}
