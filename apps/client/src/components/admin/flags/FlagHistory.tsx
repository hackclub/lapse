import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import type { FlagChangeEntry } from "@hackclub/lapse-api";

import { api } from "@/api";
import { AdminButton, ErrorNote } from "@/components/admin/flags/controls";
import { TimeAgo } from "@/components/TimeAgo";

const ACTIONS: Record<string, string> = {
  "created": "created",
  "updated": "edited",
  "archived": "archived",
  "restored": "restored",
  "reshuffled": "reshuffled",
  "deleted": "deleted",
  "override-set": "pinned a user on",
  "override-removed": "unpinned a user from",
  "experiment-start": "started the experiment on",
  "experiment-end": "ended the experiment on",
  "experiment-restart": "restarted the experiment on",
};

function render(value: unknown): string {
  return typeof value === "string" ? value : JSON.stringify(value);
}

/** The top-level fields that differ between two snapshots. */
function changedFields(before: unknown, after: unknown): { field: string; from: unknown; to: unknown }[] {
  const a = (before && typeof before === "object" ? before : {}) as Record<string, unknown>;
  const b = (after && typeof after === "object" ? after : {}) as Record<string, unknown>;

  return [...new Set([...Object.keys(a), ...Object.keys(b)])]
    .filter(field => JSON.stringify(a[field]) !== JSON.stringify(b[field]))
    .map(field => ({ field, from: a[field], to: b[field] }));
}

export function FlagHistory({ entity, entityKey, refreshKey = 0 }: {
  entity?: "flag" | "cohort";
  entityKey?: string;
  refreshKey?: number;
}) {
  const [entries, setEntries] = useState<FlagChangeEntry[] | null>(null);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (nextPage: number) => {
    setError(null);

    try {
      const res = await api.admin.flags.history({ entity, key: entityKey, page: nextPage, pageSize: 25 });
      if (!res.ok) {
        setError(res.message);
        return;
      }

      setEntries(prev => nextPage === 1 || !prev ? res.data.entries : [...prev, ...res.data.entries]);
      setTotal(res.data.total);
      setPage(nextPage);
    }
    catch (err) {
      console.error("(admin/flags) couldn't load history", err);
      setError("Couldn't load the history.");
    }
  }, [entity, entityKey]);

  useEffect(() => {
    void load(1);
  }, [load, refreshKey]);

  if (entries?.length === 0)
    return <p className="text-sm text-muted">Nothing has changed yet.</p>;

  return (
    <div className="flex flex-col gap-2">
      <ErrorNote error={error} />

      <ol className="flex flex-col divide-y divide-white/[0.06]">
        {(entries ?? []).map(entry => (
          <li key={entry.id} className="flex flex-col gap-2 py-3">
            <p className="flex items-baseline gap-3 text-sm text-smoke">
              <span className="min-w-0 flex-1">
                {entry.actor
                  ? <Link href={`/admin/user/${entry.actor.id}`} className="font-bold text-white hover:underline">{entry.actor.displayName}</Link>
                  : <span className="font-bold text-white">Server console</span>}
                {" "}{ACTIONS[entry.action] ?? entry.action}{" "}
                <span className="font-mono text-[13px] text-white">{entry.entityKey}</span>
                {entry.entity === "cohort" && <span className="text-muted"> (cohort)</span>}
              </span>
              <span className="shrink-0 text-xs text-muted" title={new Date(entry.createdAt).toLocaleString()}>
                <TimeAgo date={entry.createdAt} />
              </span>
            </p>

            {entry.before !== null && entry.after !== null && (
              <dl className="grid grid-cols-[minmax(0,8rem)_minmax(0,1fr)] gap-x-4 gap-y-1 text-xs">
                {changedFields(entry.before, entry.after).map(change => (
                  <div key={change.field} className="contents">
                    <dt className="text-muted">{change.field}</dt>
                    <dd className="min-w-0 break-words font-mono">
                      <span className="text-muted line-through decoration-muted/50">{render(change.from)}</span>
                      {" → "}
                      <span className="text-white">{render(change.to)}</span>
                    </dd>
                  </div>
                ))}
              </dl>
            )}
          </li>
        ))}
      </ol>

      {entries && entries.length < total && (
        <div>
          <AdminButton onClick={() => void load(page + 1)}>Load more</AdminButton>
        </div>
      )}
    </div>
  );
}
