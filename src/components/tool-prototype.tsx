"use client";

import Link from "next/link";
import {
  Activity,
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Check,
  CircleCheck,
  Clock3,
  ExternalLink,
  HardDrive,
  LayoutList,
  LoaderCircle,
  BookOpen,
  RefreshCw,
  Search,
  Settings,
  ShieldCheck,
  X,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import type {
  ActivityEvent,
  DiscordAlerts,
  EbayProfile,
  ListingSnapshot,
  QueuedCopy,
  RestockTask,
  RestockPlan,
  SystemStatus,
  WorkerResult,
} from "@/lib/types";
import { mutationFetch } from "@/lib/mutation-fetch";
import { durationLabel, ebayItemId } from "@/lib/tool-state";
import { BrandMark } from "./brand-mark";
import { ToolSupport } from "./tool-support";
import { ListingsHome } from "./listings-home";
import { ReleaseLine } from "./release-line";
import type { DistinctCopy, IdenticalCopies, QueueAction, TaskPatch } from "./tool-actions";

type ToolView = "tasks" | "activity" | "settings" | "support";

/** Animate a state change with the View Transitions API when the browser has it. */
function withTransition(update: () => void, scope: "page" | "data" = "page") {
  const doc = typeof document === "undefined" ? null : document as Document & { startViewTransition?: (callback: () => void) => { ready: Promise<void>; finished: Promise<void> } };
  if (doc?.startViewTransition && !window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
    // Data updates only slide the nodes; the page itself must not fade.
    if (scope === "data") document.documentElement.dataset.vt = "data";
    const transition = doc.startViewTransition(() => flushSync(update));
    // Starting another navigation can skip the animation while its state update still succeeds.
    void transition.ready.catch(() => undefined);
    void transition.finished.catch(() => undefined).finally(() => { delete document.documentElement.dataset.vt; });
  } else update();
}

/** Apply task-level edits (order, prices, settings) locally before the server answers. */
function applyTaskPatch(task: RestockTask, patch: TaskPatch): RestockTask {
  let copies = task.queuedCopies;
  if (patch.order) {
    const byId = new Map(copies.map((copy) => [copy.id, copy]));
    copies = patch.order.map((id) => byId.get(id)).filter((copy): copy is QueuedCopy => Boolean(copy));
  }
  if (patch.prices) {
    const prices = new Map(patch.prices.map((entry) => [entry.copyId, entry.targetPrice === null ? null : Number(entry.targetPrice)]));
    copies = copies.map((copy) => prices.has(copy.id) ? { ...copy, targetPrice: prices.get(copy.id) ?? null } : copy);
  }
  const ordered = copies.map((copy, position) => ({ ...copy, queuePosition: position + 1 }));
  return {
    ...task,
    ...(patch.restockDelaySeconds !== undefined ? { restockDelaySeconds: patch.restockDelaySeconds } : {}),
    ...(patch.priceRule !== undefined ? { priceRule: patch.priceRule } : {}),
    queuedCopies: ordered,
    queuedCopy: ordered[0] ?? null,
  };
}

/** Apply a queue edit locally so the UI responds before the server does. */
function applyQueueAction(task: RestockTask, copyId: string, body: QueueAction): RestockTask {
  const copies = [...task.queuedCopies];
  const index = copies.findIndex((copy) => copy.id === copyId);
  if (index < 0) return task;
  if (body.action === "move") {
    const other = index + (body.direction === "up" ? -1 : 1);
    if (other < 0 || other >= copies.length) return task;
    [copies[index], copies[other]] = [copies[other], copies[index]];
  } else if (body.action === "remove") {
    copies.splice(index, 1);
  } else if (body.action === "price") {
    const value = body.targetPrice.trim() === "" ? null : Number(body.targetPrice);
    copies[index] = { ...copies[index], targetPrice: value === null || Number.isFinite(value) ? value : copies[index].targetPrice };
  } else {
    copies[index] = {
      ...copies[index],
      ...(body.internalReference !== undefined ? { internalReference: body.internalReference.trim() } : {}),
      ...(body.conditionDescription !== undefined ? { conditionDescription: body.conditionDescription.trim() } : {}),
      ...(body.releaseDelaySeconds !== undefined ? { releaseDelaySeconds: body.releaseDelaySeconds } : {}),
      ...(body.needsApproval !== undefined ? { needsApproval: body.needsApproval, ...(body.needsApproval ? {} : {}) } : {}),
      ...(body.grade !== undefined ? { grade: body.grade } : {}),
    };
  }
  const ordered = copies.map((copy, position) => ({ ...copy, queuePosition: position + 1 }));
  return { ...task, queuedCopies: ordered, queuedCopy: ordered[0] ?? null };
}


function EbayBadge() {
  return (
    <span className="tool-ebay-badge" aria-label="eBay">
      <span>e</span><span>b</span><span>a</span><span>y</span>
    </span>
  );
}

function EbayAvatar({ profile }: { profile: EbayProfile | null }) {
  const [imageUrl, setImageUrl] = useState(profile?.avatarUrl ?? null);
  useEffect(() => setImageUrl(profile?.avatarUrl ?? null), [profile?.avatarUrl]);
  return imageUrl
    ? <img className="tool-account-avatar" src={imageUrl} alt="" onError={() => setImageUrl(null)} />
    : <span className="tool-account-avatar tool-account-initials">{profile?.userId?.slice(0, 2).toUpperCase() ?? "NI"}</span>;
}

function money(value: number | null, currency = "USD") {
  if (value === null) return "Price unavailable";
  return new Intl.NumberFormat("en-US", { style: "currency", currency }).format(value);
}

function timeLabel(value: string) {
  const timestamp = new Date(value).getTime();
  const seconds = Math.max(0, Math.round((Date.now() - timestamp) / 1000));
  if (seconds < 60) return "Just now";
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ago`;
  return new Date(value).toLocaleDateString();
}

function ListingImage({
  src,
  alt,
  className = "",
}: {
  src?: string | null;
  alt: string;
  className?: string;
}) {
  if (!src) return <span className={`tool-photo-placeholder ${className}`}>?</span>;
  return <img className={`tool-real-photo ${className}`} src={src} alt={alt} />;
}

export function ToolPrototype() {
  const [view, setView] = useState<ToolView>("tasks");
  const [builderStep, setBuilderStep] = useState(0);
  const [prefillItemId, setPrefillItemId] = useState("");
  const [openTaskId, setOpenTaskId] = useState<string | null>(null);
  const [tasks, setTasks] = useState<RestockTask[]>([]);
  const [events, setEvents] = useState<ActivityEvent[]>([]);
  const [status, setStatus] = useState<SystemStatus | null>(null);
  const [profile, setProfile] = useState<EbayProfile | null>(null);
  const [profileError, setProfileError] = useState("");
  const [profileLoading, setProfileLoading] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busyTaskId, setBusyTaskId] = useState<string | null>(null);
  const [toast, setToast] = useState("");
  const [error, setError] = useState("");
  const [syncError, setSyncError] = useState("");
  const [saving, setSaving] = useState(0);
  const loadSequence = useRef(0);
  const mutationVersion = useRef(0);
  const pendingWrites = useRef(0);
  const taskRequests = useRef(new Map<string, Promise<unknown>>());

  // Preserve user intent when two edits arrive quickly; polling never overwrites an in-flight save.
  async function taskMutation(taskId: string, url: string, init: RequestInit) {
    pendingWrites.current += 1;
    mutationVersion.current += 1;
    setSaving(pendingWrites.current);
    const previous = taskRequests.current.get(taskId) ?? Promise.resolve();
    const next = previous.catch(() => undefined).then(async () => {
      const response = await mutationFetch(url, init);
      const payload = await response.json() as { task?: RestockTask; error?: string };
      if (!response.ok || !payload.task) throw new Error(payload.error || "Could not save the change. Try again.");
      return payload.task;
    });
    taskRequests.current.set(taskId, next);
    try { return await next; }
    finally {
      pendingWrites.current -= 1;
      mutationVersion.current += 1;
      setSaving(pendingWrites.current);
      if (taskRequests.current.get(taskId) === next) taskRequests.current.delete(taskId);
    }
  }

  const reload = useCallback(async () => {
    const sequence = ++loadSequence.current;
    const version = mutationVersion.current;
    const [tasksResponse, eventsResponse, statusResponse] = await Promise.all([
      fetch("/api/tasks", { cache: "no-store" }),
      fetch("/api/activity", { cache: "no-store" }),
      fetch("/api/system/status", { cache: "no-store" }),
    ]);
    const [tasksPayload, eventsPayload, statusPayload] = await Promise.all([
      tasksResponse.json() as Promise<{ tasks?: RestockTask[]; error?: string }>,
      eventsResponse.json() as Promise<{ events?: ActivityEvent[]; error?: string }>,
      statusResponse.json() as Promise<{ status?: SystemStatus; error?: string }>,
    ]);
    if (!tasksResponse.ok) throw new Error(tasksPayload.error || "Could not load tasks");
    if (!eventsResponse.ok) throw new Error(eventsPayload.error || "Could not load activity");
    if (!statusResponse.ok || !statusPayload.status) throw new Error(statusPayload.error || "Could not load service status");
    if (sequence !== loadSequence.current) return;
    setSyncError("");
    const fresh = tasksPayload.tasks ?? [];
    const current = tasksRef.current;
    const editing = ["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement?.tagName ?? "");
    // Never clobber an add that is still on its way to the server.
    if (!editing && !pendingWrites.current && version === mutationVersion.current
        && JSON.stringify(fresh) !== JSON.stringify(current)) {
      if (current.length) withTransition(() => setTasks(fresh), "data"); else setTasks(fresh);
    }
    setEvents(eventsPayload.events ?? []);
    setStatus(statusPayload.status ?? null);
  }, []);

  useEffect(() => {
    reload()
      .catch((caught) => setError(caught instanceof Error ? caught.message : "Could not load Nextinstock"))
      .finally(() => setLoading(false));
    // The Discord "Approve" link opens the listing so the seller can confirm with one tap.
    const params = new URLSearchParams(window.location.search);
    const approveId = params.get("approve");
    if (approveId) setOpenTaskId(approveId);
    const ebayResult = params.get("ebay");
    if (ebayResult) {
      setView("settings");
      if (ebayResult === "connected") showToast("eBay authorization saved. Verifying the connection…");
      else setError(ebayResult === "setup-required" ? "eBay setup is incomplete. Follow the setup guide, then reconnect." : ebayResult === "oauth-invalid" ? "eBay authorization expired or was cancelled. Connect again below." : "eBay authorization failed. Check your setup and reconnect below.");
      params.delete("ebay");
      window.history.replaceState(null, "", `${window.location.pathname}${params.size ? `?${params}` : ""}`);
    }
  }, [reload]);

  useEffect(() => {
    const frame = window.requestAnimationFrame(() => {
      const heading = document.querySelector<HTMLElement>(".tool-workspace h1");
      if (heading) { heading.tabIndex = -1; heading.focus({ preventScroll: true }); }
      window.scrollTo({ top: 0 });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [view, openTaskId, builderStep]);

  // Keep the screen current while it's open: a sale or restock shows up within a few seconds.
  useEffect(() => {
    const timer = window.setInterval(() => {
      if (document.hidden) return;
      void reload().catch(() => setSyncError("Updates are unavailable. The information below may be out of date."));
    }, 4000);
    return () => window.clearInterval(timer);
  }, [reload]);

  useEffect(() => {
    if (!status?.ebayConfigured) {
      setProfile(null);
      setProfileError("");
      setProfileLoading(false);
      return;
    }
    let cancelled = false;
    setProfileLoading(true);
    setProfileError("");
    fetch("/api/ebay/profile", { cache: "no-store" })
      .then(async (response) => {
        const payload = await response.json() as { profile: EbayProfile; error?: string };
        if (!response.ok) throw new Error(payload.error || "Could not verify the eBay connection. Reconnect in Settings.");
        return payload;
      })
      .then((payload) => { if (!cancelled) setProfile(payload.profile); })
      .catch((caught) => { if (!cancelled) { setProfile(null); setProfileError(caught instanceof Error ? caught.message : "Could not verify the eBay connection."); } })
      .finally(() => { if (!cancelled) setProfileLoading(false); });
    return () => { cancelled = true; };
  }, [status?.ebayConfigured, status?.ebayCredentialSource]);

  const toastTimer = useRef<number | undefined>(undefined);
  const tasksRef = useRef(tasks);
  tasksRef.current = tasks;
  const queueSequence = useRef(new Map<string, number>());
  useEffect(() => () => window.clearTimeout(toastTimer.current), []);

  function showToast(message: string) {
    window.clearTimeout(toastTimer.current);
    setToast(message);
    toastTimer.current = window.setTimeout(() => setToast(""), 3200);
  }

  async function checkTask(taskId: string) {
    setBusyTaskId(taskId);
    setError("");
    try {
      let review: RestockPlan | undefined;
      if (status?.liveWritesAuthorized) {
        const preview = await fetch(`/api/tasks/${taskId}/plan`, { cache: "no-store" });
        const body = await preview.json() as { plan?: RestockPlan; error?: string };
        if (!preview.ok || !body.plan) throw new Error(body.error || "Could not preview the live check");
        review = body.plan;
      }
      const response = await fetch(`/api/tasks/${taskId}/check`, { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ allowLive: Boolean(status?.liveWritesAuthorized), planToken: review?.planToken }) });
      const payload = (await response.json()) as { result?: WorkerResult; error?: string };
      if (!response.ok || !payload.result) throw new Error(payload.error || "Task check failed");
      await reload();
      showToast(payload.result.message);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Task check failed");
    } finally {
      setBusyTaskId(null);
    }
  }

  async function updateQueue(taskId: string, copyId: string, body: QueueAction): Promise<boolean> {
    const current = tasksRef.current.find((task) => task.id === taskId);
    if (!current) return false;
    const sequence = (queueSequence.current.get(taskId) ?? 0) + 1;
    queueSequence.current.set(taskId, sequence);
    const nextTask = applyQueueAction(current, copyId, body);
    const commit = () => setTasks((list) => list.map((task) => task.id === taskId ? nextTask : task));
    if (body.action === "move" || body.action === "remove") withTransition(commit, "data");
    else commit();
    setError("");
    try {
      const url = `/api/tasks/${taskId}/copies/${copyId}`;
      const updated = await taskMutation(taskId, url, body.action === "remove"
        ? { method: "DELETE" }
        : { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      if (queueSequence.current.get(taskId) === sequence) {
        setTasks((list) => list.map((task) => task.id === taskId ? updated : task));
      }
      if (body.action === "remove") showToast("Copy removed from the queue");
      return true;
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not update the queue");
      await reload().catch(() => undefined);
      return false;
    }
  }

  async function patchTask(taskId: string, patch: TaskPatch): Promise<boolean> {
    const current = tasksRef.current.find((task) => task.id === taskId);
    if (!current) return false;
    const sequence = (queueSequence.current.get(taskId) ?? 0) + 1;
    queueSequence.current.set(taskId, sequence);
    const nextTask = applyTaskPatch(current, patch);
    const commit = () => setTasks((list) => list.map((task) => task.id === taskId ? nextTask : task));
    if (patch.order && !patch.fromDrag) withTransition(commit, "data"); else commit();
    setError("");
    try {
      const updated = await taskMutation(taskId, `/api/tasks/${taskId}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...patch, fromDrag: undefined }) });
      if (queueSequence.current.get(taskId) === sequence) {
        setTasks((list) => list.map((task) => task.id === taskId ? updated : task));
      }
      if (patch.prices) showToast(`Repriced ${patch.prices.length} queued ${patch.prices.length === 1 ? "copy" : "copies"}`);
      return true;
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not save the change");
      await reload().catch(() => undefined);
      return false;
    }
  }

  async function addIdentical(taskId: string, copies: IdenticalCopies): Promise<RestockTask | null> {
    setError("");
    const current = tasksRef.current.find((task) => task.id === taskId);
    if (!current) return null;
    // Show the new copies immediately; the server's answer replaces these placeholders.
    const stamp = Date.now();
    const placeholders: QueuedCopy[] = Array.from({ length: copies.count }, (_, index) => ({
      id: `pending-${stamp}-${index}`, taskId, queuePosition: 0, internalReference: `${copies.reference}…`,
      targetPrice: copies.prices[index] ?? null, conditionId: null, conditionName: null, conditionDescription: "",
      releaseDelaySeconds: copies.releaseDelaySeconds ?? null, needsApproval: Boolean(copies.needsApproval), grade: null,
      status: "queued", photos: [], createdAt: new Date().toISOString(),
    }));
    const anchorIndex = copies.afterCopyId ? current.queuedCopies.findIndex((copy) => copy.id === copies.afterCopyId) : -1;
    const at = anchorIndex >= 0 ? anchorIndex + 1 : current.queuedCopies.length;
    const optimistic = [...current.queuedCopies.slice(0, at), ...placeholders, ...current.queuedCopies.slice(at)];
    setTasks((list) => list.map((task) => task.id === taskId ? { ...task, queuedCopies: optimistic, queuedCopy: optimistic[0] ?? null } : task));
    const sequence = (queueSequence.current.get(taskId) ?? 0) + 1;
    queueSequence.current.set(taskId, sequence);
    try {
      const form = new FormData();
      form.set("internalReference", copies.reference);
      form.set("count", String(copies.count));
      form.set("startIndex", String(current.queuedCopies.filter((copy) => copy.photos.length === 0).length + 1));
      form.set("prices", JSON.stringify(copies.prices.map((price) => price === null ? null : price.toFixed(2))));
      if (copies.releaseDelaySeconds !== undefined && copies.releaseDelaySeconds !== null) form.set("releaseDelaySeconds", String(copies.releaseDelaySeconds));
      if (copies.needsApproval) form.set("needsApproval", "true");
      if (copies.afterCopyId) form.set("afterCopyId", copies.afterCopyId);
      const task = await taskMutation(taskId, `/api/tasks/${taskId}/copies`, { method: "POST", body: form });
      if (queueSequence.current.get(taskId) === sequence) setTasks((list) => list.map((entry) => entry.id === taskId ? task : entry));
      return task;
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not add copies");
      await reload().catch(() => undefined);
      return null;
    }
  }

  async function addDistinct(taskId: string, copy: DistinctCopy): Promise<RestockTask | null> {
    setError("");
    try {
      const form = new FormData();
      form.set("internalReference", copy.reference);
      form.set("conditionDescription", copy.note);
      form.set("targetPrice", copy.price.trim());
      if (copy.grade) form.set("grade", copy.grade);
      if (copy.releaseDelaySeconds !== undefined && copy.releaseDelaySeconds !== null) form.set("releaseDelaySeconds", String(copy.releaseDelaySeconds));
      if (copy.needsApproval) form.set("needsApproval", "true");
      copy.files.forEach((file) => form.append("photos", file));
      const updated = await taskMutation(taskId, `/api/tasks/${taskId}/copies`, { method: "POST", body: form });
      flushSync(() => setTasks((list) => list.map((task) => task.id === taskId ? updated : task)));
      showToast("Added to the line");
      return updated;
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not add the copy");
      return null;
    }
  }

  async function approve(taskId: string): Promise<boolean> {
    setError("");
    try {
      const review = tasksRef.current.find((task) => task.id === taskId)?.pendingApproval;
      if (!review) throw new Error("Check this listing and review the next copy before approving");
      const response = await mutationFetch(`/api/tasks/${taskId}/approve`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(review) });
      const payload = await response.json() as { error?: string };
      if (!response.ok) throw new Error(payload.error || "Could not approve");
      await reload();
      showToast(status?.worker?.healthy ? "Approval saved. The watcher will check this copy next." : "Approval saved. Start the watcher to continue.");
      if (window.location.search.includes("approve=")) window.history.replaceState(null, "", "/tool");
      return true;
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not approve");
      await reload().catch(() => undefined);
      return false;
    }
  }

  async function togglePaused(taskId: string): Promise<boolean> {
    const current = tasksRef.current.find((task) => task.id === taskId);
    if (!current) return false;
    setBusyTaskId(taskId);
    setError("");
    try {
      const action = current.status === "paused" ? "resume" : "pause";
      const updated = await taskMutation(taskId, `/api/tasks/${taskId}/${action}`, { method: "POST" });
      setTasks((list) => list.map((task) => task.id === taskId ? updated : task));
      showToast(action === "pause" ? "Listing paused. Queued copies are saved." : status?.worker?.healthy ? "Listing resumed. Watching for a sale." : "Listing resumed. Start the watcher to monitor it.");
      return true;
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not change monitoring");
      await reload().catch(() => undefined);
      return false;
    } finally { setBusyTaskId(null); }
  }

  function openTask(taskId: string | null) {
    withTransition(() => { setOpenTaskId(taskId); setError(""); });
  }

  function openView(nextView: ToolView) {
    withTransition(() => {
      setView(nextView);
      setBuilderStep(0);
      
      setOpenTaskId(null);
      setError("");
    });
    if (nextView === "activity" || nextView === "tasks") void reload().catch(() => undefined);
  }

  function openBuilder(task: RestockTask | null, step: number, itemId = "") {
    withTransition(() => { setPrefillItemId(itemId); setBuilderStep(step); });
  }

  async function taskCreated(task: RestockTask) {
    setTasks((list) => list.some((entry) => entry.id === task.id) ? list.map((entry) => entry.id === task.id ? task : entry) : [task, ...list]);
    await reload().catch(() => undefined);
    withTransition(() => {
      setBuilderStep(0);
      
      setView("tasks");
      setOpenTaskId(task.id);
    });
  }

  const openTaskData = openTaskId ? tasks.find((task) => task.id === openTaskId) ?? null : null;

  return (
    <div className="tool-shell">
      <aside className="tool-sidebar">
        <Link href="/" className="tool-brand-link"><BrandMark /></Link>
        <nav aria-label="Tool navigation">
          <button className={view === "tasks" ? "active" : ""} title="Listings" aria-current={view === "tasks" ? "page" : undefined} type="button" onClick={() => openView("tasks")}>
            <LayoutList size={17} /> Listings
          </button>
          <button className={view === "activity" ? "active" : ""} title="Activity" aria-current={view === "activity" ? "page" : undefined} type="button" onClick={() => openView("activity")}>
            <Activity size={17} /> Activity
          </button>
          <button className={view === "settings" ? "active" : ""} title="Settings" aria-current={view === "settings" ? "page" : undefined} type="button" onClick={() => openView("settings")}>
            <Settings size={17} /> Settings
          </button>
          <button className={view === "support" ? "active" : ""} title="Support & docs" aria-label="Support & docs" aria-current={view === "support" ? "page" : undefined} type="button" onClick={() => openView("support")}>
            <BookOpen size={17} /><span className="tool-nav-full">Support &amp; docs</span><span className="tool-nav-short" aria-hidden="true">Help</span>
          </button>
        </nav>
        <div className="tool-account-card">
          <EbayAvatar profile={profile} />
          <span>
            <strong>{profile?.userId ?? (profileLoading ? "Checking account…" : status?.ebayConfigured ? "Check connection" : "Connect your eBay")}</strong>
            <small>
              {profile ? <><Check size={11} /> Connection verified</> : "Open Settings to get ready"}
            </small>
          </span>
        </div>
      </aside>

      <div className="tool-main">
        <header className="tool-topbar">
          <div className="tool-mobile-brand"><BrandMark /></div>
          <div className="tool-top-actions">
            <span className={`tool-save-state ${saving ? "is-saving" : ""}`} role="status">{saving ? <><LoaderCircle size={13} className="spin" /> Saving…</> : error || syncError ? <><AlertTriangle size={13} /> Needs attention</> : loading ? "Loading…" : <><Check size={13} /> Saved locally</>}</span>
            {status?.worker && <button type="button" className={`tool-sync-status tool-worker-status ${status.worker.healthy ? "" : "is-off"}`} onClick={() => openView("settings")}>
              <span aria-hidden="true" /> {status.worker.running ? status.worker.healthy ? "Watcher running" : "Watcher needs attention" : "Watcher offline"}
            </button>}
            <span className={`tool-sync-status tool-mode-status ${!status?.liveWritesAuthorized ? "is-dry-run" : ""}`}>
              <span aria-hidden="true" /> {loading ? "Loading…" : status?.liveWritesAuthorized ? "Live mode" : status?.writeMode === "live" ? "Live writes blocked" : "Test mode"}
            </span>
            <button className="tool-avatar" type="button" aria-label={`Open settings${profile ? ` for ${profile.userId}` : ""}`} onClick={() => openView("settings")}><EbayAvatar profile={profile} /></button>
          </div>
        </header>

        <main className="tool-workspace">
          {(error || syncError) && <div className="tool-error-banner" role="alert"><AlertTriangle size={18} aria-hidden="true" /><span>{error || syncError}</span><button type="button" className="rl-quiet" onClick={() => void reload().then(() => setError("")).catch((caught) => setError(caught instanceof Error ? caught.message : "Could not refresh. Try again."))}>Refresh</button></div>}
          {!loading && status && view !== "settings" && <ReadinessNotice status={status} connectionError={profileError} onSettings={() => openView("settings")} />}
          {!loading && openTaskId && !openTaskData && view === "tasks" && !builderStep && <div className="tool-error-banner" role="alert"><AlertTriangle size={18} aria-hidden="true" /><span>This listing isn&apos;t in this local queue. Check that you opened the right installation.</span><button type="button" className="rl-quiet" onClick={() => openTask(null)}>Back to listings</button></div>}
          {builderStep > 0 ? (
            <TaskBuilder
              key={prefillItemId || "new"}
              status={status}
              prefillItemId={prefillItemId}
              onSettings={() => openView("settings")}
              onClose={() => openBuilder(null, 0)}
              onCreated={taskCreated}
            />
          ) : view === "tasks" && openTaskData ? (
            <ReleaseLine
              key={openTaskData.id}
              task={openTaskData}
              busy={busyTaskId === openTaskData.id}
              saving={saving > 0}
              status={status}
              onActivity={() => openView("activity")}
              actions={{
                onBack: () => openTask(null),
                onCheck: () => void checkTask(openTaskData.id),
                onApprove: () => approve(openTaskData.id),
                onTogglePaused: () => togglePaused(openTaskData.id),
                onQueueAction: (copyId, body) => updateQueue(openTaskData.id, copyId, body),
                onPatch: (patch) => patchTask(openTaskData.id, patch),
                onAddIdentical: (copies) => addIdentical(openTaskData.id, copies),
                onAddDistinct: (copy) => addDistinct(openTaskData.id, copy),
              }}
            />
          ) : view === "tasks" ? (
            <ListingsHome tasks={tasks} watching={Boolean(status?.worker?.healthy) && !syncError} loading={loading} onOpen={(task) => openTask(task.id)} onNew={() => openBuilder(null, 1)} />
          ) : view === "activity" ? (
            <ActivityView events={events} tasks={tasks} onOpen={(taskId) => withTransition(() => { setView("tasks"); setBuilderStep(0); setOpenTaskId(taskId); setError(""); })} />
          ) : view === "support" ? (
            <ToolSupport status={status} onNewTask={() => openBuilder(null, 1)} onSettings={() => openView("settings")} />
          ) : (
            <SettingsView status={status} profile={profile} profileError={profileError} profileLoading={profileLoading} onSaved={reload} />
          )}
        </main>
      </div>

      {toast && <div className="tool-toast" role="status" key={toast}><CircleCheck size={17} /><span>{toast}</span></div>}
    </div>
  );
}

function ReadinessNotice({ status, connectionError, onSettings }: { status: SystemStatus; connectionError: string; onSettings: () => void }) {
  const issue = !status.ebayConfigured
    ? { title: "Connect eBay to get started", detail: "Your release lines stay here. Connect your seller account before looking up or checking listings." }
    : connectionError ? { title: "Your eBay connection needs attention", detail: "The account check failed. Review the connection in Settings before relying on restocks." }
    : !status.worker?.running ? { title: "The watcher is offline", detail: "Your queues are saved. Automatic sale checks resume when the local watcher is running." }
    : !status.worker.healthy ? { title: "The watcher needs attention", detail: "A recent check failed. Open Settings for its latest result." }
    : status.writeMode === "live" && !status.liveWritesAuthorized ? { title: "Live restocks are blocked", detail: status.liveWritesBlocker ?? "Review the write permissions in Settings." }
    : null;
  if (!issue) return null;
  return <aside className="tool-readiness"><AlertTriangle size={18} aria-hidden="true" /><div><strong>{issue.title}</strong><p>{issue.detail}</p></div><button type="button" className="rl-quiet" onClick={onSettings}>Open Settings <ArrowRight size={14} aria-hidden="true" /></button></aside>;
}

function TaskBuilder({
  status,
  prefillItemId = "",
  onClose,
  onCreated,
  onSettings,
}: {
  status: SystemStatus | null;
  prefillItemId?: string;
  onClose: () => void;
  onCreated: (task: RestockTask) => Promise<void>;
  onSettings: () => void;
}) {
  const [itemId, setItemId] = useState(prefillItemId || status?.defaultItemId || "");
  const [listing, setListing] = useState<ListingSnapshot | null>(null);
  const [variationKey, setVariationKey] = useState<string | null>(null);
  const [loadingListing, setLoadingListing] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [builderError, setBuilderError] = useState("");

  const syncListing = useCallback(async () => {
    const normalized = ebayItemId(itemId);
    if (!normalized) { setBuilderError("Enter a 9–15 digit eBay item number or paste the listing URL."); return; }
    setItemId(normalized);
    setLoadingListing(true);
    setBuilderError("");
    try {
      const response = await fetch(`/api/ebay/listings?itemId=${encodeURIComponent(normalized)}`, { cache: "no-store" });
      const payload = (await response.json()) as { listing?: ListingSnapshot; error?: string };
      if (!response.ok || !payload.listing) throw new Error(payload.error || "Couldn't find that listing");
      setListing(payload.listing);
      setVariationKey(null);
    } catch (caught) {
      setBuilderError(caught instanceof Error ? caught.message : "Couldn't find that listing");
    } finally {
      setLoadingListing(false);
    }
  }, [itemId]);

  useEffect(() => {
    if (itemId) void syncListing();
  }, []); // Look the prefilled listing up once when this opens.

  async function start() {
    setBuilderError("");
    if (!listing || !listing.supported) {
      setBuilderError(listing?.unsupportedReasons.join(". ") || "Look up a listing first");
      return;
    }
    if (listing.variations.length && !variationKey) {
      setBuilderError("Choose which option this is for");
      return;
    }
    setSubmitting(true);
    try {
      const form = new FormData();
      form.set("itemId", listing.itemId);
      form.set("startEmpty", "true");
      if (variationKey) form.set("variationKey", variationKey);
      const response = await mutationFetch("/api/tasks", { method: "POST", body: form });
      const payload = (await response.json()) as { task?: RestockTask; error?: string };
      if (!response.ok || !payload.task) throw new Error(payload.error || "Couldn't add the listing");
      await onCreated(payload.task);
    } catch (caught) {
      setBuilderError(caught instanceof Error ? caught.message : "Couldn't add the listing");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="builder-shell">
      <div className="builder-heading">
        <div>
          <button type="button" onClick={onClose}><ArrowLeft size={16} /> Listings</button>
          <h1>Add a listing</h1>
          <p>Pick the eBay listing you have more than one of. You&apos;ll line up the copies next.</p>
        </div>
        <button className="builder-close" type="button" onClick={onClose} aria-label="Close"><X size={18} /></button>
      </div>
      <div className="builder-card">
        {!status?.ebayConfigured && <div className="builder-setup"><strong>Connect your seller account first.</strong><p>Once connected, paste an item number or listing link below.</p><button type="button" className="rl-quiet" onClick={onSettings}>Set up eBay <ArrowRight size={14} /></button></div>}
        {builderError && <div className="builder-error" role="alert"><AlertTriangle size={15} /> {builderError}</div>}
        <BuilderListing
          itemId={itemId}
          listing={listing}
          loading={loadingListing}
          disabled={!status?.ebayConfigured || submitting}
          onItemId={(value) => { setItemId(value); setListing(null); setVariationKey(null); }}
          onSync={syncListing}
          variationKey={variationKey}
          onVariationKey={setVariationKey}
        />
        <div className="builder-actions">
          <button className="builder-secondary" type="button" onClick={onClose}>Cancel</button>
          <button className="tool-primary-button" type="button" onClick={() => void start()} disabled={loadingListing || submitting || !listing?.supported || Boolean(listing.variations.length && !variationKey)}>
            {submitting ? <LoaderCircle className="spin" size={15} /> : null} Line up copies <ArrowRight size={15} />
          </button>
        </div>
      </div>
    </div>
  );
}

function BuilderListing({
  itemId,
  listing,
  loading,
  disabled,
  onItemId,
  onSync,
  variationKey,
  onVariationKey,
}: {
  itemId: string;
  listing: ListingSnapshot | null;
  loading: boolean;
  disabled: boolean;
  onItemId: (value: string) => void;
  onSync: () => void;
  variationKey: string | null;
  onVariationKey: (key: string) => void;
}) {
  return (
    <div className="builder-content">
      <h2>Which listing are you restocking?</h2>
      <p>Paste the item number or listing link. For variations, choose the exact option to watch.</p>
      <form className="builder-search builder-live-search" onSubmit={(event) => { event.preventDefault(); if (!loading && !disabled) onSync(); }}>
        <Search size={16} />
        <input value={itemId} disabled={loading || disabled} onChange={(event) => onItemId(event.target.value)} aria-label="eBay item number or listing URL" placeholder="Item number or ebay.com/itm/…" autoComplete="off" />
        <button type="submit" disabled={loading || disabled || !itemId.trim()}>
          {loading ? <LoaderCircle className="spin" size={15} /> : <Search size={15} />} {loading ? "Looking up…" : "Find listing"}
        </button>
      </form>
      {listing && (
        <div className={`builder-listing-selected ${listing.supported ? "" : "is-unsupported"}`}>
          <span className="builder-radio"><span /></span>
          <ListingImage src={listing.imageUrls[0]} alt={listing.title} />
          <div>
            <strong>{listing.title}</strong>
            <span>
              Item {listing.itemId} · {listing.conditionName} · {listing.quantityAvailable} available · {listing.quantitySold} sold
            </span>
          </div>
          <strong>{money(listing.price, listing.currency)}</strong>
          <span className="builder-live-pill">{listing.listingStatus === "Active" ? listing.quantityAvailable ? "Live" : "At zero" : listing.listingStatus}</span>
        </div>
      )}
      {listing && listing.variations.length > 0 && (
        <VariationPicker listing={listing} selectedKey={variationKey} onSelect={onVariationKey} />
      )}
      {listing?.supported && listing.quantityAvailable === 0 && (
        <div className="builder-zero-note">
          <ShieldCheck size={16} />
          This active listing is at zero. In live mode, the worker schedules a short hold before restocking on a later check.
        </div>
      )}
      {listing && !listing.supported && (
        <div className="builder-support-list">
          {listing.unsupportedReasons.map((reason) => <span key={reason}><X size={13} /> {reason}</span>)}
        </div>
      )}
    </div>
  );
}

function VariationPicker({ listing, selectedKey, onSelect }: {
  listing: ListingSnapshot;
  selectedKey: string | null;
  onSelect: (key: string) => void;
}) {
  const storageKey = `nextinstock:visible-variations:${listing.itemId}`;
  const [visibleKeys, setVisibleKeys] = useState<string[]>(() => listing.variations.slice(0, 6).map((variation) => variation.key));
  const [showAll, setShowAll] = useState(false);
  const [query, setQuery] = useState("");
  useEffect(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(storageKey) ?? "null");
      if (Array.isArray(saved)) {
        const valid = saved.filter((key): key is string => typeof key === "string" && listing.variations.some((variation) => variation.key === key));
        if (valid.length) setVisibleKeys(valid);
      }
    } catch { /* Ignore invalid local display preferences. */ }
  }, [storageKey, listing.variations]);
  const matching = listing.variations.filter((variation) =>
    variation.label.toLowerCase().includes(query.trim().toLowerCase()),
  );
  const rows = showAll || query.trim()
    ? matching
    : matching.filter((variation) => visibleKeys.includes(variation.key) || variation.key === selectedKey);

  function toggleVisible(key: string) {
    const next = visibleKeys.includes(key)
      ? visibleKeys.filter((current) => current !== key)
      : [...visibleKeys, key];
    setVisibleKeys(next);
    localStorage.setItem(storageKey, JSON.stringify(next));
  }

  return (
    <section className="builder-variations" aria-label="Listing variations">
      <div className="builder-variations-heading">
        <div><strong>Variations</strong><span>{listing.variations.length} on eBay · choose one restock target</span></div>
        <button type="button" onClick={() => setShowAll((current) => !current)}>
          {showAll ? "Show visible only" : `Show all ${listing.variations.length}`}
        </button>
      </div>
      <label className="builder-variation-search"><Search size={14} /><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Find a variation" aria-label="Find a variation" /></label>
      <div className="builder-variation-list">
        {rows.map((variation) => (
          <div className={`builder-variation-row ${selectedKey === variation.key ? "is-selected" : ""}`} key={variation.key}>
            <input type="radio" name="restockVariation" checked={selectedKey === variation.key} onChange={() => onSelect(variation.key)} aria-label={`Restock ${variation.label}`} />
            <ListingImage src={variation.imageUrls[0]} alt={variation.label} />
            <span><strong>{variation.label}</strong><small>{variation.quantityAvailable} available · {variation.quantitySold} sold · {money(variation.price, variation.currency)}{listing.variationPictureAxis && !variation.hasSpecificPhotos ? " · no dedicated photo" : ""}</small></span>
            <label><input type="checkbox" checked={visibleKeys.includes(variation.key)} onChange={() => toggleVisible(variation.key)} /> Visible</label>
          </div>
        ))}
        {rows.length === 0 && <p>No matching variations. Show all or change the search.</p>}
      </div>
      <small>Visible controls this list only. The radio chooses the variation this task monitors.</small>
    </section>
  );
}

function ActivityView({ events, tasks, onOpen }: { events: ActivityEvent[]; tasks: RestockTask[]; onOpen: (taskId: string) => void }) {
  const [filter, setFilter] = useState("all");
  const visible = events.filter((event) => filter === "all" || (filter === "attention" ? ["error", "warning"].includes(event.level) : event.level === "success"));
  return (
    <>
      <div className="tool-page-heading">
        <div><h1>Activity</h1><p>The latest {events.length ? `${events.length} ` : ""}task changes, checks, and eBay handoffs.</p></div>
      </div>
      <div className="activity-filters" role="group" aria-label="Filter activity">
        {[{ value: "all", label: "All activity" }, { value: "attention", label: "Needs attention" }, { value: "success", label: "Successful" }].map((option) => <button type="button" key={option.value} aria-pressed={filter === option.value} onClick={() => setFilter(option.value)}>{option.label}</button>)}
      </div>
      <div className="activity-card">
        {visible.length === 0 ? (
          <div className="tool-empty-state"><Clock3 size={24} aria-hidden="true" /><strong>{events.length ? "Nothing in this view" : "No activity yet"}</strong><span>{events.length ? "Choose All activity to see your other updates." : "Listing setup, checks and handoffs will appear here."}</span></div>
        ) : visible.map((event) => (
          <article key={event.id}>
            <span className={`activity-icon level-${event.level}`} aria-label={event.level}>{event.level === "error" || event.level === "warning" ? <AlertTriangle size={17} /> : event.level === "success" ? <Check size={17} /> : <Clock3 size={17} />}</span>
            <div><strong>{event.message}</strong><p>{tasks.some((task) => task.id === event.taskId) ? <button type="button" className="activity-task" onClick={() => onOpen(event.taskId!)}>{tasks.find((task) => task.id === event.taskId)!.listing.title} <ArrowRight size={12} aria-hidden="true" /></button> : event.type.replaceAll("_", " ")}</p><time dateTime={event.createdAt} title={new Date(event.createdAt).toLocaleString()}>{timeLabel(event.createdAt)}</time></div>
          </article>
        ))}
      </div>
    </>
  );
}

const ALERT_OPTIONS: Array<{ key: keyof DiscordAlerts; label: string; detail: string }> = [
  { key: "sales", label: "Sales", detail: "Something sold and the next copy is lined up." },
  { key: "restocks", label: "Restocks", detail: "The next copy went up on eBay." },
  { key: "needsYou", label: "Needs you", detail: "Waiting for your OK, out of copies, or something failed." },
];

function SettingsView({ status, profile, profileError, profileLoading, onSaved }: { status: SystemStatus | null; profile: EbayProfile | null; profileError: string; profileLoading: boolean; onSaved: () => Promise<void> }) {
  const [webhookUrl, setWebhookUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [noticeFailed, setNoticeFailed] = useState(false);
  const watcher = status?.worker;
  const lastWorker = watcher?.instances.filter((worker) => worker.mode === "continuous").sort((a, b) => b.heartbeatAt.localeCompare(a.heartbeatAt))[0];

  async function saveAlerts(alerts: Partial<DiscordAlerts>) {
    setBusy(true);
    setNotice("");
    setNoticeFailed(false);
    try {
      const response = await fetch("/api/integrations/discord", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "alerts", alerts }) });
      if (!response.ok) throw new Error("Could not save alert settings.");
      await onSaved();
      setNotice("Alert preferences saved.");
    } catch (error) {
      setNoticeFailed(true);
      setNotice(error instanceof Error ? error.message : "Could not save alert settings.");
    } finally {
      setBusy(false);
    }
  }

  async function discordAction(action: "connect" | "disconnect" | "test" | "preview") {
    setBusy(true);
    setNotice("");
    setNoticeFailed(false);
    try {
      const response = await fetch("/api/integrations/discord", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, ...(action === "connect" ? { webhookUrl } : {}) }),
      });
      const payload = await response.json() as { error?: string; warning?: string };
      if (!response.ok) throw new Error(payload.error ?? "Discord setup failed.");
      if (action === "connect") setWebhookUrl("");
      setNotice(payload.warning ?? { connect: "Webhook and avatar saved.", disconnect: "Discord alerts disconnected.", test: "Connection test sent to Discord.", preview: "Every alert type sent as a preview, using one of your listings." }[action]);
      if (action === "connect" || action === "disconnect") await onSaved();
    } catch (error) {
      setNoticeFailed(true);
      setNotice(error instanceof Error ? error.message : "Discord setup failed.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <div className="tool-page-heading">
        <div><h1>Settings</h1><p>How Next connects to eBay and when it&apos;s allowed to make changes.</p></div>
      </div>
      <div className="settings-card">
        <div>
          <EbayBadge />
          <span>
            <strong>{profile ? `Connected as ${profile.userId}` : profileLoading ? "Checking your eBay account…" : profileError ? "Connection needs attention" : "Connect your eBay account"}</strong>
            <small>{profile ? "Seller account verified. Listing update permissions are shown below." : profileError || "Connect your seller account so Next can look up your listings."}</small>
          </span>
          {status?.ebayOAuthConfigured ? <a className="settings-action" href="/api/ebay/auth/start">{profile ? "Review permissions" : "Connect eBay"} <ExternalLink size={13} /></a> : <a className="settings-action" href="/docs#ebay">Setup guide <ExternalLink size={13} /></a>}
        </div>
        <div>
          <ShieldCheck size={21} />
          <span>
            <strong>{status?.liveWritesAuthorized ? "Live restocks enabled" : status?.writeMode === "live" ? "Live restocks blocked" : "Test mode"}</strong>
            <small>{status?.liveWritesAuthorized
              ? "Restocks change your listings on eBay."
              : status?.writeMode === "live"
                ? status.liveWritesBlocker ?? "Live mode is on but not ready yet."
                : "Checks prepare a restock plan. Your eBay listings stay unchanged."}</small>
          </span>
          <span className={`settings-on ${status?.liveWritesAuthorized ? "" : "is-warning"}`}>{status?.liveWritesAuthorized ? "Live" : status?.writeMode === "live" ? "Blocked" : "Test"}</span>
        </div>
        <div>
          <Clock3 size={21} />
          <span><strong>{watcher?.running ? watcher.healthy ? "Watcher running" : "Watcher needs attention" : "Watcher offline"}</strong><small>{watcher?.running ? `Checks every ${durationLabel(status?.pollSeconds ?? 30)}. Default restock hold: ${durationLabel(status?.restockDelaySeconds ?? 60)}.` : "Your queues are saved. Start the local app and watcher to check for sales automatically."}</small>{lastWorker?.lastError && <small className="settings-worker-error">{lastWorker.lastError}</small>}</span>
          <span className={`settings-on ${watcher?.healthy ? "" : "is-off"}`}>{watcher?.healthy ? "Running" : watcher?.running ? "Check" : "Offline"}</span>
        </div>
        <div>
          <HardDrive size={21} />
          <span><strong>Local storage</strong><small>Queues, photos and activity are saved on this computer. Back up the data folder before moving or updating the app.</small></span>
          <span className="settings-on">{status?.persistentStorage ? "Saved" : "Temporary"}</span>
        </div>
      </div>
      <details className="settings-runtime">
        <summary>Local setup &amp; storage details</summary>
        <div><p>Run the app and continuous watcher together from the project folder:</p><code>npm run start:local</code><p>Checks run every {durationLabel(status?.pollSeconds ?? 30)} while the watcher is open. Default restock hold: {durationLabel(status?.restockDelaySeconds ?? 60)}. Each copy can override it.</p><p>To enable live restocks, grant Nextinstock listing update permissions, set <code>NEXTINSTOCK_EBAY_WRITE_MODE=live</code> in <code>.env.local</code>, and restart. Review your queue before doing this.</p><p>Back up the whole data folder, including the ledger and photos: <code>{status?.dataPath ?? status?.storagePath ?? "Loading…"}</code></p><a href="/docs">Open the setup guide <ExternalLink size={13} /></a></div>
      </details>
      <section className="settings-discord" aria-labelledby="discord-heading">
        <header>
          <span><strong id="discord-heading">Discord</strong><small>Get a message when something sells, restocks, or needs your OK.</small></span>
          <span className={`settings-on ${status?.discordConnected ? "" : "is-off"}`}>{status?.discordConnected ? "Connected" : "Not set up"}</span>
        </header>
        {!status?.discordConnected && <ol className="settings-discord-steps">
          <li>In Discord, open Server Settings → Integrations → Webhooks and make a webhook for a channel. <a href="https://discord.new/GavFccHpQgcW" target="_blank" rel="noreferrer">Server template</a> if you want a fresh one.</li>
          <li>Copy its URL and paste it here. It stays on this computer.</li>
        </ol>}
        <div className="settings-discord-input">
          <input id="discord-webhook-url" aria-label="Discord webhook URL" type="password" autoComplete="off" spellCheck={false} value={webhookUrl} onChange={(event) => setWebhookUrl(event.target.value)} placeholder={status?.discordConnected ? "Connected · paste a new URL to replace it" : "https://discord.com/api/webhooks/…"} />
          <button type="button" disabled={busy || !webhookUrl.trim()} onClick={() => void discordAction("connect")}>{status?.discordConnected ? "Replace" : "Connect"}</button>
        </div>
        <fieldset className="settings-alerts" disabled={!status?.discordConnected || busy}>
          <legend>Send me</legend>
          {ALERT_OPTIONS.map((option) => (
            <label key={option.key}>
              <input type="checkbox" checked={status?.discordAlerts?.[option.key] ?? true} onChange={(event) => void saveAlerts({ [option.key]: event.target.checked })} />
              <span><strong>{option.label}</strong><small>{option.detail}</small></span>
            </label>
          ))}
        </fieldset>
        <p className="settings-discord-hint">
          Copies set to <b>When I say so</b> wait after a sale. The Discord message has a link that opens this listing so you can put the next one up. It points to <code>{status?.publicUrl ?? "http://127.0.0.1:3000"}</code>, so it only opens on this computer unless you set <code>NEXTINSTOCK_PUBLIC_URL</code>.
        </p>
        {status?.discordConnected && <div className="settings-discord-actions">
          <button type="button" disabled={busy} onClick={() => void discordAction("test")}>Send a test</button>
          <button type="button" disabled={busy} onClick={() => void discordAction("preview")}>Preview every alert</button>
          <button type="button" className="is-quiet" disabled={busy} onClick={() => void discordAction("disconnect")}>Disconnect</button>
        </div>}
        {notice && <p className={`settings-discord-notice ${noticeFailed ? "is-error" : ""}`} role={noticeFailed ? "alert" : "status"}>{notice}</p>}
      </section>
    </>
  );
}
