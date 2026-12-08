import { useEffect, useState } from "react";
import { useRouter } from "next/router";
import NextImage from "next/image";
import Icon from "@hackclub/icons";
import type { DraftTimelapse, Timelapse } from "@hackclub/lapse-api"
import { decryptData, fromHex } from "@hackclub/lapse-shared";
import clsx from "clsx";

import { deviceStorage } from "@/deviceStorage";
import { mediaFetch } from "@/safety";
import { useAdminView } from "@/hooks/useAdminView";
import { navigateTo } from "@/navigation";
import { isOptimizableImage } from "@/remoteImages";

import { ProfilePicture } from "@/components/entity/ProfilePicture"
import { TimeAgo } from "@/components/TimeAgo";
import { Duration } from "@/components/Duration";
import { AdminOnly, StatusBadge, timelapseStatus } from "@/components/ui/AdminOnly";

const thumbnailCache = new Map<string, string>();

export function TimelapseCard({ timelapse }: {
  timelapse: DraftTimelapse | Timelapse
}) {
  const router = useRouter();
  const adminView = useAdminView();
  // A published thumbnail isn't encrypted, so it can go straight into a pre-rendered page.
  const [thumb, setThumb] = useState<string | null>(timelapse.isDraft ? null : timelapse.thumbnailUrl);
  const [missingKey, setMissingKey] = useState(false);

  useEffect(() => {
    if (timelapse.isDraft) {
      // If this is a draft, the thumbnail is encrypted. We deliberately don't retry aggressively here: a missing
      // object (an orphaned draft whose bytes were never uploaded) or a blocked CDN would otherwise turn every card
      // into a retry storm. `mediaFetch` tolerates a single transient blip, and anything past that degrades to a
      // placeholder.
      (async () => {
        if (thumbnailCache.has(timelapse.previewThumbnail)) {
          setThumb(thumbnailCache.get(timelapse.previewThumbnail)!);
          return;
        }

        const device = await deviceStorage.getDevice(timelapse.deviceId);
        if (!device) {
          setMissingKey(true);
          return;
        }

        try {
          const res = await mediaFetch(timelapse.previewThumbnail);
          if (!res.ok) {
            return;
          }

          const encryptedThumb = await res.arrayBuffer();

          const url = URL.createObjectURL(
            new Blob([
              await decryptData(
                fromHex(device.passkey).buffer,
                fromHex(timelapse.iv).buffer,
                encryptedThumb
              )
            ], { type: "image/webp" })
          );

          thumbnailCache.set(timelapse.previewThumbnail, url);
          setThumb(url);
        }
        catch {
        }
      })();

      return;
    }

    // The timelapse is public, and thus the thumbnail is NOT encrypted.
    setThumb(timelapse.thumbnailUrl);
  }, [timelapse]);

  const isAdminOnly = !timelapse.isDraft && adminView.isAdminOnly(timelapse);
  const href = `/${timelapse.isDraft ? "draft" : "timelapse"}/${timelapse.id}`;

  // Lookout's SessionCard: a bordered surface with the thumbnail edge to edge on top and the details beneath.
  const card = (
    <article
      onClick={e => navigateTo(router, href, e)}
      onAuxClick={e => e.button === 1 && navigateTo(router, href, e)}
      role="button"
      className={clsx(
        "group flex flex-col h-full cursor-pointer overflow-hidden rounded-xl border border-line bg-surface",
        "transition-[scale,border-color] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] hover:border-line-strong active:scale-[0.99]"
      )}
    >
      <div role="img" className="relative w-full aspect-video bg-sunken overflow-hidden">
        {
          !thumb
            ? (
              <div className="w-full h-full flex items-center justify-center text-faint">
                <Icon glyph={missingKey ? "private" : "photo"} size={32} />
              </div>
            )
            : (
              <NextImage
                src={thumb}
                alt=""
                fill
                sizes="(min-width: 640px) 320px, 50vw"
                unoptimized={!isOptimizableImage(thumb)}
                className="block w-full h-full object-cover"
              />
            )
        }

        {!timelapse.isDraft && adminView.enabled && (
          <StatusBadge
            status={timelapseStatus(timelapse)}
            className="absolute top-2 right-2 shadow-[0_0_0_1px_rgb(0_0_0/0.1)]"
          />
        )}

        {!timelapse.isDraft && timelapse.duration > 0 && (
          <div className="absolute bottom-2 right-2 bg-black/70 text-white text-[11px] px-2 py-0.5 rounded-full font-semibold tabular-nums">
            <Duration seconds={timelapse.duration} />
          </div>
        )}
      </div>

      <div className="flex gap-2.5 w-full items-center p-3">
        { !timelapse.isDraft && <ProfilePicture user={timelapse.owner} size="sm" className="" /> }

        <div className="flex flex-col min-w-0 w-full">
          <h1 className="text-[13px] font-semibold text-fg truncate mb-0.5">{timelapse.name ?? "(untitled)"}</h1>
          <h2 className="text-[11px] text-faint flex gap-1 min-w-0">
            {
              !timelapse.isDraft
                ? (
                  <>
                    <span className="truncate">@{timelapse.owner.displayName}</span>
                    <span aria-hidden>·</span>
                    <TimeAgo date={timelapse.createdAt} className="shrink-0" />
                  </>
                ) : (
                  <>
                    Created <TimeAgo date={timelapse.createdAt} className="shrink-0" />
                  </>
                )
            }
          </h2>
        </div>
      </div>
    </article>
  );

  if (isAdminOnly)
    return <AdminOnly className="p-2 sm:max-w-84">{card}</AdminOnly>;

  return card;
}
