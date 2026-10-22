"use client";

import { ChevronRight, LoaderCircle, Plus, Search, X } from "lucide-react";
import { useState } from "react";
import type { RestockTask } from "@/lib/types";
import { listingState } from "@/lib/tool-state";
import { GRADES } from "./tool-actions";

function money(value: number | null | undefined, currency = "USD") {
  if (value === null || value === undefined) return "";
  return new Intl.NumberFormat("en-US", { style: "currency", currency }).format(value);
}

export function ListingsHome({ tasks, watching, loading, onOpen, onNew }: {
  tasks: RestockTask[]; watching: boolean; loading: boolean; onOpen: (task: RestockTask) => void; onNew: () => void;
}) {
  const [query, setQuery] = useState("");
  const paused = tasks.filter((task) => task.status === "paused").length;
  const queued = tasks.reduce((sum, task) => sum + task.queuedCopies.length, 0);
  const visible = tasks.filter((task) => {
    const needle = query.trim().toLowerCase();
    return !needle || [task.listing.title, task.itemId, ...task.queuedCopies.map((copy) => copy.internalReference)].some((value) => value.toLowerCase().includes(needle));
  });
  // Listings that need you float to the top.
  const priority = (task: RestockTask) => ({ "is-bad": 2, "is-wait": 1 }[listingState(task, watching).tone] ?? 0);
  const ordered = [...visible].sort((a, b) => priority(b) - priority(a));

  return <section className="lh">
    <header className="lh-top">
      <div>
        <h1>Listings</h1>
        <p>{loading ? "Your next sale starts here." : <>{tasks.length} {tasks.length === 1 ? "listing" : "listings"} · {queued} {queued === 1 ? "copy" : "copies"} lined up{paused > 0 && <> · {paused} paused</>}</>}</p>
      </div>
      <div className="lh-actions">
        {tasks.length > 1 && <div className="lh-search"><Search size={16} aria-hidden="true" /><input type="search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Title, item number or SKU" aria-label="Find a listing" />{query && <button type="button" onClick={() => setQuery("")} aria-label="Clear search"><X size={16} /></button>}</div>}
        <button type="button" className="rl-primary is-big" onClick={onNew}><Plus size={17} aria-hidden="true" /> Add a listing</button>
      </div>
    </header>

    {loading ? <div className="lh-empty" role="status"><LoaderCircle size={20} className="spin" aria-hidden="true" /> Loading your listings…</div>
      : tasks.length === 0 ? <div className="lh-empty is-first">
        <strong>Pick a listing you have more than one of.</strong>
        <span>Then line up what sells after it. Next puts each one up when the last one sells.</span>
        <button type="button" className="rl-primary is-big" onClick={onNew}><Plus size={17} aria-hidden="true" /> Add your first listing</button>
      </div>
        : ordered.length === 0 ? <div className="lh-empty is-first"><Search size={24} aria-hidden="true" /><strong>No matching listings</strong><span>Try another title, item number or copy reference.</span><button type="button" className="rl-quiet" onClick={() => setQuery("")}>Clear search</button></div>
        : <ul className="lh-list" aria-label="Your listings">
          {ordered.map((task) => {
            const variation = task.listing.variations.find((candidate) => candidate.key === task.variationKey);
            const currency = variation?.currency ?? task.listing.currency;
            const live = variation?.price ?? task.listing.price;
            const next = task.queuedCopies[0];
            const state = listingState(task, watching);
            const photo = variation?.imageUrls[0] ?? task.listing.imageUrls[0];
            return <li key={task.id}>
              <button type="button" className="lh-row" onClick={() => onOpen(task)} style={{ viewTransitionName: `lh-${task.id}` }}>
                {photo ? <img src={photo} alt="" /> : <span className="lh-blank" />}
                <span className="lh-title">
                  <strong title={task.listing.title}>{variation && <em>{variation.label.replace(/^[^:]+:\s*/, "")}</em>}{task.listing.title}</strong>
                  <small>{variation?.quantityAvailable ?? task.listing.quantityAvailable} available · {variation?.quantitySold ?? task.listing.quantitySold} sold · {task.queuedCopies.length} lined up</small>
                </span>
                <span className="lh-line" aria-label={`${task.queuedCopies.length} lined up`}>
                  <span className="lh-pips">
                    <i className="is-live" />
                    {task.queuedCopies.slice(0, 25).map((copy) => <i key={copy.id} className={copy.photos.length ? "" : "is-same"} style={copy.grade ? { background: GRADES.find((grade) => grade.value === copy.grade)?.color } : undefined} />)}
                  </span>
                  <small>{task.queuedCopies.length ? `${task.queuedCopies.length} lined up` : "None lined up"}</small>
                </span>
                <span className="lh-price"><strong>{money(live, currency)}</strong><small>{next ? `then ${money(next.targetPrice ?? live, currency)}` : "sold out after this"}</small></span>
                <span className={`rl-state ${state.tone}`}><i aria-hidden="true" />{state.label}</span>
                <ChevronRight size={18} className="lh-chev" aria-hidden="true" />
              </button>
            </li>;
          })}
        </ul>}
  </section>;
}
