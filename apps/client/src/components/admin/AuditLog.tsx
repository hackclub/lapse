import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import clsx from "clsx";
import Icon from "@hackclub/icons";
import { motion, useReducedMotion } from "motion/react";
import { Skeleton } from "skullet/react";
import { ADMIN_ENTITY_FIELDS, type AdminAuditChanges, type AdminAuditLogEntry, type AdminAuditValue, type AdminEntity } from "@hackclub/lapse-api";

import { api } from "@/api";
import type { IconGlyph } from "@/common";
import { TimeAgo } from "@/components/TimeAgo";
import { SAMPLE_AUDIT_LOG } from "@/samples";

const ENTITY_NOUNS: Record<AdminEntity, string> = {
  user: "a user",
  timelapse: "a timelapse",
  comment: "a comment",
  draftTimelapse: "a draft",
  lookoutDraft: "a Lookout draft",
  legacyTimelapse: "a legacy timelapse"
};

const ENTITY_ICONS: Record<AdminEntity, IconGlyph> = {
  user: "person",
  timelapse: "controls",
  comment: "message",
  draftTimelapse: "docs",
  lookoutDraft: "clock-fill",
  legacyTimelapse: "profile-fill"
};

type Scope = "all" | "permissions" | "user" | "timelapse" | "comment";

const SCOPES: { id: Scope; label: string }[] = [
  { id: "all", label: "All" },
  { id: "permissions", label: "Permissions" },
  { id: "user", label: "Users" },
  { id: "timelapse", label: "Timelapses" },
  { id: "comment", label: "Comments" }
];

const LEVEL_RANK: Record<string, number> = { USER: 0, ADMIN: 1, ROOT: 2 };

function humanize(value: string) {
  return value.charAt(0) + value.slice(1).toLowerCase().replace(/_/g, " ");
}

function fieldLabel(entity: AdminEntity, field: string) {
  const fields: Record<string, { label: string }> = ADMIN_ENTITY_FIELDS[entity];
  return fields[field]?.label ?? field;
}

function fieldKind(entity: AdminEntity, field: string) {
  const fields: Record<string, { kind: string }> = ADMIN_ENTITY_FIELDS[entity];
  return fields[field]?.kind;
}

/** The change as a sentence, minus the actor: "made @orpheus an admin". */
function describe(entry: AdminAuditLogEntry, target: ReactNode): ReactNode {
  const fields = Object.keys(entry.changes);
  const level = entry.changes["permissionLevel"];

  if (entry.entity === "user" && level) {
    const from = String(level.from);
    const to = String(level.to);

    if (to === "ROOT")
      return <>gave {target} root access</>;

    if (to === "ADMIN" && from === "USER")
      return <>made {target} an admin</>;

    if (to === "USER")
      return <>removed {target}’s admin access</>;

    if (LEVEL_RANK[to] < LEVEL_RANK[from])
      return <>took root access from {target}</>;
  }

  const visibility = entry.changes["visibility"];
  if (entry.entity === "timelapse" && visibility && fields.length === 1) {
    if (visibility.to === "PUBLIC")
      return <>made {target} public</>;

    if (visibility.to === "FAILED_PROCESSING")
      return <>marked {target} as failed</>;

    return <>unlisted {target}</>;
  }

  // A comment's "name" is its own text, which the change shows anyway.
  if (entry.entity === "comment")
    return <>edited a comment</>;

  if (fields.length === 1)
    return <>changed {target}’s {fieldLabel(entry.entity, fields[0]).toLowerCase()}</>;

  return <>edited {target}</>;
}

function isPermissionChange(entry: AdminAuditLogEntry) {
  return entry.entity === "user" && "permissionLevel" in entry.changes;
}

function targetHref(entry: AdminAuditLogEntry) {
  if (entry.entity === "user")
    return `/admin/user/${entry.entityId}`;

  if (entry.entity === "timelapse")
    return `/timelapse/${entry.entityId}`;

  return null;
}

function dayLabel(date: Date) {
  const today = new Date();
  const yesterday = new Date();
  yesterday.setDate(today.getDate() - 1);

  if (date.toDateString() === today.toDateString())
    return "Today";

  if (date.toDateString() === yesterday.toDateString())
    return "Yesterday";

  return date.toLocaleDateString(undefined, {
    weekday: "long",
    month: "short",
    day: "numeric",
    year: date.getFullYear() === today.getFullYear() ? undefined : "numeric"
  });
}

function groupByDay(entries: AdminAuditLogEntry[]) {
  const groups: { label: string; entries: AdminAuditLogEntry[] }[] = [];

  for (const entry of entries) {
    const label = dayLabel(new Date(entry.createdAt));
    const last = groups[groups.length - 1];

    if (last?.label === label)
      last.entries.push(entry);
    else
      groups.push({ label, entries: [entry] });
  }

  return groups;
}

function AuditValue({ entity, field, value, previous }: {
  entity: AdminEntity;
  field: string;
  value: AdminAuditValue;
  previous?: boolean;
}) {
  if (value === null || value === "")
    return <span className="text-muted/70 italic">empty</span>;

  const text = fieldKind(entity, field) === "enum" && typeof value === "string" ? humanize(value) : String(value);

  return (
    <span className={clsx(
      "rounded-[7px] px-1.5 py-0.5 break-words",
      previous ? "bg-white/[0.03] text-muted line-through decoration-muted/50" : "bg-white/[0.07] text-white"
    )}>
      {text}
    </span>
  );
}

function ChangeList({ entity, changes }: { entity: AdminEntity; changes: AdminAuditChanges }) {
  const entries = Object.entries(changes);

  // The sentence already names a lone field ("changed @orpheus's email"), so it needs no label of its own.
  if (entries.length === 1) {
    const [[field, change]] = entries;

    return (
      <p className="flex min-w-0 flex-wrap items-center gap-1.5 text-sm leading-relaxed">
        <AuditValue entity={entity} field={field} value={change.from} previous />
        <span aria-label="changed to" className="text-muted">→</span>
        <AuditValue entity={entity} field={field} value={change.to} />
      </p>
    );
  }

  return (
    <dl className="grid grid-cols-[minmax(0,8.5rem)_minmax(0,1fr)] gap-x-4 gap-y-2 text-sm">
      {entries.map(([field, change]) => (
        <div key={field} className="contents">
          <dt className="pt-0.5 text-muted">{fieldLabel(entity, field)}</dt>
          <dd className="flex min-w-0 flex-wrap items-center gap-1.5 leading-relaxed">
            <AuditValue entity={entity} field={field} value={change.from} previous />
            <span aria-label="changed to" className="text-muted">→</span>
            <AuditValue entity={entity} field={field} value={change.to} />
          </dd>
        </div>
      ))}
    </dl>
  );
}

function AuditEntry({ entry }: { entry: AdminAuditLogEntry }) {
  const href = targetHref(entry);
  const permission = isPermissionChange(entry);
  const time = new Date(entry.createdAt);

  const label = entry.targetLabel ?? `${ENTITY_NOUNS[entry.entity]} that no longer exists`;
  const target = href && entry.targetLabel
    ? <Link href={href} className="font-bold text-white decoration-white/30 underline-offset-4 hover:underline">{label}</Link>
    : <span className={clsx("font-bold", entry.targetLabel ? "text-white" : "text-muted")}>{label}</span>;

  return (
    <li className="flex gap-3.5 py-4">
      <span className={clsx(
        "flex size-8 shrink-0 items-center justify-center rounded-full",
        permission ? "bg-red/15 text-red" : "bg-white/[0.05] text-muted"
      )}>
        <Icon glyph={permission ? "private-outline" : ENTITY_ICONS[entry.entity]} size={18} aria-hidden />
      </span>

      <div className="flex min-w-0 flex-1 flex-col gap-2.5">
        <div className="flex items-baseline gap-3">
          <p className="min-w-0 flex-1 text-[15px] leading-snug text-smoke text-pretty">
            {entry.actor
              ? <Link href={`/admin/user/${entry.actor.id}`} className="font-bold text-white decoration-white/30 underline-offset-4 hover:underline">{entry.actor.displayName}</Link>
              : <span className="font-bold text-white">Server console</span>}
            {" "}
            {describe(entry, target)}
          </p>

          <span className="shrink-0 text-xs text-muted tabular-nums" title={time.toLocaleString()}>
            {time.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}
            <span className="sr-only"> (<TimeAgo date={entry.createdAt} />)</span>
          </span>
        </div>

        <ChangeList entity={entry.entity} changes={entry.changes} />
      </div>
    </li>
  );
}

function ScopeControl({ scopes, value, onChange }: {
  scopes: typeof SCOPES;
  value: Scope;
  onChange: (scope: Scope) => void;
}) {
  const reduceMotion = useReducedMotion();

  return (
    <div role="radiogroup" aria-label="Show" className="admin-field flex h-10 gap-0.5 rounded-[12px] p-1">
      {scopes.map(scope => {
        const selected = scope.id === value;

        return (
          <button
            key={scope.id}
            type="button"
            role="radio"
            aria-checked={selected}
            onClick={() => onChange(scope.id)}
            className={clsx(
              "relative cursor-pointer rounded-[9px] px-3 text-sm font-bold transition-colors duration-200",
              selected ? "text-white" : "text-muted hover:text-smoke"
            )}
          >
            {selected && (
              <motion.span
                layoutId="audit-scope-thumb"
                transition={reduceMotion ? { duration: 0 } : { type: "spring", visualDuration: 0.28, bounce: 0.12 }}
                className="admin-thumb absolute inset-0 rounded-[9px]"
              />
            )}
            <span className="relative">{scope.label}</span>
          </button>
        );
      })}
    </div>
  );
}

/**
 * Changes made by administrators, newest first, as a timeline that reads in sentences: who did what to whom, and
 * exactly which values moved. Optionally limited to one entity, as on a user's admin page.
 */
export function AuditLog({ entity, entityId, pageSize = 25 }: {
  entity?: AdminEntity;
  entityId?: string;
  pageSize?: number;
}) {
  const [scope, setScope] = useState<Scope>("all");
  const [entries, setEntries] = useState<AdminAuditLogEntry[] | null>(null);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const request = useRef(0);

  const scopes = entity ? SCOPES.filter(s => s.id === "all" || (s.id === "permissions" && entity === "user")) : SCOPES;

  const load = useCallback(async (nextPage: number) => {
    const id = ++request.current;
    setError(null);

    const filter = scope === "permissions"
      ? { entity: entity ?? "user", permissionChangesOnly: true }
      : { entity: scope === "all" ? entity : scope, permissionChangesOnly: false };

    try {
      const res = await api.admin.auditLog({ ...filter, entityId, page: nextPage, pageSize });
      if (id !== request.current)
        return;

      if (!res.ok) {
        setError(res.message);
        return;
      }

      setEntries(prev => nextPage === 1 || !prev ? res.data.entries : [...prev, ...res.data.entries]);
      setTotal(res.data.total);
      setPage(nextPage);
    }
    catch {
      if (id === request.current)
        setError("Couldn't load the audit log. Check your connection and try again.");
    }
  }, [scope, entity, entityId, pageSize]);

  useEffect(() => {
    setEntries(null);
    void load(1);
  }, [load]);

  async function loadMore() {
    setIsLoadingMore(true);
    await load(page + 1);
    setIsLoadingMore(false);
  }

  const remaining = entries ? total - entries.length : 0;

  return (
    <div className="admin-root flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-3 pb-2">
        {scopes.length > 1 && <ScopeControl scopes={scopes} value={scope} onChange={setScope} />}

        {entries && (
          <span className="ml-auto text-sm text-muted tabular-nums">
            {total.toLocaleString()} {total === 1 ? "change" : "changes"}
          </span>
        )}
      </div>

      {error && (
        <div className="flex items-center justify-between gap-3 rounded-[12px] bg-red/10 px-4 py-3 text-sm text-red">
          {error}
          <button type="button" onClick={() => load(1)} className="cursor-pointer font-bold hover:underline">Try again</button>
        </div>
      )}

      <Skeleton data={error ? [] : entries} sample={SAMPLE_AUDIT_LOG} label="Loading admin history">
        {list => list.length === 0
          ? (!error && (
            <p className="py-10 text-center text-sm text-muted">
              {scope === "all" ? "No admin has changed anything here yet." : "Nothing matches this filter."}
            </p>
          ))
          : (
            <div className="flex flex-col">
              {groupByDay(list).map(group => (
                <section key={group.label} aria-label={group.label} className="group/day">
                  <h3 className="pt-5 pb-1 text-xs font-bold text-muted group-first/day:pt-1">
                    {group.label}
                  </h3>
                  <ol className="divide-y divide-(--admin-line)">
                    {group.entries.map(entry => <AuditEntry key={entry.id} entry={entry} />)}
                  </ol>
                </section>
              ))}
            </div>
          )}
      </Skeleton>

      {remaining > 0 && (
        <button
          type="button"
          onClick={loadMore}
          disabled={isLoadingMore}
          className="admin-control mx-auto mt-3 h-10 cursor-pointer rounded-[12px] px-4 text-sm font-bold text-smoke transition-[filter,color,transform] duration-200 hover:text-white hover:brightness-125 active:scale-[0.97] disabled:opacity-50"
        >
          {isLoadingMore ? "Loading…" : `Show ${Math.min(remaining, pageSize)} more`}
        </button>
      )}
    </div>
  );
}
