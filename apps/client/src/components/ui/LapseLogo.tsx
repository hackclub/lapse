import { useId } from "react";

/**
 * Lapse's app icon (`assets/icon.svg`) drawn inline. Its gradient tile and drop shadow are referenced by id, so each
 * copy gets ids of its own: shared ones resolve to whichever copy comes first in the page, and when that copy is
 * hidden (the header draws one per layout) the tile doesn't paint, leaving only the white hourglass.
 */
export function LapseLogo({ className }: { className?: string }) {
  const id = `lapse-logo-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const tile = `${id}-tile`;
  const shadow = `${id}-shadow`;

  return (
    <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 512 512" className={className} aria-hidden>
      <rect width="512" height="512" fill={`url(#${tile})`} rx="128" />
      <g filter={`url(#${shadow})`}>
        <path fill="#fff" d="M150 135.1c0-7.98 3.2-15.64 8.87-21.28a30.4 30.4 0 0 1 21.42-8.82H331.7c8.04 0 15.74 3.17 21.42 8.82A30 30 0 0 1 362 135.1v15.05c0 21.69-9.22 44.9-21.2 64.96a215 215 0 0 1-31.3 40.39 215 215 0 0 1 31.27 40.4c12 20.04 21.23 43.28 21.23 64.95v15.05c0 7.98-3.2 15.64-8.87 21.28a30.4 30.4 0 0 1-21.42 8.82H180.3a30.4 30.4 0 0 1-21.42-8.82A30 30 0 0 1 150 375.9v-15.05c0-21.69 9.22-44.9 21.2-64.96a215 215 0 0 1 31.3-40.39 216 216 0 0 1-31.27-40.4c-12-20.04-21.23-43.28-21.23-64.95z" />
      </g>
      <defs>
        <filter id={shadow} width="230.8" height="319.8" x="142.6" y="99.6" colorInterpolationFilters="sRGB" filterUnits="userSpaceOnUse">
          <feFlood floodOpacity="0" result="BackgroundImageFix" />
          <feColorMatrix in="SourceAlpha" result="hardAlpha" values="0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 127 0" />
          <feOffset dx="2" dy="4" />
          <feGaussianBlur stdDeviation="4.7" />
          <feComposite in2="hardAlpha" operator="out" />
          <feColorMatrix values="0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0.25 0" />
          <feBlend in2="BackgroundImageFix" result="effect1_dropShadow_1_2" />
          <feBlend in="SourceGraphic" in2="effect1_dropShadow_1_2" result="shape" />
        </filter>
        <linearGradient id={tile} x1="61" x2="469" y1="36" y2="491" gradientUnits="userSpaceOnUse">
          <stop stopColor="#fa7c40" />
          <stop offset="1" stopColor="#ec364f" />
        </linearGradient>
      </defs>
    </svg>
  );
}
