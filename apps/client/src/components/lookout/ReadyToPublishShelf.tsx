import { useState } from "react";
import NextImage from "next/image";
import { useRouter } from "next/router";
import { AnimatePresence, motion } from "motion/react";
import Icon from "@hackclub/icons";

import { usePausedDrafts, useReadyDrafts, type ReadyDraft } from "@/context/ReadyDraftsContext";
import { finishPausedDraft, formatTrackedTime, type PausedDraft } from "@/components/lookout/pausedDrafts";
import { ShelfHeader } from "@/components/layout/ShelfHeader";
import { TimeAgo } from "@/components/TimeAgo";
import { navigateTo } from "@/navigation";
import { isOptimizableImage } from "@/remoteImages";

import PauseIcon from "@/assets/icons/pause.svg";

/** Laid out like `TimelapseCard`, so it sits naturally above the feed - with a Publish badge where the duration would be. */
function ReadyCard({ draft, index }: {
  draft: ReadyDraft;
  index: number;
}) {
  const router = useRouter();
  const href = `/timelapse/publish/${draft.id}`;

  return (
    <motion.article
      layout
      initial={{ opacity: 0, y: 12 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, scale: 0.96 }}
      transition={{ type: "spring", stiffness: 320, damping: 30, delay: index * 0.05 }}
      onClick={e => navigateTo(router, href, e)}
      onAuxClick={e => e.button === 1 && navigateTo(router, href, e)}
      role="button"
      className="group flex flex-col gap-4 sm:gap-5 cursor-pointer sm:max-w-80"
    >
      <div role="img" className="relative w-full aspect-video rounded-lg sm:rounded-xl overflow-hidden">
        {draft.thumbnailUrl
          ? (
            <NextImage
              src={draft.thumbnailUrl}
              alt=""
              fill
              sizes="(min-width: 640px) 320px, 50vw"
              unoptimized={!isOptimizableImage(draft.thumbnailUrl)}
              className="block w-full h-full object-cover transition-all group-hover:brightness-75"
            />
          )
          : (
            <div className="bg-surface-hover w-full h-full flex items-center justify-center">
              <Icon glyph="clock" size={32} className="text-muted" />
            </div>
          )}

        {draft.compiling && (
          <div className="absolute bottom-1 left-1 sm:bottom-2 sm:left-2 flex items-center gap-1.5 bg-black/80 text-white text-xs sm:text-sm px-1 sm:px-1.5 py-0.5 rounded font-medium">
            <span className="w-1.5 h-1.5 rounded-full bg-yellow animate-pulse" />
            Finishing up
          </div>
        )}

        {draft.failed && (
          <div className="absolute bottom-1 left-1 sm:bottom-2 sm:left-2 flex items-center gap-1.5 bg-black/80 text-white text-xs sm:text-sm px-1 sm:px-1.5 py-0.5 rounded font-medium">
            <span className="w-1.5 h-1.5 rounded-full bg-red" />
            Video failed
          </div>
        )}

        {!draft.failed && (
          <div className="absolute bottom-1 right-1 sm:bottom-2 sm:right-2 bg-accent text-white text-xs sm:text-sm px-1.5 sm:px-2 py-0.5 rounded font-semibold transition-transform group-hover:scale-105">
            Publish
          </div>
        )}
      </div>

      <div className="flex flex-col w-full">
        <h1 className="font-semibold text-md leading-none sm:leading-normal sm:text-xl">Unpublished timelapse</h1>
        <h2 className="text-md sm:text-xl text-muted">
          Recorded <b><TimeAgo date={draft.createdAt} /></b>
        </h2>
      </div>
    </motion.article>
  );
}

/**
 * A recording that's paused rather than finished. Lookout has no thumbnail for it yet, and it has two ways forward,
 * so unlike `ReadyCard` the card itself isn't a link.
 */
function PausedCard({ draft, index }: {
  draft: PausedDraft;
  index: number;
}) {
  const router = useRouter();
  const [finishing, setFinishing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function finish() {
    setFinishing(true);
    setError(null);
    try {
      await finishPausedDraft(draft, router);
    }
    catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't finish the recording.");
      setFinishing(false);
    }
  }

  return (
    <motion.article
      layout
      initial={{ opacity: 0, y: 12 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, scale: 0.96 }}
      transition={{ type: "spring", stiffness: 320, damping: 30, delay: index * 0.05 }}
      className="flex flex-col gap-4 sm:gap-5 sm:max-w-80"
    >
      <div className="relative w-full aspect-video rounded-lg sm:rounded-xl overflow-hidden bg-surface-hover flex items-center justify-center">
        <PauseIcon width={40} height={40} className="opacity-60" />

        <div className="absolute bottom-1 left-1 sm:bottom-2 sm:left-2 flex items-center gap-1.5 bg-black/80 text-white text-xs sm:text-sm px-1 sm:px-1.5 py-0.5 rounded font-medium">
          <span className="w-1.5 h-1.5 rounded-full bg-yellow" />
          Paused
        </div>

        <div className="absolute bottom-1 right-1 sm:bottom-2 sm:right-2 bg-black/80 text-white text-xs sm:text-sm px-1.5 sm:px-2 py-0.5 rounded font-semibold">
          {formatTrackedTime(draft.trackedSeconds)}
        </div>
      </div>

      <div className="flex flex-col w-full gap-3">
        <div className="flex flex-col">
          <h1 className="font-semibold text-md leading-none sm:leading-normal sm:text-xl">Paused recording</h1>
          <h2 className="text-md sm:text-xl text-muted">
            Started <b><TimeAgo date={draft.createdAt} /></b>
          </h2>
        </div>

        <div className="flex gap-2">
          <button
            onClick={finish}
            disabled={finishing}
            className="flex-1 bg-accent hover:bg-accent-hover text-white font-semibold py-2 px-3 rounded-lg transition-colors cursor-pointer text-sm disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {finishing ? "Finishing..." : "Finish & publish"}
          </button>
          <button
            onClick={e => navigateTo(router, `/timelapse/create?draft=${draft.id}`, e)}
            disabled={finishing}
            className="flex-1 border border-line hover:bg-surface font-semibold py-2 px-3 rounded-lg transition-colors cursor-pointer text-sm disabled:opacity-50 disabled:cursor-not-allowed"
          >
            Resume
          </button>
        </div>

        {error && <p role="alert" className="text-sm text-red">{error}</p>}
      </div>
    </motion.article>
  );
}

function shelfDescription(ready: number, paused: number): string {
  if (paused === 0)
    return ready === 1
      ? "You've got a timelapse waiting - publish it to make it count!"
      : `You've got ${ready} timelapses waiting - publish them to make them count!`;

  const pausedPart = paused === 1 ? "a paused recording" : `${paused} paused recordings`;
  if (ready === 0)
    return `You've got ${pausedPart} - finish it up or pick up where you left off!`;

  const readyPart = ready === 1 ? "a timelapse" : `${ready} timelapses`;
  return `You've got ${pausedPart} and ${readyPart} waiting!`;
}

/** The home page's shelf of recordings that haven't been published - finished or paused. Absent when there are none. */
export function ReadyToPublishShelf() {
  const ready = useReadyDrafts() ?? [];
  const paused = usePausedDrafts() ?? [];

  return (
    <AnimatePresence initial={false}>
      {ready.length + paused.length > 0 && (
        <motion.section
          key="ready-shelf"
          initial={{ opacity: 0, height: 0 }}
          animate={{ opacity: 1, height: "auto" }}
          exit={{ opacity: 0, height: 0 }}
          transition={{ type: "spring", stiffness: 260, damping: 32 }}
          className="flex flex-col w-full overflow-hidden"
        >
          <div className="flex flex-col gap-12 pb-12 md:pb-20">
            <ShelfHeader
              icon="/images/orpheus-time.png"
              title="Ready to Publish"
              description={shelfDescription(ready.length, paused.length)}
            />

            <div className="grid grid-cols-2 sm:grid-cols-[repeat(auto-fill,22rem)] justify-between w-full gap-4 sm:gap-y-12">
              <AnimatePresence mode="popLayout">
                {paused.map((draft, i) => <PausedCard key={draft.id} draft={draft} index={i} />)}
                {ready.map((draft, i) => <ReadyCard key={draft.id} draft={draft} index={paused.length + i} />)}
              </AnimatePresence>
            </div>
          </div>
        </motion.section>
      )}
    </AnimatePresence>
  );
}
