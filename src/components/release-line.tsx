"use client";

import {
  DndContext,
  DragOverlay,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core";
import { SortableContext, rectSortingStrategy, sortableKeyboardCoordinates, useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { AlertTriangle, ArrowLeft, ArrowRight, Camera, Check, ExternalLink, ImagePlus, LoaderCircle, Minus, Pause, Play, Plus, RefreshCw, Trash2, X } from "lucide-react";
import {
  createContext, useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState,
  type CSSProperties, type DragEvent as ReactDragEvent, type ReactNode,
} from "react";
import type { CopyGrade, QueuedCopy, RestockTask, SystemStatus } from "@/lib/types";
import { durationLabel, listingState, validPriceInput } from "@/lib/tool-state";
import {
  GRADES, WAIT_OPTIONS, waitLabel,
  type DistinctCopy, type IdenticalCopies, type QueueAction, type TaskPatch,
} from "./tool-actions";

const MAX_COPIES = 25;
const DefaultHold = createContext(60);

type Unit =
  | { kind: "copy"; id: string; copy: QueuedCopy; start: number }
  | { kind: "run"; id: string; copies: QueuedCopy[]; start: number };

type Selection =
  | { type: "unit"; id: string }
  | { type: "link"; copyId: string }
  | { type: "add" }
  | { type: "new" }
  | null;

export type ReleaseLineActions = {
  onBack: () => void;
  onCheck: () => void;
  onApprove: () => Promise<boolean>;
  onTogglePaused: () => Promise<boolean>;
  onQueueAction: (copyId: string, body: QueueAction) => Promise<boolean>;
  onPatch: (patch: TaskPatch) => Promise<boolean>;
  onAddIdentical: (copies: IdenticalCopies) => Promise<RestockTask | null>;
  onAddDistinct: (copy: DistinctCopy) => Promise<RestockTask | null>;
};

function money(value: number | null | undefined, currency = "USD") {
  if (value === null || value === undefined) return "";
  return new Intl.NumberFormat("en-US", { style: "currency", currency, minimumFractionDigits: value % 1 === 0 && value >= 1000 ? 0 : 2 }).format(value);
}

function gradeMeta(grade: CopyGrade | null) {
  return GRADES.find((entry) => entry.value === grade) ?? null;
}

/** Copies with no photos of their own read as one stack, even a stack of one, so they can grow with +. */
function toUnits(copies: QueuedCopy[]): Unit[] {
  const units: Unit[] = [];
  copies.forEach((copy, index) => {
    const last = units.at(-1);
    if (copy.photos.length === 0) {
      if (last?.kind === "run") last.copies.push(copy);
      else units.push({ kind: "run", id: `run-${copy.id}`, copies: [copy], start: index });
      return;
    }
    units.push({ kind: "copy", id: copy.id, copy, start: index });
  });
  return units;
}

function unitCopies(unit: Unit): QueuedCopy[] {
  return unit.kind === "run" ? unit.copies : [unit.copy];
}

type Density = "lg" | "md" | "sm" | "xs";
const SIZES: Array<{ name: Density; tile: number; gap: number }> = [
  { name: "lg", tile: 112, gap: 96 },
  { name: "md", tile: 92, gap: 80 },
  { name: "sm", tile: 72, gap: 64 },
  { name: "xs", tile: 56, gap: 28 },
];

/** Biggest tiles that keep the whole line on one row; the smallest size wraps when even that won't fit. */
function densityFor(units: number, width: number): Density {
  if (!width) return units <= 4 ? "lg" : units <= 8 ? "md" : "sm";
  const items = units + 2;
  for (const size of SIZES) {
    const perItem = size.tile + 16 + size.gap;
    const perRow = Math.max(1, Math.floor((width - 16 + size.gap) / perItem));
    const rows = Math.ceil(items / perRow);
    // Big tiles only while everything fits on one row; small tiles may take two rows.
    if (rows <= (size.name === "sm" ? 2 : 1)) return size.name;
  }
  return "xs";
}

function timingOf(copy: QueuedCopy): { kind: "now" | "wait" | "ask"; label: string; short: string } {
  if (copy.needsApproval) return { kind: "ask", label: "ask me", short: "ask" };
  if (copy.releaseDelaySeconds !== null) return { kind: "wait", label: `wait ${waitLabel(copy.releaseDelaySeconds)}`, short: waitLabel(copy.releaseDelaySeconds) };
  return { kind: "now", label: "default hold", short: "" };
}

function priceSpan(copies: QueuedCopy[], live: number | null, currency: string) {
  const prices = copies.map((copy) => copy.targetPrice ?? live).filter((price): price is number => price !== null);
  if (!prices.length) return "";
  const low = Math.min(...prices);
  const high = Math.max(...prices);
  return low === high ? money(low, currency) : `${money(low, currency)}–${money(high, currency).replace(/^\$/, "")}`;
}

export function ReleaseLine({ task, busy, saving, status, onActivity, actions }: { task: RestockTask; busy: boolean; saving: boolean; status: SystemStatus | null; onActivity: () => void; actions: ReleaseLineActions }) {
  const variation = task.listing.variations.find((candidate) => candidate.key === task.variationKey);
  const currency = variation?.currency ?? task.listing.currency;
  const live = variation?.price ?? task.listing.price;
  const livePhoto = variation?.imageUrls[0] ?? task.listing.imageUrls[0] ?? null;
  const copies = task.queuedCopies;
  const units = useMemo(() => toUnits(copies), [copies]);
  const canvasRef = useRef<HTMLDivElement>(null);
  const [lineWidth, setLineWidth] = useState(0);
  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const measure = () => {
      const styles = getComputedStyle(canvas);
      setLineWidth(canvas.clientWidth - parseFloat(styles.paddingLeft) - parseFloat(styles.paddingRight));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(canvas);
    return () => observer.disconnect();
  }, []);
  const size = densityFor(units.length, lineWidth);
  const locked = task.status === "scheduled" || task.status === "processing";
  const full = copies.length >= MAX_COPIES;
  const available = variation?.quantityAvailable ?? task.listing.quantityAvailable;
  const state = listingState(task, Boolean(status?.worker?.healthy));
  const isVariation = Boolean(task.variationKey);

  const [selection, setSelection] = useState<Selection>(() => (copies.length ? null : { type: "add" }));
  const lastUnit = useRef<Unit | null>(null);
  const [dragging, setDragging] = useState<string | null>(null);
  const [caret, setCaret] = useState<number | null>(null);

  // Keep the selection valid as copies come and go (runs re-key when they grow from one copy).
  useEffect(() => {
    if (selection?.type === "unit" && !units.some((unit) => unit.id === selection.id)) {
      // A copy that joined (or left) a stack changes the stack's key; follow it.
      const bare = selection.id.replace(/^run-/, "");
      const home = units.find((unit) => unitCopies(unit).some((copy) => copy.id === bare))
        ?? units.find((unit) => lastUnit.current && unitCopies(lastUnit.current).some((gone) => unitCopies(unit).some((copy) => copy.id === gone.id)));
      if (home) setSelection({ type: "unit", id: home.id });
      else if (!lastUnit.current || !unitCopies(lastUnit.current).some((gone) => copies.some((copy) => copy.id === gone.id) || gone.id.startsWith("pending-"))) {
        // Everything it pointed at is gone (e.g. the last copy was removed).
        if (!copies.some((copy) => copy.id === bare || copy.id.startsWith("pending-"))) setSelection(copies.length ? null : { type: "add" });
      }
    }
    if (selection?.type === "link" && !copies.some((copy) => copy.id === selection.copyId)) setSelection(null);
  }, [units, copies, selection]);

  const selectedKey = selection?.type === "unit" ? `node-${selection.id}`
    : selection?.type === "link" ? `link-${selection.copyId}`
      : selection?.type === "add" || selection?.type === "new" ? "node-add" : null;

  const measureCaret = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas || !selectedKey) { setCaret(null); return; }
    const target = canvas.querySelector<HTMLElement>(`[data-key="${selectedKey}"]`);
    if (!target) { setCaret(null); return; }
    const box = target.getBoundingClientRect();
    const frame = canvas.getBoundingClientRect();
    setCaret(Math.max(28, Math.min(frame.width - 28, box.left - frame.left + box.width / 2)));
  }, [selectedKey]);
  useLayoutEffect(() => { measureCaret(); }, [measureCaret, units, size]);
  useEffect(() => {
    window.addEventListener("resize", measureCaret);
    return () => window.removeEventListener("resize", measureCaret);
  }, [measureCaret]);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  function dragEnd(event: DragEndEvent) {
    setDragging(null);
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    const ids = units.map((unit) => unit.id);
    const from = ids.indexOf(String(active.id));
    const to = ids.indexOf(String(over.id));
    if (from < 0 || to < 0) return;
    const moved = [...units];
    moved.splice(to, 0, ...moved.splice(from, 1));
    void actions.onPatch({ order: moved.flatMap((unit) => unitCopies(unit).map((copy) => copy.id)), fromDrag: true });
  }

  const graded = copies.filter((copy) => copy.grade).length;
  function sortWorstToBest() {
    const rank = (copy: QueuedCopy) => (copy.grade ? GRADES.findIndex((entry) => entry.value === copy.grade) : 99);
    const order = [...copies].map((copy, index) => ({ copy, index }))
      .sort((a, b) => rank(a.copy) - rank(b.copy) || a.index - b.index)
      .map((entry) => entry.copy.id);
    if (order.join() !== copies.map((copy) => copy.id).join()) void actions.onPatch({ order });
  }

  const foundUnit = selection?.type === "unit" ? units.find((unit) => unit.id === selection.id) ?? null : null;
  if (foundUnit) lastUnit.current = foundUnit;
  const selectedUnit = selection?.type === "unit" ? foundUnit ?? lastUnit.current : null;
  const linkCopy = selection?.type === "link" ? copies.find((copy) => copy.id === selection.copyId) ?? null : null;
  const linkIndex = linkCopy ? copies.indexOf(linkCopy) : -1;
  const awaiting = task.status === "awaiting_approval";

  async function addSame(count: number, after?: QueuedCopy) {
    const base = after ?? copies.at(-1);
    const sameBase = base && base.photos.length === 0 ? base : null;
    const known = new Set(copies.map((copy) => copy.id));
    const created = await actions.onAddIdentical({
      count,
      reference: (sameBase?.internalReference.replace(/-\d+$/, "").replace(/…$/, "") || "SAME").slice(0, 80),
      prices: Array.from({ length: count }, () => sameBase?.targetPrice ?? null),
      releaseDelaySeconds: sameBase ? sameBase.releaseDelaySeconds : null,
      needsApproval: sameBase ? sameBase.needsApproval : false,
      afterCopyId: after?.id,
    });
    const focus = created?.queuedCopies.filter((copy) => !known.has(copy.id)).at(-1);
    if (focus) setSelection({ type: "unit", id: focus.id });
  }

  const summary = copies.length === 0
    ? "Nothing lined up yet. If this one sells now, the listing stays sold out."
    : `${copies.length} ${copies.length === 1 ? "copy" : "copies"} lined up. That covers the next ${copies.length} ${copies.length === 1 ? "sale" : "sales"}.`;

  return <DefaultHold value={task.restockDelaySeconds ?? status?.restockDelaySeconds ?? 60}><section className="rl">
    <div className="rl-crumbs"><button type="button" className="rl-back" onClick={actions.onBack}><ArrowLeft size={16} aria-hidden="true" /> Listings</button></div>
    <header className="rl-head">
      {livePhoto ? <img src={livePhoto} alt="" /> : <span className="rl-head-blank" />}
      <div className="rl-head-copy">
        <h1>{task.listing.title}</h1>
        <p>
          {variation && <span className="rl-option">{variation.label.replace(/^[^:]+:\s*/, "")}</span>}
          <span><strong>{money(live, currency)}</strong> on eBay</span>
          <span>{variation?.quantityAvailable ?? task.listing.quantityAvailable} available</span>
          <span>{variation?.quantitySold ?? task.listing.quantitySold} sold</span>
        </p>
      </div>
      <div className="rl-head-actions">
        <span className={`rl-state ${state.tone}`}><i aria-hidden="true" />{state.label}</span>
        <div>
          <button type="button" className="rl-quiet" onClick={() => void actions.onTogglePaused()} disabled={busy || saving}
            title={task.status === "paused" ? "Resume monitoring; overdue restocks may become eligible" : "Pause monitoring"}>
            {task.status === "paused" ? <Play size={15} aria-hidden="true" /> : <Pause size={15} aria-hidden="true" />}{task.status === "paused" ? "Resume" : "Pause"}
          </button>
          <button type="button" className="rl-quiet" onClick={actions.onCheck} disabled={busy || saving || task.status === "paused" || !status?.ebayConfigured} title={task.status === "paused" ? "Resume this listing before checking" : status?.liveWritesAuthorized ? "Check eBay; an eligible copy may go live" : "Check eBay and prepare a test plan"}>
            <RefreshCw size={15} className={busy ? "spin" : ""} aria-hidden="true" />{busy ? "Checking…" : "Check now"}
          </button>
        </div>
      </div>
    </header>

    {(task.status === "error" || task.status === "attention") && task.lastError && <div className="rl-result" role="status"><AlertTriangle size={18} aria-hidden="true" /><div><strong>This listing needs attention</strong><p>{task.lastError}</p></div><button type="button" className="rl-quiet" onClick={onActivity}>View activity <ArrowRight size={14} /></button></div>}
    {awaiting && copies[0] && <ApproveBar copy={copies[0]} disabled={saving || busy} live={Boolean(status?.liveWritesAuthorized)} onApprove={actions.onApprove} />}
    {task.status === "paused" && <p className="rl-context">Paused · Your queue is saved. Resume when you want checks and restocks to continue.</p>}
    {task.status === "dry_run_ready" && <p className="rl-context">Test plan ready · eBay has not changed. Review the next copy before enabling live restocks in Settings.</p>}
    {locked && <p className="rl-locked">A restock is running. You can edit again in a moment.</p>}

    <div className={`rl-canvas is-${size}`} ref={canvasRef}>
      <div className="rl-canvas-head">
        <div>
          <h2>Release line</h2>
          <p>{summary}</p>
        </div>
        {graded >= 2 && <button type="button" className="rl-quiet" onClick={sortWorstToBest} disabled={locked}>Sort worst to best</button>}
      </div>

      <DndContext id={`release-line-${task.id}`} sensors={sensors} collisionDetection={closestCenter} onDragStart={(event) => setDragging(String(event.active.id))} onDragEnd={dragEnd} onDragCancel={() => setDragging(null)}>
        <ol className="rl-flow" aria-label="Release order, first to sell on the left">
          <li className="rl-item">
            <div className={`rl-node is-live ${available === 0 ? "is-sold-out" : ""}`} data-key="node-live" key={`${livePhoto}-${live}`}>
              <span className="rl-tile">{livePhoto ? <img src={livePhoto} alt="" draggable={false} /> : null}<span className="rl-flag">{available > 0 ? "On eBay now" : "Sold out"}</span></span>
              <span className="rl-price">{money(live, currency)}</span>
              <span className="rl-sub">{available > 0 ? "Selling now" : "0 available"}</span>
            </div>
          </li>
          <SortableContext items={units.map((unit) => unit.id)} strategy={rectSortingStrategy} disabled={locked}>
            {units.map((unit) => {
              const first = unitCopies(unit)[0];
              return <SortableUnit
                key={unit.id}
                unit={unit}
                size={size}
                live={live}
                livePhoto={livePhoto}
                currency={currency}
                selected={selection?.type === "unit" && selection.id === unit.id}
                linkSelected={selection?.type === "link" && selection.copyId === first.id}
                locked={locked}
                onSelect={() => setSelection(selection?.type === "unit" && selection.id === unit.id ? null : { type: "unit", id: unit.id })}
                onSelectLink={() => setSelection(selection?.type === "link" && selection.copyId === first.id ? null : { type: "link", copyId: first.id })}
              />;
            })}
          </SortableContext>
          <li className="rl-item">
            <span className="rl-link is-plain is-add-link" aria-hidden="true" />
            <button
              type="button"
              className={`rl-node is-add ${selection?.type === "add" || selection?.type === "new" ? "is-selected" : ""} ${copies.length === 0 ? "is-invite" : ""}`}
              data-key="node-add"
              disabled={full || locked || saving}
              onClick={() => setSelection(selection?.type === "add" || selection?.type === "new" ? null : { type: "add" })}
              aria-expanded={selection?.type === "add" || selection?.type === "new"}
              aria-label={full ? "Queue full: 25 copies" : "Add a copy"}
            >
              <span className="rl-tile"><Plus size={size === "xs" ? 18 : 28} strokeWidth={1.75} aria-hidden="true" /></span>
              <span className="rl-sub">{full ? `${MAX_COPIES} max` : copies.length === 0 ? "Add the next one" : "Add"}</span>
            </button>
          </li>
        </ol>
        <DragOverlay dropAnimation={{ duration: 180, easing: "cubic-bezier(.2,.8,.2,1)" }}>
          {dragging ? (() => {
            const unit = units.find((entry) => entry.id === dragging);
            return unit ? <div className={`rl-overlay is-${size}`}><NodeFace unit={unit} live={live} livePhoto={livePhoto} currency={currency} lifted /></div> : null;
          })() : null}
        </DragOverlay>
      </DndContext>

      {selection && <div className="rl-panel" style={{ "--caret": caret === null ? "-100px" : `${caret}px` } as CSSProperties}>
        <div className="rl-panel-body" key={selection.type === "unit" ? selection.id : selection.type === "link" ? `l-${selection.copyId}` : selection.type}>
          {selection.type === "add" && <AddChooser
            isVariation={isVariation}
            onDifferent={() => setSelection({ type: "new" })}
            onSame={() => void addSame(1)}
            busy={saving}
            onClose={() => setSelection(null)}
          />}
          {selection.type === "new" && <NewCopyForm
            index={copies.length + 1}
            live={live}
            currency={currency}
            onCancel={() => setSelection({ type: "add" })}
            onSave={async (copy) => {
              const created = await actions.onAddDistinct(copy);
              if (created) {
                const last = created.queuedCopies.at(-1);
                if (last) setSelection({ type: "unit", id: last.id });
              }
              return Boolean(created);
            }}
          />}
          {selectedUnit?.kind === "copy" && <CopyEditor
            copy={selectedUnit.copy}
            index={selectedUnit.start}
            count={copies.length}
            live={live}
            currency={currency}
            locked={locked || saving}
            onAction={(body) => actions.onQueueAction(selectedUnit.copy.id, body)}
            onClose={() => setSelection(null)}
          />}
          {selectedUnit?.kind === "run" && <RunEditor
            copies={selectedUnit.copies}
            start={selectedUnit.start}
            live={live}
            livePhoto={livePhoto}
            currency={currency}
            isVariation={isVariation}
            locked={locked}
            canAdd={!full && !saving}
            onAddOne={() => void addSame(1, selectedUnit.copies.at(-1))}
            onQueueAction={actions.onQueueAction}
            onPatch={actions.onPatch}
            onClose={() => setSelection(null)}
          />}
          {linkCopy && <TimingEditor
            title={linkIndex === 0 ? "When the next one goes up" : `When #${linkIndex + 1} goes up`}
            after={linkIndex === 0 ? "the one on eBay" : `#${linkIndex}`}
            copy={linkCopy}
            locked={locked}
            onChange={(body) => actions.onQueueAction(linkCopy.id, body)}
            onClose={() => setSelection(null)}
          />}
        </div>
      </div>}
    </div>
    <footer className="rl-meta"><span>{copies.length} of {MAX_COPIES} queue spaces used</span><span>{task.lastCheckedAt ? <>Last eBay check <time dateTime={task.lastCheckedAt}>{new Date(task.lastCheckedAt).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}</time></> : "No worker check yet"}</span><a href={task.listing.listingUrl} target="_blank" rel="noreferrer">View on eBay <ExternalLink size={13} aria-hidden="true" /></a></footer>
  </section></DefaultHold>;
}

function ApproveBar({ copy, live, disabled, onApprove }: { copy: QueuedCopy; live: boolean; disabled: boolean; onApprove: () => Promise<boolean> }) {
  const [busy, setBusy] = useState(false);
  return <div className="rl-approve" role="status">
    <span><strong>Review the next copy.</strong> {copy.internalReference} is waiting for your approval.<small>{live ? "Approval lets the watcher restock this exact copy when eligible." : "Test mode is on. Approval will not publish a restock."}</small></span>
    <button type="button" className="rl-primary" disabled={busy || disabled} onClick={async () => { setBusy(true); try { await onApprove(); } finally { setBusy(false); } }}>
      {busy ? <LoaderCircle size={15} className="spin" /> : <Check size={15} />} Approve next copy
    </button>
  </div>;
}

function SortableUnit({ unit, size, live, livePhoto, currency, selected, linkSelected, locked, onSelect, onSelectLink }: {
  unit: Unit; size: string; live: number | null; livePhoto: string | null; currency: string;
  selected: boolean; linkSelected: boolean; locked: boolean;
  onSelect: () => void; onSelectLink: () => void;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: unit.id, disabled: locked });
  const first = unitCopies(unit)[0];
  const timing = timingOf(first);
  const style: CSSProperties = { transform: CSS.Translate.toString(transform), transition, viewTransitionName: `rl-${unit.id}` };
  const chip = timing.kind === "now" ? "" : timing.short;
  return <li className={`rl-item ${isDragging ? "is-ghost" : ""}`} ref={setNodeRef} style={style}>
    <button
      type="button"
      className={`rl-link is-${timing.kind} ${linkSelected ? "is-selected" : ""}`}
      data-key={`link-${first.id}`}
      onClick={onSelectLink}
      aria-label={`Timing before ${first.internalReference}: ${timing.label}`}
    >
      {chip && <span>{chip}</span>}
    </button>
    <button
      type="button"
      className={`rl-node ${unit.kind === "run" && unit.copies.length > 1 ? "is-run" : ""} ${selected ? "is-selected" : ""}`}
      data-key={`node-${unit.id}`}
      onClick={onSelect}
      {...attributes}
      aria-label={unit.kind === "run" ? `Edit ${unit.copies.length} ${unit.copies.length === 1 ? "copy" : "copies"} with the listing photos, starting at ${first.internalReference}` : `Edit copy ${unit.start + 1}: ${first.internalReference}`}
      aria-pressed={selected}
      {...listeners}
    >
      <NodeFace unit={unit} live={live} livePhoto={livePhoto} currency={currency} />
    </button>
  </li>;
}

function NodeFace({ unit, live, livePhoto, currency, lifted = false }: {
  unit: Unit; live: number | null; livePhoto: string | null; currency: string; lifted?: boolean;
}): ReactNode {
  const copies = unitCopies(unit);
  const first = copies[0];
  const own = first.photos[0]?.url ?? null;
  const single = unit.kind === "copy" || copies.length === 1;
  const grade = gradeMeta(first.grade);
  const label = unit.kind === "run" && copies.length > 1
    ? `#${unit.start + 1}–${unit.start + copies.length}`
    : `${unit.start + 1}`;
  return <>
    <span className={`rl-tile ${own ? "" : "is-same"} ${lifted ? "is-lifted" : ""} ${single ? "" : "is-stack"}`}>
      {(own ?? livePhoto) ? <img src={own ?? livePhoto ?? ""} alt="" draggable={false} /> : <Camera size={20} aria-hidden="true" />}
      <span className="rl-num">{label}</span>
      {unit.kind === "run" && copies.length > 1 && <span className="rl-count">×{copies.length}</span>}
      {unit.kind === "run" && copies.length === 1 && <span className="rl-same">Same photos</span>}
      {unit.kind === "copy" && grade && <span className="rl-dot" style={{ background: grade.color }} title={grade.label} />}

    </span>
    <span className="rl-price">{priceSpan(copies, live, currency)}</span>
    <span className="rl-sub">{unit.kind === "run" ? (copies.length === 1 ? "Same as listing" : "Same photos") : grade?.label ?? "Own photos"}</span>
  </>;
}

function Chips<T extends string>({ value, options, onChange, disabled }: {
  value: T | null; options: Array<{ value: T; label: ReactNode }>; onChange: (value: T) => void; disabled?: boolean;
}) {
  return <div className="rl-chips" role="group">
    {options.map((option) => <button key={option.value} type="button" aria-pressed={value === option.value}
      className={value === option.value ? "is-on" : ""} disabled={disabled} onClick={() => onChange(option.value)}>{option.label}</button>)}
  </div>;
}

function PriceInput({ value, live, currency, disabled, onCommit, autoFocus = false, size = "lg" }: {
  value: number | null; live: number | null; currency: string; disabled?: boolean;
  onCommit: (price: string) => Promise<boolean> | void; autoFocus?: boolean; size?: "lg" | "sm";
}) {
  const saved = value === null ? "" : value.toFixed(2);
  const [draft, setDraft] = useState(saved);
  const [flash, setFlash] = useState(false);
  const [error, setError] = useState("");
  const errorId = useId();
  const cancelled = useRef(false);
  const flashTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(flashTimer.current), []);
  useEffect(() => setDraft(saved), [saved]);
  async function commit() {
    if (cancelled.current) { cancelled.current = false; return; }
    const trimmed = draft.trim();
    if (trimmed === saved) return;
    const number = Number(trimmed);
    if (!validPriceInput(trimmed)) { setError("Use 0.01–999,999.99 with up to two decimal places."); return; }
    const normalized = trimmed ? number.toFixed(2) : "";
    setDraft(normalized);
    const ok = await onCommit(normalized);
    if (ok !== false) { setFlash(true); clearTimeout(flashTimer.current); flashTimer.current = setTimeout(() => setFlash(false), 900); }
    else { setDraft(saved); setError("Price not saved. Try again."); }
  }
  return <span className="rl-price-field"><label className={`rl-money is-${size} ${flash ? "is-saved" : ""} ${error ? "is-invalid" : ""}`}>
    <span aria-hidden="true">{currency === "USD" ? "$" : currency}</span>
    <input
      inputMode="decimal"
      aria-label="Price"
      aria-invalid={Boolean(error)}
      aria-describedby={error ? errorId : undefined}
      placeholder={live === null ? "Price" : live.toFixed(2)}
      value={draft}
      disabled={disabled}
      autoFocus={autoFocus}
      onChange={(event) => { setDraft(event.target.value); setError(""); }}
      onBlur={() => void commit()}
      onKeyDown={(event) => {
        if (event.key === "Enter") event.currentTarget.blur();
        if (event.key === "Escape") { cancelled.current = true; setDraft(saved); setError(""); event.currentTarget.blur(); }
      }}
    />
    {flash && <Check size={14} className="rl-money-ok" aria-label="Saved" />}
  </label>{error && <small id={errorId} className="rl-field-error" role="alert">{error}</small>}</span>;
}

function TimingChoice({ copy, locked, onChange, after }: {
  copy: QueuedCopy; locked: boolean; after: string; onChange: (body: QueueAction) => Promise<boolean>;
}) {
  const kind = timingOf(copy).kind;
  const defaultHold = useContext(DefaultHold);
  const [waitSeconds, setWaitSeconds] = useState(copy.releaseDelaySeconds ?? 3600);
  useEffect(() => { if (copy.releaseDelaySeconds !== null) setWaitSeconds(copy.releaseDelaySeconds); }, [copy.releaseDelaySeconds]);
  return <div className="rl-timing">
    <Chips<"now" | "wait" | "ask">
      value={kind}
      disabled={locked}
      options={[
        { value: "now", label: "Default hold" },
        { value: "wait", label: "After a wait" },
        { value: "ask", label: "When I say so" },
      ]}
      onChange={(next) => {
        if (next === "now") void onChange({ action: "details", releaseDelaySeconds: null, needsApproval: false });
        if (next === "wait") void onChange({ action: "details", releaseDelaySeconds: waitSeconds, needsApproval: false });
        if (next === "ask") void onChange({ action: "details", needsApproval: true });
      }}
    />
    {kind === "wait" && <div className="rl-wait-row">
      <span>Wait</span>
      <div className="rl-chips is-small">
        {WAIT_OPTIONS.map((option) => <button key={option.seconds} type="button" disabled={locked}
          className={copy.releaseDelaySeconds === option.seconds ? "is-on" : ""}
          onClick={() => { setWaitSeconds(option.seconds); void onChange({ action: "details", releaseDelaySeconds: option.seconds, needsApproval: false }); }}>{option.short}</button>)}
      </div>
      <span>after {after} sells</span>
    </div>}
    <p className="rl-help">{kind === "now"
      ? `Uses the ${durationLabel(defaultHold)} listing hold after ${after} sells, then restocks on a watcher check.`
      : kind === "wait"
        ? "The listing shows sold out while it waits."
        : "Waits for your approval here. Connect Discord in Settings for an alert."}</p>
  </div>;
}

function TimingEditor({ title, after, copy, locked, onChange, onClose }: {
  title: string; after: string; copy: QueuedCopy; locked: boolean; onChange: (body: QueueAction) => Promise<boolean>; onClose: () => void;
}) {
  return <div className="rl-sheet">
    <div className="rl-sheet-head"><h3>{title}</h3><button type="button" className="rl-icon is-small" onClick={onClose} aria-label="Close"><X size={16} /></button></div>
    <TimingChoice copy={copy} locked={locked} onChange={onChange} after={after} />
  </div>;
}

function CopyIdentityFields({ copy, locked, own, isVariation, onAction }: {
  copy: QueuedCopy; locked: boolean; own: boolean; isVariation: boolean;
  onAction: (body: QueueAction) => Promise<boolean>;
}) {
  const [reference, setReference] = useState(copy.internalReference);
  const [note, setNote] = useState(copy.conditionDescription);
  useEffect(() => setReference(copy.internalReference), [copy.internalReference]);
  useEffect(() => setNote(copy.conditionDescription), [copy.conditionDescription]);
  return <>
    <div className="rl-row is-top"><span>Your SKU / ref</span>
      <div><input className="rl-input" value={reference} maxLength={100} disabled={locked} aria-label={`SKU or reference for ${copy.internalReference}`}
        onChange={(event) => setReference(event.target.value)}
        onBlur={() => {
          const value = reference.trim();
          if (!value) { setReference(copy.internalReference); return; }
          if (value !== copy.internalReference) void onAction({ action: "details", internalReference: value }).then((ok) => { if (!ok) setReference(copy.internalReference); });
        }}
        onKeyDown={(event) => { if (event.key === "Enter") event.currentTarget.blur(); }} />
        <p className="rl-help">Saved in Next only. It does not edit the eBay SKU or an order that already sold.</p></div>
    </div>
    <div className="rl-row is-top"><span>Condition note</span>
      <div><textarea className="rl-input is-note" value={note} maxLength={1000} disabled={locked} aria-label={`Condition note for ${copy.internalReference}`}
        placeholder={own ? "What's different about this copy?" : "Blank keeps the listing's note"}
        onChange={(event) => setNote(event.target.value)}
        onBlur={() => {
          const value = note.trim();
          if (own && !value) { setNote(copy.conditionDescription); return; }
          if (value !== copy.conditionDescription) void onAction({ action: "details", conditionDescription: value }).then((ok) => { if (!ok) setNote(copy.conditionDescription); });
        }}
        onKeyDown={(event) => { if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) event.currentTarget.blur(); }} />
        <p className="rl-help">{isVariation
          ? "Kept in Next only. Variation restocks leave the shared eBay condition note alone."
          : own
            ? "Replaces the eBay condition note when this copy goes live; it cannot change a completed sale."
            : "Optional. Blank keeps the current eBay condition note; text here replaces it when this copy goes live."}</p></div>
    </div>
  </>;
}

function CopyEditor({ copy, index, count, live, currency, locked, onAction, onClose }: {
  copy: QueuedCopy; index: number; count: number; live: number | null; currency: string; locked: boolean;
  onAction: (body: QueueAction) => Promise<boolean>; onClose: () => void;
}) {
  const [confirming, setConfirming] = useState(false);
  const own = copy.photos.length > 0;
  return <div className="rl-sheet rl-editor">
    <div className="rl-photos">
      {own
        ? copy.photos.slice(0, 4).map((photo, position) => <img key={photo.id} src={photo.url} alt={`Photo ${position + 1}`} />)
        : <div className="rl-photos-same">Uses the photos already on the listing</div>}
      {copy.photos.length > 4 && <span className="rl-photos-more">+{copy.photos.length - 4}</span>}
    </div>
    <div className="rl-fields">
      <div className="rl-sheet-head">
        <h3>{index === 0 ? "Sells next" : `#${index + 1} in line`}<small>{copy.internalReference}</small></h3>
        <button type="button" className="rl-icon is-small" onClick={onClose} aria-label="Close"><X size={16} /></button>
      </div>
      <div className="rl-row"><span>Condition</span>
        <Chips<CopyGrade> value={copy.grade} disabled={locked}
          options={GRADES.map((grade) => ({ value: grade.value, label: <><i className="rl-chip-dot" style={{ background: grade.color }} />{grade.label}</> }))}
          onChange={(grade) => void onAction({ action: "details", grade: grade === copy.grade ? null : grade })} />
      </div>
      <div className="rl-row"><span>Price</span>
        <div className="rl-price-line">
          <PriceInput value={copy.targetPrice} live={live} currency={currency} disabled={locked} onCommit={(price) => onAction({ action: "price", targetPrice: price })} />
          <small>{copy.targetPrice === null ? "Leave empty to keep the eBay price." : ""}</small>
        </div>
      </div>
      <CopyIdentityFields copy={copy} locked={locked} own={own} isVariation={false} onAction={onAction} />
      <div className="rl-row"><span>Goes up</span>
        <TimingChoice copy={copy} locked={locked} onChange={onAction} after={index === 0 ? "the one on eBay" : `#${index}`} />
      </div>
      <div className="rl-sheet-foot">
        <div className="rl-move">
          <button type="button" className="rl-quiet" disabled={locked || index === 0} onClick={() => void onAction({ action: "move", direction: "up" })}>Sell earlier</button>
          <button type="button" className="rl-quiet" disabled={locked || index === count - 1} onClick={() => void onAction({ action: "move", direction: "down" })}>Sell later</button>
        </div>
        {confirming
          ? <span className="rl-confirm">Remove this copy? <button type="button" className="rl-quiet" onClick={() => setConfirming(false)}>Keep</button><button type="button" className="rl-danger" onClick={() => { void onAction({ action: "remove" }); onClose(); }}>Remove</button></span>
          : <button type="button" className="rl-quiet is-danger" disabled={locked} onClick={() => setConfirming(true)}><Trash2 size={14} aria-hidden="true" /> Remove</button>}
      </div>
    </div>
  </div>;
}

function RunEditor({ copies, start, live, livePhoto, currency, isVariation, locked, canAdd, onAddOne, onQueueAction, onPatch, onClose }: {
  copies: QueuedCopy[]; start: number; live: number | null; livePhoto: string | null; currency: string; isVariation: boolean; locked: boolean; canAdd: boolean;
  onAddOne: () => void; onQueueAction: (copyId: string, body: QueueAction) => Promise<boolean>;
  onPatch: (patch: TaskPatch) => Promise<boolean>; onClose: () => void;
}) {
  const [step, setStep] = useState("");
  const [removing, setRemoving] = useState(false);
  const firstPrice = copies[0].targetPrice ?? live;
  const stepNumber = Number(step);
  const canRaise = step.trim() !== "" && Number.isFinite(stepNumber) && stepNumber !== 0 && firstPrice !== null;
  function applyRaise() {
    if (!canRaise || firstPrice === null) return;
    void onPatch({ prices: copies.map((copy, index) => ({ copyId: copy.id, targetPrice: Math.max(0.01, firstPrice + stepNumber * index).toFixed(2) })) });
  }
  async function removeLast() {
    const last = copies.at(-1);
    if (!last) return;
    setRemoving(true);
    await onQueueAction(last.id, { action: "remove" });
    setRemoving(false);
  }
  return <div className="rl-sheet rl-editor">
    <div className="rl-photos">
      {livePhoto && <img src={livePhoto} alt="Listing photo" />}
      <div className="rl-photos-same">Every one uses the listing&apos;s photos</div>
    </div>
    <div className="rl-fields">
      <div className="rl-sheet-head">
        <h3>{copies.length === 1 ? "Same as the listing" : `${copies.length} of the same`}<small>{copies.length === 1 ? `#${start + 1} in line. Tap + to stack more.` : `#${start + 1} to #${start + copies.length} in line`}</small></h3>
        <button type="button" className="rl-icon is-small" onClick={onClose} aria-label="Close"><X size={16} /></button>
      </div>
      <div className="rl-row"><span>How many</span>
        <div className="rl-count-stepper">
          <button type="button" aria-label="One fewer" disabled={locked || removing} onClick={() => void removeLast()}><Minus size={16} /></button>
          <output aria-live="polite">{copies.length}</output>
          <button type="button" aria-label="One more" disabled={locked || !canAdd} onClick={onAddOne}><Plus size={16} /></button>
        </div>
      </div>
      <div className="rl-row is-top"><span>Prices</span>
        <div className="rl-run-prices">
          <div className="rl-run-grid">
            {copies.map((copy, index) => <div className="rl-run-cell" key={copy.id}>
              <small>#{start + index + 1}</small>
              <PriceInput size="sm" value={copy.targetPrice} live={live} currency={currency} disabled={locked || copy.id.startsWith("pending-")}
                onCommit={(price) => onQueueAction(copy.id, { action: "price", targetPrice: price })} />
            </div>)}
          </div>
          {copies.length > 1 && <div className="rl-raise">
            <span>Change each one by</span>
            <label className="rl-money is-sm"><span aria-hidden="true">$</span><input inputMode="decimal" aria-label="Change per copy" placeholder="0.00" value={step} onChange={(event) => setStep(event.target.value.replace(/[^0-9.-]/g, ""))} onKeyDown={(event) => { if (event.key === "Enter") applyRaise(); }} /></label>
            <button type="button" className="rl-quiet" disabled={!canRaise || locked} onClick={applyRaise}>Apply</button>
          </div>}
        </div>
      </div>
      <details className="rl-copy-details">
        <summary>SKU &amp; notes for each copy</summary>
        <div className="rl-copy-details-list">
          {copies.map((copy, index) => <section key={copy.id} className="rl-copy-details-item" aria-label={`Copy ${start + index + 1} details`}>
            <strong>#{start + index + 1}</strong>
            <CopyIdentityFields copy={copy} locked={locked || copy.id.startsWith("pending-")} own={false} isVariation={isVariation} onAction={(body) => onQueueAction(copy.id, body)} />
          </section>)}
        </div>
      </details>
      {copies.length > 1
        ? <div className="rl-row"><span>Between them</span>
          <TimingChoice copy={copies[1]} locked={locked} after="the one before"
            onChange={async (body) => {
              const results = await Promise.all(copies.slice(1).map((copy) => onQueueAction(copy.id, body)));
              return results.every(Boolean);
            }} />
        </div>
        : <div className="rl-row"><span>Goes up</span>
          <TimingChoice copy={copies[0]} locked={locked} after={start === 0 ? "the one on eBay" : `#${start}`} onChange={(body) => onQueueAction(copies[0].id, body)} />
        </div>}
    </div>
  </div>;
}

function AddChooser({ isVariation, busy, onDifferent, onSame, onClose }: {
  isVariation: boolean; busy: boolean; onDifferent: () => void; onSame: () => void; onClose: () => void;
}) {
  return <div className="rl-sheet">
    <div className="rl-sheet-head"><h3>What sells after this?</h3><button type="button" className="rl-icon is-small" onClick={onClose} aria-label="Close"><X size={16} /></button></div>
    <div className="rl-choose">
      {!isVariation && <button type="button" className="rl-choice" disabled={busy} onClick={onDifferent}>
        <span className="rl-art is-different"><i /><i /><i /></span>
        <span><strong>A different copy</strong><small>Its own photos, condition and price. Buyers see exactly this one.</small></span>
      </button>}
      <button type="button" className="rl-choice" disabled={busy} onClick={onSame}>
        <span className="rl-art is-same"><i /><i /><i /></span>
        <span><strong>Another of the same</strong><small>Uses the listing&apos;s photos. Add more with + once it&apos;s on the line.</small></span>
      </button>
    </div>
  </div>;
}

function NewCopyForm({ index, live, currency, onCancel, onSave }: {
  index: number; live: number | null; currency: string; onCancel: () => void; onSave: (copy: DistinctCopy) => Promise<boolean>;
}) {
  const [files, setFiles] = useState<File[]>([]);
  const [previews, setPreviews] = useState<string[]>([]);
  const [grade, setGrade] = useState<CopyGrade | null>(null);
  const [price, setPrice] = useState("");
  const [reference, setReference] = useState(`COPY-${index}`);
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const [over, setOver] = useState(false);
  const [fileError, setFileError] = useState("");
  const fileInput = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const urls = files.map((file) => URL.createObjectURL(file));
    setPreviews(urls);
    return () => urls.forEach((url) => URL.revokeObjectURL(url));
  }, [files]);
  function take(list: FileList | null) {
    const incoming = Array.from(list ?? []);
    const allowed = new Set(["image/jpeg", "image/png", "image/webp", "image/heic", "image/heif"]);
    const invalid = incoming.find((file) => !allowed.has(file.type) || file.size <= 0 || file.size > 20 * 1024 * 1024);
    if (invalid) { setFileError(`${invalid.name}: use a JPEG, PNG, WebP or HEIC photo up to 20 MB.`); return; }
    const images = incoming.filter((file) => !files.some((existing) => existing.name === file.name && existing.size === file.size && existing.lastModified === file.lastModified));
    if (files.length + images.length > 24) { setFileError("A copy can have up to 24 photos. Remove one before adding more."); return; }
    setFileError("");
    if (images.length) setFiles((current) => [...current, ...images]);
  }
  const validPrice = validPriceInput(price);
  const ready = files.length > 0 && reference.trim().length > 0 && note.trim().length > 0 && validPrice;
  return <div className="rl-sheet rl-editor">
    <div className="rl-upload">
    <button type="button" disabled={saving}
      className={`rl-drop ${over ? "is-over" : ""} ${files.length ? "has-files" : ""}`}
      onDragOver={(event: ReactDragEvent) => { event.preventDefault(); setOver(true); }}
      onDragLeave={() => setOver(false)}
      onDrop={(event: ReactDragEvent) => { event.preventDefault(); setOver(false); take(event.dataTransfer.files); }}
      onClick={() => fileInput.current?.click()}
      aria-label={files.length ? `Add more photos, ${files.length} selected` : "Add photos of this copy"}
    >
      {previews.length
        ? <div className="rl-drop-grid" data-count={Math.min(files.length, 4)}>{previews.slice(0, 4).map((url) => <img key={url} src={url} alt="" />)}{files.length > 4 && <span>+{files.length - 4}</span>}</div>
        : <span className="rl-drop-empty"><ImagePlus size={26} strokeWidth={1.6} aria-hidden="true" /><strong>Add photos</strong><small>Drop them here or click</small></span>}
    </button>
      <input ref={fileInput} type="file" multiple accept="image/jpeg,image/png,image/webp,image/heic,image/heif" hidden onChange={(event) => { take(event.target.files); event.target.value = ""; }} />
      <p className="rl-help">{files.length ? `${files.length} of 24 photos selected` : "1–24 photos · Up to 20 MB each · At least 500 px on the longest side"}</p>
      {files.length > 0 && <ul className="rl-file-list">{files.map((file, position) => <li key={`${file.name}-${position}`}><span title={file.name}>{position + 1}. {file.name}</span><button type="button" disabled={saving} aria-label={`Remove photo ${position + 1}: ${file.name}`} onClick={() => { setFiles((current) => current.filter((_, index) => index !== position)); setFileError(""); }}><X size={15} /></button></li>)}</ul>}
      {fileError && <p className="rl-field-error" role="alert">{fileError}</p>}
    </div>
    <fieldset className="rl-fields" disabled={saving} aria-label="New copy details">
      <div className="rl-sheet-head"><h3>A different copy<small>Goes in as #{index}</small></h3><button type="button" className="rl-icon is-small" onClick={onCancel} aria-label="Back"><X size={16} /></button></div>
      <div className="rl-row"><span>Condition</span>
        <Chips<CopyGrade> value={grade} onChange={(value) => setGrade(value === grade ? null : value)}
          options={GRADES.map((entry) => ({ value: entry.value, label: <><i className="rl-chip-dot" style={{ background: entry.color }} />{entry.label}</> }))} />
      </div>
      <div className="rl-row"><span>Price</span>
        <div className="rl-price-line">
          <label className={`rl-money is-lg ${!validPrice ? "is-invalid" : ""}`}><span aria-hidden="true">{currency === "USD" ? "$" : currency}</span>
            <input inputMode="decimal" aria-label="Price" aria-invalid={!validPrice} placeholder={live === null ? "Price" : live.toFixed(2)} value={price} onChange={(event) => setPrice(event.target.value)} />
          </label>
          <small className={!validPrice ? "rl-field-error" : ""}>{!validPrice ? "Use 0.01–999,999.99 with up to two decimal places." : price ? "" : `Empty keeps the eBay price${live === null ? "" : ` (${money(live, currency)})`}.`}</small>
        </div>
      </div>
      <div className="rl-row is-top"><span>Your SKU / ref</span>
        <div><input className="rl-input" value={reference} maxLength={100} aria-label="Your SKU or reference" onChange={(event) => setReference(event.target.value)} />
          <p className="rl-help">For your records in Next. It does not change the eBay SKU or a completed order.</p></div>
      </div>
      <div className="rl-row is-top"><span>Condition note</span>
        <div><textarea className="rl-input is-note" value={note} maxLength={1000} aria-label="Condition note" placeholder="e.g. No manual, light disc scratches, tested" onChange={(event) => setNote(event.target.value)} />
          <p className="rl-help">Shown on the eBay listing when this copy goes live. It cannot change a sale that already happened.</p></div>
      </div>
      <div className="rl-sheet-foot">
        <span className="rl-help">{!files.length ? "Add photos of this exact copy." : !note.trim() ? "Describe this copy's condition." : "Ready to add."}</span>
        <button type="button" className="rl-primary" disabled={!ready || saving} onClick={async () => {
          setSaving(true);
          try { await onSave({ reference: reference.trim(), files, grade, price: price.trim() ? Number(price).toFixed(2) : "", note: note.trim() }); }
          finally { setSaving(false); }
        }}>{saving ? <LoaderCircle size={15} className="spin" /> : <Plus size={15} />} Add to the line</button>
      </div>
    </fieldset>
  </div>;
}
