import React, { useId } from 'react';

interface LogoProps {
  size?: number;
  className?: string;
}

/**
 * Refined Mali architectural "M" emblem.
 * Synchronized with public/icon.svg and scripts/generate-pwa-icons.mjs.
 */
export const Logo: React.FC<LogoProps> = ({ size = 32, className = '' }) => {
  const uid = useId().replace(/:/g, '');
  const bgGradId = `mali-bg-${uid}`;
  const sheenGradId = `mali-sheen-${uid}`;

  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 512 512"
      width={size}
      height={size}
      fill="none"
      aria-label="Mali logo"
      className={className}
    >
      <defs>
        <linearGradient id={bgGradId} x1="48" y1="32" x2="464" y2="480" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#129977" />
          <stop offset="55%" stopColor="#0D7A5F" />
          <stop offset="100%" stopColor="#064E3B" />
        </linearGradient>
        <linearGradient id={sheenGradId} x1="128" y1="64" x2="384" y2="448" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#FFFFFF" stopOpacity="0.22" />
          <stop offset="100%" stopColor="#FFFFFF" stopOpacity="0" />
        </linearGradient>
      </defs>

      {/* Deep emerald squircle */}
      <rect width="512" height="512" rx="120" fill={`url(#${bgGradId})`} />
      <rect
        x="10"
        y="10"
        width="492"
        height="492"
        rx="110"
        stroke={`url(#${sheenGradId})`}
        strokeWidth="4"
      />

      {/* Left architectural wing */}
      <path
        d="M118 368V158c0-8 6-14 14-14h42l82 114v74l-88-124v160h-50Z"
        fill="#FFFFFF"
      />

      {/* Right layered wing */}
      <path
        d="M394 368V158c0-8-6-14-14-14h-42l-82 114v74l88-124v160h50Z"
        fill="#D1FAE5"
      />

      {/* Center crest node */}
      <path d="M256 122l28 28-28 28-28-28 28-28Z" fill="#6EE7B7" />
    </svg>
  );
};
