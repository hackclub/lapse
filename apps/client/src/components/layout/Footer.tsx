import NextImage from "next/image";
import { TimeAgo } from "@/components/TimeAgo";
import { Link } from "@/components/ui/Link";

import buildInfoJson from "@/generated/build-info.json";

const BUILD_INFO = buildInfoJson as {
  commitId: string;
  commitShort: string;
  buildDate: number;
  contributors: Array<{ name: string; github?: string }>;
};

function ContributorLink({ name, github }: { name: string; github?: string }) {
  if (github) {
    return (
      <a
        href={`https://github.com/${github}`}
        target="_blank"
        rel="nofollow noopener noreferrer"
        className="underline"
      >
        {name}
      </a>
    );
  }
  
  return <>{name}</>;
}

export function Footer() {
  const { commitShort, buildDate, contributors } = BUILD_INFO;

  const hasValidBuild = commitShort && commitShort !== "dev" && buildDate > 0;

  // Lookout's footer: the Hack Club flag over a line or two of small print, all of it quiet.
  return (
    <footer className="flex flex-col items-center gap-1.5 py-16 px-6 text-center text-xs text-faint">
      {/* The stock mark is a black flag with the wordmark in white, so the dark theme inverts it, as Lookout does. */}
      <a
        href="https://hackclub.com"
        target="_blank"
        rel="noopener noreferrer"
        className="block mb-2 opacity-70 transition-opacity hover:opacity-100"
      >
        <NextImage
          src="/images/hack-club-flag.svg"
          alt="Hack Club"
          width={110}
          height={38}
          className="block w-27.5 h-auto dark:invert"
        />
      </a>

      {contributors.length > 0 ? (
        <p className="text-muted">
          Made with <span className="text-red">❤︎</span> by{" "}
          {contributors.map((c, i) => (
            <span key={c.name}>
              {i > 0 && (i === contributors.length - 1 ? ", and " : ", ")}
              <ContributorLink name={c.name} github={c.github} />
            </span>
          ))}
          {" "}at Hack Club
        </p>
      ) : (
        <p className="text-muted">Made with <span className="text-red">❤︎</span> by teens at Hack Club</p>
      )}

      <p className="max-w-2xl">
        {hasValidBuild ? (
          <>
            Build{" "}
            <Link
              href={`https://github.com/hackclub/lapse/commit/${BUILD_INFO.commitId}`}
              content={commitShort}
              newTab
            />
            {" "}from <TimeAgo date={buildDate} /> ·{" "}
          </>
        ) : null}
        Report issues on <Link newTab href="https://github.com/hackclub/lapse" content="GitHub" /> ·{" "}
        <Link href="/stats" content="Stats" newTab={false} />
      </p>
    </footer>
  );
}
