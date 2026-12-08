import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/router";
import clsx from "clsx";
import Icon from "@hackclub/icons";
import { Skeleton } from "skullet/react";

import { api } from "@/api";
import { useAuth } from "@/hooks/useAuth";
import { formatDurationLong } from "@/components/Duration";
import RootLayout from "@/components/layout/RootLayout";
import { ErrorModal } from "@/components/layout/ErrorModal";
import { Button, buttonClasses } from "@/components/ui/Button";
import { SAMPLE_ARCHIVED_DRAFTS, type ArchivedLookoutDraft } from "@/samples";

function timeAgo(timestamp: number): string {
  const seconds = Math.floor((Date.now() - timestamp) / 1000);
  if (seconds < 60) return "just now";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  return `${days}d ago`;
}

const READY_STATUSES = ["complete", "stopped", "compiling"];

function describe(draft: ArchivedLookoutDraft): string {
  if (draft.archivedReason === "session-gone")
    return `Lapse lost track of this ${timeAgo(draft.archivedAt)}`;

  return `Discarded ${timeAgo(draft.archivedAt)}`;
}

/**
 * Lookout recordings the user discarded (or that Lapse couldn't find on Lookout), with a way to bring each one back.
 * Restoring a finished recording goes straight to its publish page; an unfinished one returns to the drafts list,
 * where it can be continued.
 */
export function ArchivedRecordingsView() {
  const auth = useAuth(true);
  const router = useRouter();
  const [drafts, setDrafts] = useState<ArchivedLookoutDraft[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const userId = auth.currentUser?.id ?? null;

  const reload = useCallback(async () => {
    if (!userId)
      return;

    const res = await api.timelapse.getArchivedLookoutDrafts({});
    if (!res.ok) {
      setError(res.message);
      setDrafts([]);
      return;
    }

    setDrafts(res.data.drafts);
  }, [userId]);

  useEffect(() => {
    reload();
  }, [reload]);

  async function handleRestore(draft: ArchivedLookoutDraft) {
    setBusy(draft.id);

    try {
      const res = await api.timelapse.restoreLookoutDraft({ id: draft.id });
      if (!res.ok) {
        setError(res.message);
        return;
      }

      if (READY_STATUSES.includes(res.data.lookoutStatus)) {
        router.push(`/timelapse/publish/${res.data.draftId}`);
        return;
      }

      await reload();
    }
    finally {
      setBusy(null);
    }
  }

  return (
    <RootLayout showHeader title="Archived recordings">
      <div className="flex flex-col items-center px-4 sm:px-6 py-6">
        <div className="flex flex-col gap-6 w-full max-w-4xl">
          <header className="flex items-center gap-3.5 w-full">
            <div className="flex shrink-0 items-center justify-center size-11 rounded-xl bg-tint/10 text-muted">
              <Icon glyph="history" size={28} />
            </div>

            <div className="flex flex-col">
              <h1 className="font-bold text-xl">Archived recordings</h1>
              <p className="text-sm text-muted">
                Recordings you discarded end up here instead of being deleted. Restore one to publish it or keep
                recording.
              </p>
            </div>
          </header>

          {drafts !== null && drafts.length === 0 ? (
            <div className="flex flex-col items-center text-center gap-5 py-12 rounded-[14px] border border-dashed border-line-strong">
              <div className="flex items-center justify-center size-12 rounded-full bg-green/15 text-green">
                <Icon glyph="checkmark" size={32} />
              </div>
              <div className="flex flex-col gap-1">
                <h2 className="font-semibold text-base">Nothing in here</h2>
                <p className="text-sm text-muted">You haven't discarded any recordings.</p>
              </div>
              <Button href="/" kind="primary" icon="home">Back to home</Button>
            </div>
          ) : (
            <Skeleton data={drafts} sample={SAMPLE_ARCHIVED_DRAFTS} label="Loading archived recordings">
              {items => (
                <div className="grid grid-cols-1 min-[420px]:grid-cols-2 sm:grid-cols-[repeat(auto-fill,minmax(240px,1fr))] gap-3">
                  {items.map(draft => {
                    const gone = draft.lookoutStatus === null;

                    return (
                      <div
                        key={draft.id}
                        className={clsx(
                          "flex flex-col w-full rounded-xl border border-line bg-surface overflow-hidden transition-opacity",
                          busy !== null && "opacity-50 pointer-events-none"
                        )}
                      >
                        {draft.thumbnailUrl ? (
                          <img src={draft.thumbnailUrl} alt="" className="w-full aspect-video object-cover bg-sunken" />
                        ) : (
                          <div className="w-full aspect-video bg-sunken flex items-center justify-center">
                            <Icon glyph="clock-fill" size={36} className="text-faint" />
                          </div>
                        )}

                        <div className="flex flex-col gap-0.5 px-3 pt-3">
                          <span className="text-[13px] font-semibold">
                            {draft.trackedSeconds !== null ? formatDurationLong(draft.trackedSeconds) : "Unknown length"}
                          </span>
                          <span className="text-[11px] text-faint">
                            Recorded {timeAgo(draft.createdAt)} · {describe(draft)}
                          </span>
                        </div>

                        <button
                          onClick={() => handleRestore(draft)}
                          disabled={gone}
                          title={gone ? "Lookout doesn't seem to have this recording anymore" : undefined}
                          className={clsx(buttonClasses({ kind: gone ? "regular" : "primary", size: "sm", disabled: gone }), "m-3 mt-3")}
                        >
                          {busy === draft.id ? "Restoring..." : "Restore"}
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}
            </Skeleton>
          )}
        </div>
      </div>

      <ErrorModal
        isOpen={!!error}
        setIsOpen={(open) => !open && setError(null)}
        message={error ?? ""}
        onClose={() => {}}
      />
    </RootLayout>
  );
}
