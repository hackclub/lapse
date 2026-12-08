import { useCallback, useEffect, useState } from "react";
import clsx from "clsx";
import Icon from "@hackclub/icons";
import type { DraftTimelapse } from "@hackclub/lapse-api";

import {
  type RecoverableItem,
  loadRecoverableItems,
  publishItem,
  discardItem,
} from "@/legacyRecovery";

import { useAuth } from "@/hooks/useAuth";
import { useDecryptedThumbnail } from "@/components/entity/ThumbnailImage";
import RootLayout from "@/components/layout/RootLayout";
import { LoadingModal } from "@/components/layout/LoadingModal";
import { ErrorModal } from "@/components/layout/ErrorModal";
import { Button } from "@/components/ui/Button";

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

/**
 * Decrypts and renders a draft's preview thumbnail (or a placeholder when the key isn't on this device).
 */
function DraftThumbnail({ draft }: { draft: DraftTimelapse }) {
  const { thumbnail, missingKey } = useDecryptedThumbnail({
    id: draft.id,
    url: draft.previewThumbnail,
    iv: draft.iv,
    deviceId: draft.deviceId,
    mimeType: "image/webp",
  });

  if (thumbnail)
    return <img src={thumbnail} alt="" className="w-full aspect-video rounded-md object-cover" />;

  return (
    <div className="w-full aspect-video rounded-md bg-sunken flex items-center justify-center">
      <Icon glyph={missingKey ? "private" : "clock-fill"} size={48} className="text-muted" />
    </div>
  );
}

function ItemThumbnail({ item }: { item: RecoverableItem }) {
  if (item.kind === "draft")
    return <DraftThumbnail draft={item.draft} />;

  return (
    <div className="w-full aspect-video rounded-md bg-sunken flex items-center justify-center">
      <Icon glyph="clock-fill" size={48} className="text-muted" />
    </div>
  );
}

/**
 * Full-page view for migrating legacy recordings - unfinished local (OPFS) recordings and uploaded-but-unpublished
 * drafts. The user selects which to keep (publish, as UNLISTED) or discard. Items are handled in batches and the
 * list refreshes after each action, so the user can leave and deal with the rest later (the homepage banner keeps
 * nudging them as long as anything's left).
 */
export function LegacyRecoveryView() {
  const auth = useAuth(true);

  const [items, setItems] = useState<RecoverableItem[] | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const userId = auth.currentUser?.id ?? null;

  const reload = useCallback(async () => {
    if (!userId)
      return;

    const next = await loadRecoverableItems(userId);
    setSelected(new Set());
    setItems(next);
  }, [userId]);

  useEffect(() => {
    reload();
  }, [reload]);

  function toggle(id: string) {
    setSelected(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  async function runOnSelection(
    verb: "publish" | "discard",
    action: (item: RecoverableItem) => Promise<void>,
  ) {
    if (!items) return;

    const chosen = items.filter(i => selected.has(i.id));
    if (chosen.length === 0) return;

    const failures: string[] = [];

    for (const [i, item] of chosen.entries()) {
      setBusy(`${verb === "publish" ? "Publishing" : "Discarding"} ${i + 1} of ${chosen.length}...`);
      try {
        await action(item);
      }
      catch (err) {
        failures.push(err instanceof Error ? err.message : `Couldn't ${verb} an item.`);
      }
    }

    setBusy(null);

    if (failures.length > 0)
      setError(`Some items couldn't be ${verb === "publish" ? "published" : "discarded"}:\n${[...new Set(failures)].join("\n")}`);

    await reload();
  }

  function handleKeep() {
    return runOnSelection("publish", publishItem);
  }

  function handleDiscard() {
    if (!window.confirm("Discard the selected recordings? This cannot be undone."))
      return;

    return runOnSelection("discard", discardItem);
  }

  const selectionCount = selected.size;

  return (
    <RootLayout showHeader title="Recover recordings">
      <div className="flex flex-col items-center px-6 sm:px-16 md:px-24 lg:px-32 py-8">
        <div className="flex flex-col gap-8 w-full max-w-3xl">
          <header className="flex items-center gap-4 w-full">
            <div className="p-2 border border-line rounded-md w-14 h-14 shrink-0 justify-center items-center flex">
              <Icon glyph="history" size={36} />
            </div>

            <div className="flex flex-col">
              <h1 className="font-semibold text-2xl sm:text-3xl">Recover old recordings</h1>
              <p className="text-muted sm:text-lg">
                These were recorded with an older version of Lapse. Pick the ones you want to keep - we'll publish
                them as unlisted - or discard the rest. You can come back to the others later.
              </p>
            </div>
          </header>

          {items === null ? (
            <p className="text-muted text-center py-12">Looking for recordings...</p>
          ) : items.length === 0 ? (
            <div className="flex flex-col items-center text-center gap-6 py-12">
              <Icon glyph="checkmark" size={64} className="text-green" />
              <div className="flex flex-col gap-1">
                <h2 className="font-semibold text-xl">You're all caught up</h2>
                <p className="text-muted">There are no more old recordings to recover.</p>
              </div>
              <Button href="/" kind="primary" icon="home">Back to home</Button>
            </div>
          ) : (
            <div className="flex flex-col gap-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                {items.map(item => {
                  const isSelected = selected.has(item.id);
                  return (
                    <div
                      key={item.id}
                      role="button"
                      tabIndex={0}
                      onClick={() => toggle(item.id)}
                      onKeyDown={(e) => e.key === "Enter" && toggle(item.id)}
                      className={clsx(
                        "relative flex flex-col items-center gap-3 p-4 w-full rounded-lg border overflow-hidden cursor-pointer transition-colors",
                        isSelected ? "border-accent bg-accent/10" : "border-line hover:bg-surface",
                        busy !== null && "opacity-50 pointer-events-none"
                      )}
                    >
                      <div className={clsx(
                        "absolute top-2 right-2 z-10 w-6 h-6 rounded-full border flex items-center justify-center",
                        isSelected ? "bg-accent border-accent" : "bg-canvas/80 border-line"
                      )}>
                        {isSelected && <Icon glyph="checkmark" size={20} className="text-white" />}
                      </div>

                      <ItemThumbnail item={item} />

                      <div className="flex flex-col items-center text-center gap-1">
                        <span className="font-semibold">
                          {item.kind === "opfs" ? "Unfinished recording" : (item.draft.name ?? "Untitled draft")}
                        </span>
                        <span className="text-sm text-muted">
                          {item.kind === "opfs" ? "On this device" : "Uploaded"} · {timeAgo(item.createdAt)}
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>

              <div className="flex gap-2 w-full">
                <button
                  onClick={handleKeep}
                  disabled={selectionCount === 0}
                  className="flex-1 bg-accent hover:bg-accent-hover disabled:opacity-50 disabled:cursor-not-allowed text-white font-semibold py-2 px-4 rounded-lg transition-colors cursor-pointer text-sm"
                >
                  Publish{selectionCount > 0 ? ` (${selectionCount})` : ""}
                </button>
                <button
                  onClick={handleDiscard}
                  disabled={selectionCount === 0}
                  className="flex-1 border border-red text-red hover:bg-red/10 disabled:opacity-50 disabled:cursor-not-allowed font-semibold py-2 px-4 rounded-lg transition-colors cursor-pointer text-sm"
                >
                  Discard{selectionCount > 0 ? ` (${selectionCount})` : ""}
                </button>
              </div>
            </div>
          )}
        </div>
      </div>

      <LoadingModal isOpen={busy !== null} title="Working" message={busy ?? ""} />

      <ErrorModal
        isOpen={!!error}
        setIsOpen={(open) => !open && setError(null)}
        message={error ?? ""}
        onClose={() => {}}
      />
    </RootLayout>
  );
}
