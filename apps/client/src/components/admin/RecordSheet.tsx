import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import Link from "next/link";
import clsx from "clsx";
import Icon from "@hackclub/icons";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { toast } from "sonner";
import type { AdminEntity } from "@hackclub/lapse-api";

import { api } from "@/api";
import { TimeAgo } from "@/components/TimeAgo";
import { ExternalIdLink } from "@/components/ui/AdminOnly";
import { phantomSans } from "@/fonts";
import { ADMIN_EASE, type AdminFieldDef, type AdminRecord } from "@/components/admin/types";

const ENTITY_NOUNS: Record<AdminEntity, string> = {
  user: "User",
  timelapse: "Timelapse",
  comment: "Comment",
  draftTimelapse: "Draft",
  lookoutDraft: "Lookout draft",
  legacyTimelapse: "Legacy timelapse"
};

const LONG_TEXT_FIELDS = new Set(["bio", "description", "content"]);

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value : null;
}

function describe(entity: AdminEntity, record: AdminRecord) {
  const id = String(record["id"]);
  const owner = text(record["ownerHandle"]) ?? text(record["authorHandle"]);

  switch (entity) {
    case "user":
      return { title: text(record["displayName"]) ?? id, subtitle: `@${String(record["handle"])}`, image: text(record["profilePictureUrl"]), round: true, href: `/admin/user/${id}`, hrefLabel: "Open user page" };
    case "timelapse":
      return { title: text(record["name"]) ?? "Untitled", subtitle: owner && `@${owner}`, image: text(record["thumbnailUrl"]), round: false, href: `/timelapse/${id}`, hrefLabel: "Open timelapse" };
    case "comment": {
      const timelapseId = text(record["timelapseId"]);
      return { title: text(record["content"]) ?? "Empty comment", subtitle: owner && `@${owner}`, image: null, round: false, href: timelapseId && `/timelapse/${timelapseId}`, hrefLabel: "Open timelapse" };
    }
    case "draftTimelapse":
      return { title: text(record["name"]) ?? "Untitled draft", subtitle: owner && `@${owner}`, image: null, round: false, href: null, hrefLabel: "" };
    case "lookoutDraft":
      return { title: text(record["pendingName"]) ?? "Unpublished recording", subtitle: owner && `@${owner}`, image: null, round: false, href: null, hrefLabel: "" };
    case "legacyTimelapse":
      return { title: text(record["name"]) ?? "Untitled", subtitle: owner && `@${owner}`, image: null, round: false, href: null, hrefLabel: "" };
  }
}

/** Fields the server only lets root change. */
const ROOT_ONLY_USER_FIELDS = new Set(["permissionLevel", "email", "hackatimeId", "slackId"]);

const LEVEL_RANK: Record<string, number> = { USER: 0, ADMIN: 1, ROOT: 2 };

type Risk = {
  tone: "danger" | "caution";
  title: string;
  detail: string;
  confirmLabel: string;
  /** Something to type before the confirm button unlocks, for changes that are hard to take back. */
  typeToConfirm?: string;
};

/**
 * What a set of changes would do that deserves a second look, most serious first. Edits to names, bios and the like
 * save straight away - a confirmation on everything is a confirmation nobody reads.
 */
function risksOf(entity: AdminEntity, record: AdminRecord, changes: AdminRecord): Risk[] {
  const risks: Risk[] = [];
  const handle = String(record["handle"] ?? "");

  if (entity === "user" && "permissionLevel" in changes) {
    const from = String(record["permissionLevel"]);
    const to = String(changes["permissionLevel"]);

    if (to === "ROOT")
      risks.push({
        tone: "danger",
        title: `Give @${handle} root access?`,
        detail: "Root can do everything an admin can, and also manage program keys and change anyone's permission level - including yours.",
        confirmLabel: "Give root access",
        typeToConfirm: handle
      });
    else if (to === "ADMIN" && from === "USER")
      risks.push({
        tone: "danger",
        title: `Make @${handle} an admin?`,
        detail: "They'll be able to open this panel, see every account's private details, and edit or delete any user, timelapse or comment.",
        confirmLabel: "Make admin"
      });
    else if (LEVEL_RANK[to] < LEVEL_RANK[from])
      risks.push({
        tone: "caution",
        title: to === "USER" ? `Remove @${handle}'s admin access?` : `Take root access away from @${handle}?`,
        detail: to === "USER"
          ? "They lose this panel and every admin power from their next request."
          : "They stay an admin, but can no longer manage program keys or permission levels.",
        confirmLabel: to === "USER" ? "Remove admin access" : "Remove root access"
      });
  }

  if (entity === "user" && "handle" in changes)
    risks.push({
      tone: "caution",
      title: `Change @${handle} to @${String(changes["handle"])}?`,
      detail: "Links to their profile and mentions of the old handle stop working.",
      confirmLabel: "Change handle"
    });

  if (entity === "user" && "email" in changes)
    risks.push({
      tone: "caution",
      title: "Change their email address?",
      detail: `Lapse will know them as ${String(changes["email"])} from now on.`,
      confirmLabel: "Change email"
    });

  if (entity === "timelapse" && "visibility" in changes && record["visibility"] === "PUBLIC")
    risks.push({
      tone: "caution",
      title: "Take this timelapse out of public view?",
      detail: "It disappears from feeds and the owner's profile. Anyone with the link can still watch it while it's unlisted.",
      confirmLabel: "Hide timelapse"
    });

  return risks.sort((a, b) => (a.tone === b.tone ? 0 : a.tone === "danger" ? -1 : 1));
}

function humanize(value: string) {
  return value.charAt(0) + value.slice(1).toLowerCase().replace(/_/g, " ");
}

/**
 * Everything about one record beside the table it came from: who or what it is up top, what can be changed as a
 * short form, and the rest as reference. Changes collect until saved, so a slip of the keyboard is never a write.
 */
export function RecordSheet({ entity, record, fields, position, viewerIsRoot, onClose, onStep, onSave }: {
  entity: AdminEntity;
  /** Root-only fields are shown locked to anyone else, rather than failing when they try to save. */
  viewerIsRoot: boolean;
  record: AdminRecord | null;
  fields: Record<string, AdminFieldDef>;
  /** Where this record sits in the table's current page, for stepping through it. */
  position: { index: number; count: number } | null;
  onClose: () => void;
  onStep: (offset: -1 | 1) => void;
  onSave: (changes: AdminRecord) => Promise<void>;
}) {
  const reduceMotion = useReducedMotion();
  const [mounted, setMounted] = useState(false);
  const asideRef = useRef<HTMLElement>(null);
  const isOpen = record !== null;

  useEffect(() => setMounted(true), []);

  // The table stays live beside the sheet: picking another row moves the sheet to it, and a click anywhere else
  // puts it away.
  useEffect(() => {
    if (!isOpen)
      return;

    function handlePointerDown(e: PointerEvent) {
      const target = e.target as HTMLElement | null;
      if (!target || asideRef.current?.contains(target) || target.closest("[data-admin-row], [data-sonner-toaster], [role=dialog]"))
        return;

      onClose();
    }

    document.addEventListener("pointerdown", handlePointerDown);
    return () => document.removeEventListener("pointerdown", handlePointerDown);
  }, [isOpen, onClose]);

  if (!mounted)
    return null;

  return createPortal(
    <AnimatePresence>
      {record && (
        <div key="sheet-root" className={clsx("admin-root", phantomSans.className)}>
          {/* Darkens the page towards the sheet, so it sits in its own pool of shade while the table on the left stays
              readable and clickable - the sheet isn't modal, so this never takes a click. */}
          <motion.div
            aria-hidden
            className="pointer-events-none fixed inset-0 z-30 bg-linear-to-r from-transparent from-5% via-[rgb(8_8_10/0.55)] via-60% to-[rgb(8_8_10/0.8)]"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0, transition: { duration: 0.16, ease: ADMIN_EASE } }}
            transition={{ duration: 0.28, ease: ADMIN_EASE }}
          />

          <motion.aside
            ref={asideRef}
            aria-label={`${ENTITY_NOUNS[entity]} details`}
            className="admin-surface fixed z-30 inset-y-2 right-2 flex w-[min(460px,calc(100vw-16px))] flex-col overflow-hidden rounded-[20px] sm:inset-y-3 sm:right-3"
            initial={reduceMotion ? { opacity: 0 } : { opacity: 0, x: 40 }}
            animate={{ opacity: 1, x: 0 }}
            exit={reduceMotion ? { opacity: 0 } : { opacity: 0, x: 28, transition: { duration: 0.16, ease: ADMIN_EASE } }}
            transition={{ duration: 0.32, ease: ADMIN_EASE }}
          >
            <SheetBody
              key={String(record["id"])}
              entity={entity}
              record={record}
              fields={fields}
              position={position}
              viewerIsRoot={viewerIsRoot}
              onClose={onClose}
              onStep={onStep}
              onSave={onSave}
            />
          </motion.aside>
        </div>
      )}
    </AnimatePresence>,
    document.body
  );
}

function SheetBody({ entity, record, fields, position, viewerIsRoot, onClose, onStep, onSave }: {
  entity: AdminEntity;
  viewerIsRoot: boolean;
  record: AdminRecord;
  fields: Record<string, AdminFieldDef>;
  position: { index: number; count: number } | null;
  onClose: () => void;
  onStep: (offset: -1 | 1) => void;
  onSave: (changes: AdminRecord) => Promise<void>;
}) {
  const [changes, setChanges] = useState<AdminRecord>({});
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const reduceMotion = useReducedMotion();
  const panelRef = useRef<HTMLDivElement>(null);

  const id = String(record["id"]);
  const about = describe(entity, record);
  const entries = Object.entries(fields);
  const editable = entries.filter(([, def]) => def.editable);
  const reference = entries.filter(([, def]) => !def.editable);
  const dirtyCount = Object.keys(changes).length;
  const risks = risksOf(entity, record, changes);

  function valueOf(key: string) {
    return Object.prototype.hasOwnProperty.call(changes, key) ? changes[key] : record[key];
  }

  function setChange(key: string, value: unknown) {
    setChanges(prev => {
      const next = { ...prev };
      if (value === record[key])
        delete next[key];
      else
        next[key] = value;

      return next;
    });
    setError(null);
    setConfirming(false);
  }

  /** Saves, unless something in the changes needs confirming first - then it asks, and `commit` does the saving. */
  function save() {
    if (dirtyCount === 0 || isSaving)
      return;

    if (risks.length > 0)
      setConfirming(true);
    else
      void commit();
  }

  function discard() {
    setChanges({});
    setError(null);
    setConfirming(false);
  }

  async function commit() {
    setConfirming(false);
    setIsSaving(true);
    setError(null);

    try {
      await onSave(changes);
      setChanges({});
      toast.success(`${ENTITY_NOUNS[entity]} saved`);
    }
    catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't save those changes.");
    }
    finally {
      setIsSaving(false);
    }
  }

  async function exportJson() {
    try {
      const res = await api.admin.export({ entity, id });
      if (!res.ok)
        throw new Error(res.message);

      const blob = new Blob([JSON.stringify(res.data.data, null, 2)], { type: "application/json" });
      window.open(URL.createObjectURL(blob), "_blank");
    }
    catch (err) {
      toast.error(err instanceof Error ? err.message : "Couldn't export this record.");
    }
  }

  async function copyId() {
    await navigator.clipboard.writeText(id);
    toast.success("ID copied");
  }

  useEffect(() => {
    panelRef.current?.focus();
  }, []);

  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      const target = e.target as HTMLElement | null;
      const isTyping = target?.closest("input, textarea, select, [contenteditable]") != null;

      if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && !confirming) {
        e.preventDefault();
        save();
      }
      else if (e.key === "Escape") {
        e.preventDefault();
        if (confirming)
          setConfirming(false);
        else if (dirtyCount > 0)
          discard();
        else
          onClose();
      }
      else if (!isTyping && dirtyCount === 0 && (e.key === "ArrowDown" || e.key === "j")) {
        e.preventDefault();
        onStep(1);
      }
      else if (!isTyping && dirtyCount === 0 && (e.key === "ArrowUp" || e.key === "k")) {
        e.preventDefault();
        onStep(-1);
      }
    }

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  });

  const atFirst = position === null || dirtyCount > 0 || position.index === 0;
  const atLast = position === null || dirtyCount > 0 || position.index === position.count - 1;

  return (
    <div ref={panelRef} tabIndex={-1} className="flex min-h-0 flex-1 flex-col outline-none">
      <div className="flex items-center gap-1 px-3 pt-3">
        <SheetIconButton title="Previous (↑)" glyph="up-caret" disabled={atFirst} onClick={() => onStep(-1)} />
        <SheetIconButton title="Next (↓)" glyph="down-caret" disabled={atLast} onClick={() => onStep(1)} />

        {position && (
          <span className="ml-1 text-xs text-muted tabular-nums">{position.index + 1} of {position.count}</span>
        )}

        <span className="flex-1" />
        <SheetIconButton title="Close (Esc)" glyph="view-close" onClick={onClose} />
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-6 pb-6">
        <header className="flex items-center gap-4 pt-4 pb-5">
          {about.image && (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={about.image}
              alt=""
              className={clsx(
                "shrink-0 bg-(--admin-control) object-cover",
                about.round ? "size-14 rounded-full" : "h-14 w-24 rounded-[12px]"
              )}
            />
          )}

          <div className="min-w-0">
            <p className="text-xs font-bold text-muted">{ENTITY_NOUNS[entity]}</p>
            <h2 className="line-clamp-2 text-xl leading-tight font-bold text-white text-balance">{about.title}</h2>
            {about.subtitle && <p className="truncate text-sm text-muted">{about.subtitle}</p>}
          </div>
        </header>

        <div className="flex flex-wrap gap-2 pb-6">
          {about.href && (
            <Link href={about.href} target="_blank" className="admin-control flex h-9 items-center gap-1.5 rounded-[11px] pl-2.5 pr-3 text-sm font-bold text-smoke transition-[filter,color,transform] duration-200 hover:text-white hover:brightness-125 active:scale-[0.97]">
              <Icon glyph="external" size={16} aria-hidden />
              {about.hrefLabel}
            </Link>
          )}

          <SheetAction glyph="copy" onClick={copyId}>Copy ID</SheetAction>
          <SheetAction glyph="embed" onClick={exportJson}>Raw JSON</SheetAction>
        </div>

        {editable.length > 0 && (
          <section className="flex flex-col gap-4 border-t border-(--admin-line) py-5">
            {editable.map(([key, def]) => (
              <EditableField
                key={key}
                name={key}
                def={def}
                value={valueOf(key)}
                dirty={key in changes}
                locked={entity === "user" && !viewerIsRoot && ROOT_ONLY_USER_FIELDS.has(key)}
                onChange={v => setChange(key, v)}
              />
            ))}
          </section>
        )}

        <section className="border-t border-(--admin-line) pt-5">
          <dl className="grid grid-cols-[minmax(0,9rem)_minmax(0,1fr)] gap-x-4 gap-y-3 text-sm">
            {reference.map(([key, def]) => (
              <ReferenceRow key={key} entity={entity} name={key} def={def} value={record[key]} />
            ))}
          </dl>
        </section>
      </div>

      <AnimatePresence>
        {(dirtyCount > 0 || error) && (
          <motion.div
            initial={reduceMotion ? { opacity: 0 } : { y: "100%", opacity: 0 }}
            animate={{ y: 0, opacity: 1 }}
            exit={reduceMotion ? { opacity: 0 } : { y: "100%", opacity: 0, transition: { duration: 0.16, ease: ADMIN_EASE } }}
            transition={{ duration: 0.28, ease: ADMIN_EASE }}
            className="border-t border-white/6 bg-(--admin-float)"
          >
            <AnimatePresence mode="wait" initial={false}>
              {confirming && risks.length > 0
                ? (
                  <ConfirmPanel
                    key="confirm"
                    risks={risks}
                    isSaving={isSaving}
                    onBack={() => setConfirming(false)}
                    onConfirm={commit}
                  />
                )
                : (
                  <motion.div
                    key="bar"
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                    exit={{ opacity: 0 }}
                    transition={{ duration: 0.14, ease: ADMIN_EASE }}
                    className="flex items-center gap-3 py-3 pr-4 pl-6"
                  >
                    <p className={clsx("min-w-0 flex-1 truncate text-sm", error ? "text-red" : "text-muted")}>
                      {error ?? `${dirtyCount} unsaved ${dirtyCount === 1 ? "change" : "changes"}`}
                    </p>

                    <button
                      type="button"
                      onClick={discard}
                      disabled={isSaving}
                      className="h-9 cursor-pointer rounded-[11px] px-3 text-sm font-bold text-muted transition-colors hover:text-white disabled:opacity-40"
                    >
                      Discard
                    </button>

                    <button
                      type="button"
                      onClick={save}
                      disabled={isSaving || dirtyCount === 0}
                      title="Save (Ctrl/⌘ Enter)"
                      className="h-9 cursor-pointer rounded-[11px] admin-primary px-4 text-sm font-bold text-white transition-[filter,transform,opacity] duration-200 hover:brightness-110 active:scale-[0.97] disabled:opacity-50"
                    >
                      {isSaving ? "Saving…" : risks.length > 0 ? "Review & save" : "Save"}
                    </button>
                  </motion.div>
                )}
            </AnimatePresence>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

function ConfirmPanel({ risks, isSaving, onBack, onConfirm }: {
  risks: Risk[];
  isSaving: boolean;
  onBack: () => void;
  onConfirm: () => void;
}) {
  const reduceMotion = useReducedMotion();
  const [lead, ...rest] = risks;
  const [typed, setTyped] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const unlocked = lead.typeToConfirm === undefined || typed.trim().replace(/^@/, "").toLowerCase() === lead.typeToConfirm.toLowerCase();

  useEffect(() => {
    // Focus lands on the question (or the field to type in), never on the confirm button - a stray Enter must not
    // be the thing that makes someone an admin.
    if (lead.typeToConfirm !== undefined)
      inputRef.current?.focus();
    else
      panelRef.current?.focus({ preventScroll: true });
  }, [lead.typeToConfirm]);

  return (
    <motion.div
      initial={reduceMotion ? { opacity: 0 } : { opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      exit={reduceMotion ? { opacity: 0, transition: { duration: 0.12 } } : { opacity: 0, y: 4, transition: { duration: 0.12 } }}
      transition={{ duration: 0.24, ease: ADMIN_EASE }}
      ref={panelRef}
      tabIndex={-1}
      role="alertdialog"
      aria-labelledby="admin-confirm-title"
      aria-describedby="admin-confirm-detail"
      className="flex flex-col gap-4 px-6 pt-5 pb-4 outline-none"
    >
      <div className="flex gap-3">
        <span className={clsx(
          "mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-full",
          lead.tone === "danger" ? "bg-red/15 text-red" : "bg-orange/15 text-orange"
        )}>
          <Icon glyph="important" size={20} aria-hidden />
        </span>

        <div className="flex min-w-0 flex-col gap-1">
          <p id="admin-confirm-title" className="text-[15px] font-bold text-white text-balance">{lead.title}</p>
          <p id="admin-confirm-detail" className="text-sm leading-relaxed text-muted text-pretty">{lead.detail}</p>

          {rest.map(risk => (
            <p key={risk.title} className="text-sm leading-relaxed text-muted text-pretty">
              <span className="font-bold text-smoke">Also:</span> {risk.detail}
            </p>
          ))}
        </div>
      </div>

      {lead.typeToConfirm !== undefined && (
        <label className="flex flex-col gap-1.5 text-xs font-bold text-muted">
          <span>Type <span className="font-mono text-smoke">{lead.typeToConfirm}</span> to confirm</span>
          <input
            ref={inputRef}
            value={typed}
            onChange={e => setTyped(e.target.value)}
            onKeyDown={e => e.key === "Enter" && unlocked && onConfirm()}
            autoComplete="off"
            spellCheck={false}
            className="admin-field h-10 rounded-[11px] px-3 font-mono text-sm font-normal text-white outline-none"
          />
        </label>
      )}

      <div className="flex justify-end gap-2">
        <button
          type="button"
          onClick={onBack}
          disabled={isSaving}
          className="h-9 cursor-pointer rounded-[11px] px-3 text-sm font-bold text-muted transition-colors hover:text-white disabled:opacity-40"
        >
          Go back
        </button>

        <button
          type="button"
          onClick={onConfirm}
          disabled={!unlocked || isSaving}
          className={clsx(
            "h-9 cursor-pointer rounded-[11px] px-4 text-sm font-bold transition-[filter,transform,opacity,background-color] duration-200 active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-40",
            lead.tone === "danger" ? "admin-primary text-white hover:brightness-110" : "bg-white/10 text-white hover:bg-white/15"
          )}
        >
          {isSaving ? "Saving…" : lead.confirmLabel}
        </button>
      </div>
    </motion.div>
  );
}

function SheetIconButton({ title, glyph, disabled, onClick }: {
  title: string;
  glyph: "up-caret" | "down-caret" | "view-close";
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      title={title}
      aria-label={title}
      disabled={disabled}
      onClick={onClick}
      className="flex size-9 cursor-pointer items-center justify-center rounded-[11px] text-muted transition-[color,background-color,transform] duration-200 hover:bg-white/6 hover:text-white active:scale-[0.94] disabled:pointer-events-none disabled:opacity-30"
    >
      <Icon glyph={glyph} size={22} aria-hidden />
    </button>
  );
}

function SheetAction({ glyph, onClick, children }: { glyph: "copy" | "embed"; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="admin-control flex h-9 cursor-pointer items-center gap-1.5 rounded-[11px] pl-2.5 pr-3 text-sm font-bold text-smoke transition-[filter,color,transform] duration-200 hover:text-white hover:brightness-125 active:scale-[0.97]"
    >
      <Icon glyph={glyph} size={16} aria-hidden />
      {children}
    </button>
  );
}

function EditableField({ name, def, value, dirty, locked, onChange }: {
  name: string;
  def: AdminFieldDef;
  value: unknown;
  dirty: boolean;
  locked: boolean;
  onChange: (value: unknown) => void;
}) {
  if (locked) {
    return (
      <div className="flex flex-col gap-1.5" title="Only root can change this">
        <span className="flex items-center gap-1.5 text-xs font-bold text-muted">
          {def.label}
          <Icon glyph="private-outline" size={14} aria-label="Only root can change this" />
        </span>
        <p className="flex h-11 items-center rounded-[12px] bg-white/[0.025] px-3 text-[15px] text-smoke">
          {def.kind === "enum" ? humanize(String(value ?? "")) : String(value ?? "") || "—"}
        </p>
      </div>
    );
  }

  const inputId = `admin-field-${name}`;
  const inputClass = "admin-field w-full rounded-[12px] px-3 text-[15px] text-white outline-none";

  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={inputId} className="flex items-center gap-1.5 text-xs font-bold text-muted">
        {def.label}
        {dirty && <span className="size-1.5 rounded-full bg-red" aria-label="changed" />}
      </label>

      {def.kind === "enum" && def.enumValues
        ? <Segmented id={inputId} options={def.enumValues} value={String(value ?? "")} onChange={onChange} />
        : LONG_TEXT_FIELDS.has(name)
          ? (
            <textarea
              id={inputId}
              value={String(value ?? "")}
              onChange={e => onChange(e.target.value)}
              rows={2}
              className={clsx(inputClass, "min-h-20 resize-none py-2.5 leading-relaxed [field-sizing:content]")}
            />
          )
          : (
            <input
              id={inputId}
              value={String(value ?? "")}
              inputMode={def.kind === "number" ? "decimal" : undefined}
              onChange={e => onChange(def.kind === "number" ? (e.target.value === "" ? null : Number(e.target.value)) : e.target.value)}
              className={clsx(inputClass, "h-11")}
            />
          )}
    </div>
  );
}

function Segmented({ id, options, value, onChange }: {
  id: string;
  options: readonly string[];
  value: string;
  onChange: (value: string) => void;
}) {
  const reduceMotion = useReducedMotion();

  return (
    <div id={id} role="radiogroup" className="admin-field flex h-11 gap-1 rounded-[12px] p-1">
      {options.map(option => {
        const selected = option === value;

        return (
          <button
            key={option}
            type="button"
            role="radio"
            aria-checked={selected}
            onClick={() => onChange(option)}
            className={clsx(
              "relative flex-1 cursor-pointer rounded-[9px] text-sm font-bold transition-colors duration-200",
              selected ? "text-white" : "text-muted hover:text-smoke"
            )}
          >
            {selected && (
              <motion.span
                layoutId={`${id}-thumb`}
                transition={reduceMotion ? { duration: 0 } : { type: "spring", visualDuration: 0.28, bounce: 0.12 }}
                className="admin-thumb absolute inset-0 rounded-[9px]"
              />
            )}
            <span className="relative">{humanize(option)}</span>
          </button>
        );
      })}
    </div>
  );
}

function ReferenceRow({ entity, name, def, value }: {
  entity: AdminEntity;
  name: string;
  def: AdminFieldDef;
  value: unknown;
}) {
  let content: ReactNode;

  if (value === null || value === undefined || value === "")
    content = <span className="text-muted/60">—</span>;
  else if (def.kind === "date" && typeof value === "number")
    content = <span>{new Date(value).toLocaleString()} <span className="text-muted">· <TimeAgo date={value} /></span></span>;
  else if (entity === "user" && (name === "hackatimeId" || name === "slackId") && typeof value === "string")
    content = <ExternalIdLink kind={name === "hackatimeId" ? "hackatime" : "slack"} id={value} />;
  else if ((name === "ownerId" || name === "authorId") && typeof value === "string")
    content = <Link href={`/admin/user/${value}`} className="font-mono text-cyan hover:underline">{value}</Link>;
  else if (name.endsWith("Id") || name === "id" || name.endsWith("Url"))
    content = <span className="font-mono text-[13px] break-all text-smoke">{String(value)}</span>;
  else if (def.kind === "boolean")
    content = <span>{value ? "Yes" : "No"}</span>;
  else if (def.kind === "number" && typeof value === "number")
    content = <span>{value.toLocaleString()}</span>;
  else
    content = <span className="break-words">{String(value)}</span>;

  return (
    <>
      <dt className="text-muted">{def.label}</dt>
      <dd className="min-w-0 text-white">{content}</dd>
    </>
  );
}
