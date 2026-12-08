import type { SVGProps } from "react";

/*
  Recorder glyphs drawn in `currentColor`, so they follow the theme and the button they sit in. The shapes are
  Lookout's: two rounded bars for pause, a rounded square for stop and a dot for record.
*/

type GlyphProps = Omit<SVGProps<SVGSVGElement>, "viewBox"> & { size?: number };

export function PauseGlyph({ size = 16, ...props }: GlyphProps) {
  return (
    <svg aria-hidden width={size} height={size} viewBox="0 0 24 24" fill="currentColor" {...props}>
      <rect x="6" y="4.5" width="4.5" height="15" rx="1.25" />
      <rect x="13.5" y="4.5" width="4.5" height="15" rx="1.25" />
    </svg>
  );
}

export function StopGlyph({ size = 16, ...props }: GlyphProps) {
  return (
    <svg aria-hidden width={size} height={size} viewBox="0 0 24 24" fill="currentColor" {...props}>
      <rect x="5" y="5" width="14" height="14" rx="2.5" />
    </svg>
  );
}

export function RecordGlyph({ size = 16, ...props }: GlyphProps) {
  return (
    <svg aria-hidden width={size} height={size} viewBox="0 0 24 24" fill="currentColor" {...props}>
      <circle cx="12" cy="12" r="7" />
    </svg>
  );
}
