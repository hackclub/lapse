import NextLink from "next/link";
import NextImage from "next/image";
import type { GetStaticProps } from "next";
import { useRouter } from "next/router";
import { useEffect, useState } from "react";
import clsx from "clsx";
import { Skeleton } from "skullet/react";
import { descending, formatDuration } from "@hackclub/lapse-shared";
import type { LeaderboardUserEntry, Timelapse } from "@hackclub/lapse-api";

import { Footer } from "@/components/layout/Footer";
import { Button } from "@/components/ui/Button";
import { TimelapseGrid } from "@/components/entity/TimelapseGrid";
import { ReadyToPublishShelf } from "@/components/lookout/ReadyToPublishShelf";
import { ShelfHeader } from "@/components/layout/ShelfHeader";

import { api } from "@/api";
import { isOptimizableImage } from "@/remoteImages";
import { serverApi, prefetch } from "@/serverApi";
import { useAuth } from "@/hooks/useAuth";
import { useCache } from "@/hooks/useCache";
import { useCachedApiCall } from "@/hooks/useCachedApiCall";
import RootLayout from "@/components/layout/RootLayout";
import { SAMPLE_LEADERBOARD, SAMPLE_RECENT } from "@/samples";

// The real list shows up to five projects, so the first skeleton does too.
const SAMPLE_TOP_PROJECTS = [
  { name: "lapse", time: "40h 12m", percentage: 1 },
  { name: "my-cool-website", time: "12h 5m", percentage: 0.3 },
  { name: "macropad", time: "6h 40m", percentage: 0.16 },
  { name: "dotfiles", time: "2h 10m", percentage: 0.05 },
  { name: "weekend-hackathon", time: "1h 2m", percentage: 0.03 }
];

type Props = {
  initialLeaderboard: { leaderboard: LeaderboardUserEntry[] } | null;
  initialRecent: { timelapses: Timelapse[] } | null;
};

// The shelves are the same for every signed-out visitor, so the CDN can serve them already filled in. Admins see more
// in "recent", which they still get from the client-side refetch.
export const getStaticProps: GetStaticProps<Props> = async () => {
  const [initialLeaderboard, initialRecent] = await Promise.all([
    prefetch(() => serverApi.global.weeklyLeaderboard({})),
    prefetch(() => serverApi.global.recentTimelapses({}))
  ]);

  return {
    props: { initialLeaderboard, initialRecent },
    revalidate: initialLeaderboard && initialRecent ? 60 : 10
  };
};

export default function Home({ initialLeaderboard, initialRecent }: Props) {
  const router = useRouter();
  const auth = useAuth(false);

  const reqLeaderboard = useCachedApiCall(() => api.global.weeklyLeaderboard({}), "leaderboard", initialLeaderboard);
  const reqRecent = useCachedApiCall(() => api.global.recentTimelapses({}), "recent", initialRecent);

  const [totalTimeCache, setTotalTimeCache] = useCache<string>("currentUserTotalTime");
  const [totalTime, setTotalTime] = useState<string | null>(null);
  const [topUserProjects, setTopUserProjects] = useState<{
    name: string,
    time: string,
    percentage: number // [0.0, 1.0], relative to top project. topUserProjects[0].percentage is always 1.0
  }[] | null>(null);

  const isAuthUnknown = auth.isLoading && !auth.currentUser;

  // Legacy recordings (unfinished OPFS captures or unpublished drafts) can no longer be recorded, only recovered.
  // The site-wide banner (see RootLayout) nudges the user to `/timelapse/recover` whenever they have any.

  useEffect(() => {
    (async () => {
      // The cached user shown while loading may carry an expired token, which would trip the global 401 redirect.
      if (!auth.currentUser || auth.isLoading)
        return;

      // Anything short of a list leaves the bars' skeleton up for good, so a failure has to settle on an empty one.
      let res: Awaited<ReturnType<typeof api.user.hackatimeProjects>>;
      try {
        res = await api.user.hackatimeProjects({});
      }
      catch (err) {
        console.error("(index.tsx) Could not fetch the user's Hackatime projects!", err);
        setTopUserProjects([]);
        return;
      }

      if (!res.ok) {
        console.error("(index.tsx) Could not fetch the user's Hackatime projects!", res);
        setTopUserProjects([]);
        return;
      }

      const sorted = res.data.projects
        .toSorted(descending(x => x.time))
        .slice(0, 5);

      setTopUserProjects(
        sorted.map(x => ({
          name: x.name,
          time: formatDuration(x.time),
          percentage: x.time / sorted[0].time
        }))
      );
    })();
  }, [auth.currentUser, auth.isLoading]);

  useEffect(() => {
    (async () => {
      if (!auth.currentUser || auth.isLoading)
        return;

      let res: Awaited<ReturnType<typeof api.user.getTotalTimelapseTime>>;
      try {
        res = await api.user.getTotalTimelapseTime({ id: auth.currentUser.id });
      }
      catch (err) {
        console.error("(index.tsx) Could not fetch the user's total timelapse time!", err);
        return;
      }

      if (!res.ok) {
        console.error("(index.tsx) Could not fetch the user's total timelapse time!", res);
        return;
      }

      const duration = formatDuration(res.data.time);
      setTotalTime(duration);
      setTotalTimeCache(duration);
    })();
  }, [auth.currentUser, auth.isLoading]);

  useEffect(() => {
    const { error } = router.query;

    if (error) {
      router.push(`/auth?error=${error}`);
    }
  }, [router.query, router]);

  return (
    <RootLayout showHeader={true}>
      <div className="w-full max-w-6xl mx-auto px-4 sm:px-6">
      <section className={clsx(
        "p-6 flex-col gap-8", // mobile
        "md:p-8 md:flex-row md:gap-10", // desktop
        "flex justify-between items-center w-full rounded-[14px] border border-line bg-surface" // all
      )}>
        <div className={clsx(
          "flex flex-col min-w-full", // mobile
          "md:flex-row md:w-2/3 md:items-center md:min-w-auto", // desktop
          "gap-6 content-center" // all
        )}>
          <NextImage
            src="/images/orpheus-time.png" alt=""
            width={1200} height={1200}
            className="w-24 h-24 shrink-0"
          />

          <Skeleton id="home-greeting" loading={isAuthUnknown}>
            {
              auth.currentUser ? (
                <h1 className="text-xl sm:text-2xl font-normal leading-snug text-muted text-pretty">
                  Hi, <b className="font-semibold text-fg sm:text-nowrap">@{auth.currentUser.displayName}</b>! <br />
                  { 
                    (totalTime || totalTimeCache)
                      ? (
                        <>
                          You've recorded a total of <br />
                          <b className="font-semibold text-fg sm:text-nowrap">{totalTime || totalTimeCache}</b> of timelapses so far.
                        </>
                      )
                      : (
                        <>
                          You haven't recorded any timelapses so far! <br />
                          Go change that!
                        </>
                      )
                  }
                </h1>
              ) : (
                <h1 className="text-xl sm:text-2xl font-normal leading-snug text-muted">
                  Welcome to <b className="font-semibold text-fg">Lapse</b>, Hack Club's timelapse time tracking tool!
                </h1>
              )
            }
          </Skeleton>
        </div>

        <Skeleton
          id="home-projects"
          loading={isAuthUnknown || (auth.currentUser !== null && topUserProjects === null)}
          className={clsx(
            "w-full", // mobile
            "md:w-1/3" // desktop
          )}
        >
          <div className="flex flex-col gap-2.5 content-around justify-end text-right text-sm">
            {
              auth.currentUser ? (
                (topUserProjects ?? SAMPLE_TOP_PROJECTS).map(x => (
                  <div key={x.name} className="flex gap-2.5">
                    <span className="text-nowrap text-muted">{x.name}</span>
                    <div className="w-full bg-sunken relative rounded-lg overflow-hidden h-6">
                      <div
                        style={{ width: `${x.percentage * 100}%` }}
                        className="bg-accent text-white absolute inset-y-0 left-0 flex items-center justify-end px-2.5 rounded-lg text-xs font-semibold tabular-nums"
                      >
                        {x.time}
                      </div>
                    </div>
                  </div>
                ))
              ) : (
                <div className="w-full h-full flex justify-end-safe items-center">
                  <Button href="/auth" className="px-10" kind="primary" icon="welcome">Sign in</Button>
                </div>
              )
            }
          </div>
        </Skeleton>
      </section>
      </div>

      <div className="flex flex-col gap-10 w-full max-w-6xl mx-auto px-4 sm:px-6 py-8">
        <ReadyToPublishShelf />

        <Skeleton id="home-leaderboard" data={reqLeaderboard} sample={SAMPLE_LEADERBOARD}>
          {lb => lb.leaderboard.length != 0 && (
            <section className="flex flex-col w-full">
              <ShelfHeader
                icon="/images/orpheus-cool.png"
                title="Leaderboard"
                description="These Hack Clubbers spent the most time documenting their work!"
              />

              <div className={clsx(
                "flex-wrap py-8", // mobile
                "sm:flex-nowrap md:py-10", // desktop
                "flex w-full gap-y-12", // all
                lb.leaderboard.length <= 2 ? "gap-x-12 sm:gap-32 justify-center sm:justify-start" : "gap-x-6 justify-around sm:justify-between"
              )}>
                {
                  lb.leaderboard.slice(0, 6).map((x, i) => (
                    <div
                      key={x.id}
                      className={clsx(
                        "flex flex-col sm:gap-1 justify-center items-center",
                        i === 3 && "min-[583px]:max-[1000px]:hidden",
                        i === 4 && "min-[583px]:max-[1400px]:hidden",
                        i === 5 && "max-[1500px]:hidden",
                      )}
                    >
                      <NextLink href={`/user/@${x.handle}`}>
                        <NextImage
                          src={x.pfp}
                          alt=""
                          width={120} height={120}
                          unoptimized={!isOptimizableImage(x.pfp)}
                          className={clsx(
                            "w-16 h-16", // mobile
                            "sm:w-24 sm:h-24", // desktop
                            "block rounded-full mb-2 border border-line transition-[filter] hover:brightness-90" // all
                          )}
                        />
                      </NextLink>

                      <div className="text-sm sm:text-base font-semibold">{x.displayName}</div>
                      <div className="text-xs text-faint text-center tabular-nums">{`${formatDuration(x.secondsThisWeek)} recorded`}<br/>this week</div>
                    </div>
                  ))
                }
              </div>
            </section>
          )}
        </Skeleton>

        <Skeleton id="home-recent" data={reqRecent} sample={SAMPLE_RECENT}>
          {recent => recent.timelapses.length != 0 && (
            <section className="flex flex-col w-full gap-4">
              <ShelfHeader
                icon="/images/orpheus-woah.png"
                title="Timelapses Being Created Now"
                description="See what other Hack Clubbers are up to"
              />

              <TimelapseGrid timelapses={recent.timelapses} />
            </section>
          )}
        </Skeleton>

        <Footer />
      </div>
    </RootLayout>
  );
}
