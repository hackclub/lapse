import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import clsx from "clsx";
import Icon from "@hackclub/icons";
import { AnimatePresence, motion, useAnimate, usePresence, useReducedMotion } from "motion/react";
import type { AdminEntity, AdminSearchResult } from "@hackclub/lapse-api";

import { api } from "@/api";
import type { IconGlyph } from "@/common";

const SEARCH_DEBOUNCE_MS = 120;

/** iOS's sheet curve: leaves at once and spends its time settling, so the window is nearly in place almost immediately. */
const OPEN_EASE = [0.32, 0.72, 0, 1] as const;

export type PaletteDestination<T extends string> = {
  id: T;
  label: string;
  icon: IconGlyph;
};

type PaletteItem<T extends string> =
  | { kind: "destination"; key: string; destination: PaletteDestination<T> }
  | { kind: "result"; key: string; result: AdminSearchResult };

type SearchState =
  | { status: "idle" }
  | { status: "loading"; query: string }
  | { status: "done"; query: string; results: AdminSearchResult[] }
  | { status: "error"; query: string };

export function useIsMac() {
  const [isMac, setIsMac] = useState(false);

  useEffect(() => {
    setIsMac(/Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent));
  }, []);

  return isMac;
}

type PaletteProps<T extends string> = {
  /** The button the palette opens out of and folds back into. */
  originRef: RefObject<HTMLElement | null>;
  onClose: () => void;
  destinations: readonly PaletteDestination<T>[];
  entityLabels: Record<AdminEntity, string>;
  entityIcons: Record<AdminEntity, IconGlyph>;
  onNavigate: (destination: T) => void;
  onSelectResult: (result: AdminSearchResult) => void;
};

export function CommandPalette<T extends string>({ isOpen, ...props }: PaletteProps<T> & { isOpen: boolean }) {
  return (
    <AnimatePresence>
      {isOpen && <PaletteBody {...props} />}
    </AnimatePresence>
  );
}

function PaletteBody<T extends string>({ originRef, onClose, destinations, entityLabels, entityIcons, onNavigate, onSelectResult }: PaletteProps<T>) {
  const reduceMotion = useReducedMotion();
  const [windowRef, animate] = useAnimate<HTMLDivElement>();
  const [isPresent, safeToRemove] = usePresence();

  /**
   * Where the window sits when it is folded into the search button: moved so its corner lies on the button's, and
   * clipped to the button's size and radius. The contents travel with it at their real size and are uncovered by the
   * clip, so nothing is stretched on the way.
   */
  function foldedInto() {
    const origin = originRef.current;
    const element = windowRef.current;
    if (!origin || !element || reduceMotion)
      return null;

    const from = origin.getBoundingClientRect();
    const to = element.getBoundingClientRect();
    return {
      transform: `translate(${from.left - to.left}px, ${from.top - to.top}px)`,
      clipPath: `inset(0px ${to.width - from.width}px ${to.height - from.height}px 0px round 9px)`,
    };
  }

  useLayoutEffect(() => {
    const element = windowRef.current;
    const folded = foldedInto();

    if (!folded) {
      void animate(element, { opacity: [0, 1] }, { duration: 0.12 });
      return;
    }

    void animate(
      element,
      {
        transform: [folded.transform, "translate(0px, 0px)"],
        clipPath: [folded.clipPath, "inset(0px 0px 0px 0px round 16px)"],
        opacity: [0, 1],
      },
      { duration: 0.22, ease: OPEN_EASE, opacity: { duration: 0.06 } }
    ).then(() => {
      // A clip left in place would cut off the window's shadow. Set through Motion, which would otherwise write its
      // final keyframe back over a plain style change.
      void animate(element, { clipPath: "none" }, { duration: 0 });
    });
  }, []);

  useEffect(() => {
    if (isPresent)
      return;

    const element = windowRef.current;
    const folded = foldedInto();

    if (!folded) {
      void animate(element, { opacity: 0 }, { duration: 0.1 }).then(() => safeToRemove());
      return;
    }

    void animate(
      element,
      {
        transform: ["translate(0px, 0px)", folded.transform],
        clipPath: ["inset(0px 0px 0px 0px round 16px)", folded.clipPath],
        opacity: 0,
      },
      { duration: 0.17, ease: [0.4, 0, 0.2, 1], opacity: { duration: 0.06, delay: 0.11 } }
    ).then(() => safeToRemove());
  }, [isPresent]);
  const [query, setQuery] = useState("");
  const [search, setSearch] = useState<SearchState>({ status: "idle" });
  // Separate from `search`, which keeps showing the last answer while the next one is on its way.
  const [pending, setPending] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const requestRef = useRef(0);

  useEffect(() => {
    const frame = requestAnimationFrame(() => inputRef.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, []);

  useEffect(() => {
    const trimmed = query.trim();
    const request = ++requestRef.current;

    if (!trimmed) {
      setSearch({ status: "idle" });
      setPending(false);
      return;
    }

    setPending(true);

    setSearch(prev => prev.status === "done" ? prev : { status: "loading", query: trimmed });

    const timer = setTimeout(async () => {
      setSearch(prev => prev.status === "done" ? { ...prev, query: trimmed } : { status: "loading", query: trimmed });

      try {
        const res = await api.admin.search({ query: trimmed });
        if (request !== requestRef.current)
          return;

        setSearch(res.ok
          ? { status: "done", query: trimmed, results: res.data.results }
          : { status: "error", query: trimmed });
        setPending(false);
      }
      catch {
        if (request === requestRef.current) {
          setSearch({ status: "error", query: trimmed });
          setPending(false);
        }
      }
    }, SEARCH_DEBOUNCE_MS);

    return () => clearTimeout(timer);
  }, [query]);

  const items = useMemo<PaletteItem<T>[]>(() => {
    const trimmed = query.trim().toLowerCase();

    const matchingDestinations = destinations
      .filter(destination => !trimmed || destination.label.toLowerCase().includes(trimmed))
      .map(destination => ({ kind: "destination" as const, key: `go:${destination.id}`, destination }));

    if (!trimmed)
      return matchingDestinations;

    const results = search.status === "done"
      ? search.results.map(result => ({ kind: "result" as const, key: `${result.entity}:${result.id}`, result }))
      : [];

    return [...results, ...matchingDestinations];
  }, [query, destinations, search]);

  useEffect(() => {
    setActiveIndex(0);
  }, [items.length, query]);

  useEffect(() => {
    listRef.current
      ?.querySelector(`[data-index="${activeIndex}"]`)
      ?.scrollIntoView({ block: "nearest" });
  }, [activeIndex]);

  function choose(item: PaletteItem<T> | undefined) {
    if (!item)
      return;

    onClose();

    if (item.kind === "destination")
      onNavigate(item.destination.id);
    else
      onSelectResult(item.result);
  }

  function handleKeyDown(e: KeyboardEvent) {
    if (e.key === "ArrowDown" || (e.key === "n" && e.ctrlKey)) {
      e.preventDefault();
      setActiveIndex(i => items.length === 0 ? 0 : (i + 1) % items.length);
    }
    else if (e.key === "ArrowUp" || (e.key === "p" && e.ctrlKey)) {
      e.preventDefault();
      setActiveIndex(i => items.length === 0 ? 0 : (i - 1 + items.length) % items.length);
    }
    else if (e.key === "Enter") {
      e.preventDefault();
      choose(items[activeIndex]);
    }
    else if (e.key === "Escape") {
      e.preventDefault();
      onClose();
    }
  }

  const trimmed = query.trim();
  const isSearching = pending;
  const resultCount = items.filter(item => item.kind === "result").length;
  const firstDestinationIndex = items.findIndex(item => item.kind === "destination");

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center px-4 pt-[12vh]" onKeyDown={handleKeyDown}>
      <motion.div
        className="absolute inset-0 bg-[rgb(8_8_10/0.5)]"
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
        transition={{ duration: 0.16, ease: "easeOut" }}
        onClick={onClose}
      />

      <div
        ref={windowRef}
        role="dialog"
        aria-modal="true"
        aria-label="Search"
        // Invisible until the opening animation takes over, so the first paint can't show it at full size.
        style={{ opacity: 0 }}
        className="admin-surface relative flex max-h-[70vh] w-full max-w-xl flex-col overflow-hidden rounded-2xl will-change-transform"
      >
        <div className="flex items-center gap-3 border-b border-white/6 px-4">
          <Icon glyph="search" size={22} className="shrink-0 text-muted" />

          <input
            ref={inputRef}
            value={query}
            onChange={e => setQuery(e.target.value)}
            placeholder="Search names, emails, Slack IDs, timelapses…"
            aria-label="Search"
            aria-controls="admin-palette-list"
            aria-activedescendant={items[activeIndex] ? `admin-palette-${items[activeIndex].key}` : undefined}
            spellCheck={false}
            autoComplete="off"
            className="h-14 min-w-0 flex-1 bg-transparent text-base text-white placeholder-muted outline-none"
          />

          <AnimatePresence>
            {isSearching && (
              <motion.span
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                className="size-4 shrink-0 animate-spin rounded-full border-2 border-slate border-t-smoke"
                aria-label="Searching"
              />
            )}
          </AnimatePresence>

          <kbd className="shrink-0 rounded-md bg-white/6 px-1.5 py-0.5 font-sans text-xs text-muted">esc</kbd>
        </div>

        <div
          ref={listRef}
          id="admin-palette-list"
          role="listbox"
          className="flex-1 overflow-y-auto overscroll-contain p-2"
        >
          {items.map((item, index) => (
            <div key={item.key}>
              {index === firstDestinationIndex && trimmed && resultCount > 0 && (
                <div className="mx-2 my-2 h-px bg-white/6" />
              )}

              <PaletteRow
                item={item}
                index={index}
                active={index === activeIndex}
                entityLabels={entityLabels}
                entityIcons={entityIcons}
                onHover={() => setActiveIndex(index)}
                onChoose={() => choose(item)}
              />
            </div>
          ))}

          {trimmed && resultCount === 0 && search.status === "done" && !pending && (
            <p className="px-3 py-6 text-center text-sm text-muted">
              Nothing matches “{trimmed}”.
            </p>
          )}

          {search.status === "error" && (
            <p className="px-3 py-6 text-center text-sm text-red">
              Search failed. Check your connection and try again.
            </p>
          )}
        </div>
      </div>
    </div>
  );
}

function PaletteRow<T extends string>({ item, index, active, entityLabels, entityIcons, onHover, onChoose }: {
  item: PaletteItem<T>;
  index: number;
  active: boolean;
  entityLabels: Record<AdminEntity, string>;
  entityIcons: Record<AdminEntity, IconGlyph>;
  onHover: () => void;
  onChoose: () => void;
}) {
  return (
    <div
      id={`admin-palette-${item.key}`}
      role="option"
      aria-selected={active}
      data-index={index}
      onMouseMove={onHover}
      onClick={onChoose}
      className="relative flex h-12 cursor-pointer items-center gap-3 rounded-xl px-3"
    >
      {active && <span className="absolute inset-0 rounded-xl bg-white/6" />}

      {item.kind === "destination"
        ? (
          <>
            <span className="relative flex size-8 shrink-0 items-center justify-center rounded-lg bg-white/5 text-muted">
              <Icon glyph={item.destination.icon} size={20} />
            </span>
            <span className="relative flex-1 truncate text-sm font-bold text-white">{item.destination.label}</span>
            <span className="relative text-xs text-muted">Open tab</span>
          </>
        )
        : (
          <>
            <ResultThumb result={item.result} icon={entityIcons[item.result.entity]} />

            <span className="relative flex min-w-0 flex-1 flex-col">
              <span className="truncate text-sm font-bold text-white">{item.result.displayText}</span>
              {item.result.secondaryText && (
                <span className="truncate text-xs text-muted">{item.result.secondaryText}</span>
              )}
            </span>

            <span className="relative shrink-0 rounded-md bg-white/5 px-2 py-0.5 text-xs text-muted">
              {entityLabels[item.result.entity]}
            </span>
          </>
        )}

      {active && (
        <Icon glyph="enter" size={16} className="relative shrink-0 text-muted" />
      )}
    </div>
  );
}

function ResultThumb({ result, icon }: { result: AdminSearchResult; icon: IconGlyph }) {
  const [failed, setFailed] = useState(false);

  if (result.imageUrl && !failed) {
    return (
      // eslint-disable-next-line @next/next/no-img-element
      <img
        src={result.imageUrl}
        alt=""
        onError={() => setFailed(true)}
        className={clsx(
          "relative shrink-0 bg-darkless object-cover",
          result.entity === "user" ? "size-8 rounded-full" : "h-8 w-12 rounded-md"
        )}
      />
    );
  }

  return (
    <span className="relative flex size-8 shrink-0 items-center justify-center rounded-lg bg-white/5 text-muted">
      <Icon glyph={icon} size={20} />
    </span>
  );
}
