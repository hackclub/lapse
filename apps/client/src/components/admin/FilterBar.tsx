import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import clsx from "clsx";
import Icon from "@hackclub/icons";
import { AnimatePresence, motion, useIsPresent, useReducedMotion } from "motion/react";
import type { AdminFilter } from "@hackclub/lapse-api";

import { ADMIN_EASE, type AdminFieldDef, type AdminFieldKind } from "@/components/admin/types";

type Operator = AdminFilter["operator"];

const OPERATORS: Record<AdminFieldKind, { value: Operator; label: string }[]> = {
  string: [
    { value: "contains", label: "contains" },
    { value: "eq", label: "is" },
    { value: "neq", label: "is not" }
  ],
  number: [
    { value: "eq", label: "=" },
    { value: "neq", label: "≠" },
    { value: "gt", label: ">" },
    { value: "gte", label: "≥" },
    { value: "lt", label: "<" },
    { value: "lte", label: "≤" }
  ],
  date: [
    { value: "gte", label: "on or after" },
    { value: "lt", label: "before" }
  ],
  enum: [
    { value: "eq", label: "is" },
    { value: "neq", label: "is not" }
  ],
  boolean: [
    { value: "eq", label: "is" }
  ]
};

const KIND_HINTS: Record<AdminFieldKind, string> = {
  string: "Text",
  number: "Number",
  date: "Date",
  enum: "Option",
  boolean: "Yes / no"
};

const COMMIT_DELAY_MS = 300;

/** Room opens and closes on a spring, so the chips and buttons beside it glide rather than jump. */
const CHIP_COLLAPSE = { type: "spring", visualDuration: 0.3, bounce: 0 } as const;

function defaultFilter(field: string, def: AdminFieldDef): AdminFilter {
  return {
    field,
    operator: OPERATORS[def.kind][0].value,
    value: def.kind === "enum" ? (def.enumValues?.[0] ?? "") : def.kind === "boolean" ? "true" : ""
  };
}

/**
 * Filters as chips that read like a sentence - "Handle contains ana" - instead of a form spread across the page.
 * A chip with no value yet is shown but not applied.
 */
export function FilterBar({ fields, filters, onChange }: {
  fields: Record<string, AdminFieldDef>;
  filters: AdminFilter[];
  onChange: (filters: AdminFilter[]) => void;
}) {
  const reduceMotion = useReducedMotion();
  const [pickerOpen, setPickerOpen] = useState(false);
  const [focusIndex, setFocusIndex] = useState<number | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);

  const keys = useChipKeys(filters);

  // Chips commit on a timer, so an edit must apply to the list as it is then - not as it was when the chip last
  // rendered, or two chips committing close together would undo each other.
  const latest = useRef(filters);
  useLayoutEffect(() => {
    latest.current = filters;
  });

  useEffect(() => {
    if (!pickerOpen)
      return;

    function handlePointerDown(e: PointerEvent) {
      if (rootRef.current && !rootRef.current.contains(e.target as Node))
        setPickerOpen(false);
    }

    document.addEventListener("pointerdown", handlePointerDown);
    return () => document.removeEventListener("pointerdown", handlePointerDown);
  }, [pickerOpen]);

  function addFilter(field: string) {
    setPickerOpen(false);
    setFocusIndex(latest.current.length);
    onChange([...latest.current, defaultFilter(field, fields[field])]);
  }

  function updateFilter(index: number, filter: AdminFilter) {
    onChange(latest.current.map((f, i) => i === index ? filter : f));
  }

  function removeFilter(index: number) {
    setFocusIndex(null);
    onChange(latest.current.filter((_, i) => i !== index));
  }

  return (
    <div ref={rootRef} className="flex min-w-0 flex-wrap items-center">
      <div className="relative">
        <button
          type="button"
          onClick={() => setPickerOpen(open => !open)}
          aria-expanded={pickerOpen}
          aria-haspopup="listbox"
          className={clsx(
            "admin-control flex h-10 cursor-pointer items-center gap-2 rounded-[12px] pl-3 pr-4 text-sm font-bold text-smoke outline-none",
            "transition-[transform,color,filter] duration-200 ease-[cubic-bezier(0.23,1,0.32,1)] hover:text-white hover:brightness-125 active:scale-[0.97]",
            "focus-visible:ring-2 focus-visible:ring-red/50"
          )}
        >
          <Icon glyph="filter" size={18} aria-hidden />
          Filter
        </button>

        <AnimatePresence>
          {pickerOpen && (
            <FieldPicker
              fields={fields}
              reduceMotion={reduceMotion ?? false}
              onPick={addFilter}
              onClose={() => setPickerOpen(false)}
            />
          )}
        </AnimatePresence>
      </div>

      <AnimatePresence initial={false}>
        {filters.map((filter, index) => fields[filter.field] && (
          <motion.div
            key={keys[index]}
            className="overflow-hidden"
            initial={reduceMotion ? { opacity: 0 } : { opacity: 0, width: 0, marginLeft: 0 }}
            animate={reduceMotion ? { opacity: 1 } : { opacity: 1, width: "auto", marginLeft: 8 }}
            exit={reduceMotion
              ? { opacity: 0 }
              : { opacity: 0, width: 0, marginLeft: 0, transition: { width: CHIP_COLLAPSE, marginLeft: CHIP_COLLAPSE, opacity: { duration: 0.14, ease: ADMIN_EASE } } }}
            transition={{ width: CHIP_COLLAPSE, marginLeft: CHIP_COLLAPSE, opacity: { duration: 0.2, delay: 0.04, ease: ADMIN_EASE } }}
          >
            <FilterChip
              def={fields[filter.field]}
              filter={filter}
              autoFocus={focusIndex === index}
              onChange={f => updateFilter(index, f)}
              onRemove={() => removeFilter(index)}
            />
          </motion.div>
        ))}
      </AnimatePresence>

      <AnimatePresence initial={false}>
        {filters.length > 1 && (
          <motion.div
            key="clear"
            className="overflow-hidden"
            initial={reduceMotion ? { opacity: 0 } : { opacity: 0, width: 0, marginLeft: 0 }}
            animate={reduceMotion ? { opacity: 1 } : { opacity: 1, width: "auto", marginLeft: 8 }}
            exit={reduceMotion
              ? { opacity: 0 }
              : { opacity: 0, width: 0, marginLeft: 0, transition: { width: CHIP_COLLAPSE, marginLeft: CHIP_COLLAPSE, opacity: { duration: 0.14, ease: ADMIN_EASE } } }}
            transition={{ width: CHIP_COLLAPSE, marginLeft: CHIP_COLLAPSE, opacity: { duration: 0.2, delay: 0.04, ease: ADMIN_EASE } }}
          >
            <button
              type="button"
              onClick={() => onChange([])}
              className="h-10 cursor-pointer rounded-[12px] px-2 text-sm whitespace-nowrap text-muted transition-colors hover:text-white"
            >
              Clear
            </button>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

/**
 * Stable keys for the chips, so removing one animates that chip out rather than whichever slid into its position.
 * The parent keeps untouched filters as the same objects, so the previous list tells which chip went or came: one
 * fewer means the first position whose object changed was removed, one more at the end was added, and an edit
 * keeps the length. Anything else - cleared, or replaced by search - starts over.
 */
function useChipKeys(filters: AdminFilter[]): number[] {
  const nextKey = useRef(0);
  const state = useRef<{ filters: AdminFilter[]; keys: number[] } | null>(null);
  const prev = state.current;

  if (prev?.filters !== filters) {
    let keys: number[];

    if (prev && filters.length === prev.filters.length)
      keys = prev.keys;
    else if (prev && filters.length === prev.filters.length - 1) {
      const removed = prev.filters.findIndex((f, i) => filters[i] !== f);
      keys = prev.keys.filter((_, i) => i !== (removed === -1 ? prev.filters.length - 1 : removed));
    }
    else if (prev && filters.length === prev.filters.length + 1 && prev.filters.every((f, i) => filters[i] === f))
      keys = [...prev.keys, nextKey.current++];
    else
      keys = filters.map(() => nextKey.current++);

    state.current = { filters, keys };
  }

  return state.current!.keys;
}

function FieldPicker({ fields, reduceMotion, onPick, onClose }: {
  fields: Record<string, AdminFieldDef>;
  reduceMotion: boolean;
  onPick: (field: string) => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  const options = useMemo(() => Object.entries(fields)
    .filter(([, def]) => def.label.toLowerCase().includes(query.trim().toLowerCase())), [fields, query]);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  function handleKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActive(i => Math.min(i + 1, options.length - 1));
    }
    else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive(i => Math.max(i - 1, 0));
    }
    else if (e.key === "Enter" && options[active]) {
      e.preventDefault();
      onPick(options[active][0]);
    }
    else if (e.key === "Escape") {
      e.preventDefault();
      onClose();
    }
  }

  return (
    <motion.div
      initial={reduceMotion ? { opacity: 0 } : { opacity: 0, scale: 0.96, y: -4 }}
      animate={{ opacity: 1, scale: 1, y: 0 }}
      exit={reduceMotion ? { opacity: 0 } : { opacity: 0, scale: 0.98, transition: { duration: 0.12 } }}
      transition={{ duration: 0.18, ease: ADMIN_EASE }}
      className="admin-surface absolute top-full left-0 z-40 mt-2 w-64 origin-top-left overflow-hidden rounded-[14px]"
    >
      <input
        ref={inputRef}
        value={query}
        onChange={e => { setQuery(e.target.value); setActive(0); }}
        onKeyDown={handleKeyDown}
        placeholder="Filter by…"
        aria-label="Field to filter by"
        className="h-11 w-full border-b border-(--admin-line) bg-transparent px-3.5 text-sm text-white placeholder-muted outline-none"
      />

      <div role="listbox" className="max-h-72 overflow-y-auto p-1">
        {options.map(([key, def], index) => (
          <div
            key={key}
            role="option"
            aria-selected={index === active}
            tabIndex={-1}
            onMouseMove={() => setActive(index)}
            onClick={() => onPick(key)}
            onKeyDown={e => e.key === "Enter" && onPick(key)}
            className={clsx(
              "flex h-9 cursor-pointer items-center justify-between rounded-[10px] px-2.5 text-sm",
              index === active ? "bg-white/7 text-white" : "text-smoke"
            )}
          >
            <span className="truncate">{def.label}</span>
            <span className="shrink-0 text-xs text-muted">{KIND_HINTS[def.kind]}</span>
          </div>
        ))}

        {options.length === 0 && (
          <p className="px-2.5 py-3 text-sm text-muted">No field called “{query}”.</p>
        )}
      </div>
    </motion.div>
  );
}

function toDateInput(value: string) {
  const ms = Number.parseInt(value, 10);
  return Number.isFinite(ms) ? new Date(ms).toISOString().slice(0, 10) : "";
}

function FilterChip({ def, filter, autoFocus, onChange, onRemove }: {
  def: AdminFieldDef;
  filter: AdminFilter;
  autoFocus: boolean;
  onChange: (filter: AdminFilter) => void;
  onRemove: () => void;
}) {
  const [draft, setDraft] = useState(filter.value);
  const inputRef = useRef<HTMLInputElement>(null);
  // A removed chip lingers while it animates out; it must not commit anything on the way.
  const isPresent = useIsPresent();
  const operators = OPERATORS[def.kind];

  useEffect(() => {
    if (autoFocus)
      inputRef.current?.focus();
  }, [autoFocus]);

  useEffect(() => {
    if (!isPresent || draft === filter.value || (def.kind !== "string" && def.kind !== "number"))
      return;

    const timer = setTimeout(() => onChange({ ...filter, value: draft }), COMMIT_DELAY_MS);
    return () => clearTimeout(timer);
  }, [isPresent, draft, filter, def.kind, onChange]);

  const selectClass = "h-full cursor-pointer appearance-none bg-transparent px-1.5 text-smoke outline-none transition-colors hover:text-white focus-visible:text-white";

  return (
    <div className="admin-control flex h-10 w-max items-center rounded-[12px] pl-3 text-sm whitespace-nowrap">
      <span className="pr-1 font-bold text-white">{def.label}</span>

      {operators.length > 1
        ? (
          <select
            value={filter.operator}
            onChange={e => onChange({ ...filter, operator: e.target.value as Operator })}
            aria-label={`How to compare ${def.label}`}
            className={clsx(selectClass, "text-muted")}
          >
            {operators.map(op => <option key={op.value} value={op.value}>{op.label}</option>)}
          </select>
        )
        : <span className="px-1.5 text-muted">{operators[0].label}</span>}

      {def.kind === "enum" || def.kind === "boolean"
        ? (
          <select
            value={filter.value}
            onChange={e => onChange({ ...filter, value: e.target.value })}
            aria-label={`${def.label} value`}
            className={clsx(selectClass, "font-bold")}
          >
            {(def.kind === "boolean" ? ["true", "false"] : def.enumValues ?? []).map(v => (
              <option key={v} value={v}>{def.kind === "boolean" ? (v === "true" ? "yes" : "no") : v}</option>
            ))}
          </select>
        )
        : def.kind === "date"
          ? (
            <input
              ref={inputRef}
              type="date"
              value={toDateInput(filter.value)}
              onChange={e => onChange({ ...filter, value: e.target.value ? String(Date.parse(e.target.value)) : "" })}
              aria-label={`${def.label} value`}
              className="h-full bg-transparent px-1.5 font-bold text-white outline-none [color-scheme:dark]"
            />
          )
          : (
            <input
              ref={inputRef}
              value={draft}
              onChange={e => setDraft(e.target.value)}
              onKeyDown={e => {
                if (e.key === "Enter")
                  onChange({ ...filter, value: draft });
                else if (e.key === "Escape" || (e.key === "Backspace" && draft === ""))
                  onRemove();
              }}
              inputMode={def.kind === "number" ? "decimal" : undefined}
              placeholder="anything"
              aria-label={`${def.label} value`}
              className="h-full min-w-6 max-w-64 bg-transparent px-1.5 font-bold text-white placeholder:font-normal placeholder:text-muted/70 outline-none [field-sizing:content]"
            />
          )}

      <button
        type="button"
        onClick={onRemove}
        title={`Remove ${def.label} filter`}
        aria-label={`Remove ${def.label} filter`}
        className="ml-0.5 flex h-full w-8 cursor-pointer items-center justify-center rounded-r-[12px] text-muted transition-colors hover:text-white"
      >
        <Icon glyph="view-close-small" size={20} aria-hidden />
      </button>
    </div>
  );
}
