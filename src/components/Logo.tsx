import React from 'react';

interface LogoProps {
  size?: number;
  className?: string;
}

/**
 * Placeholder "M" wordmark SVG component.
 * Keep synchronized with public/icon.svg and run `npm run icons:generate` when swapping.
 */
export const Logo: React.FC<LogoProps> = ({ size = 32, className = '' }) => {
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
      <rect width="512" height="512" rx="112" fill="#0D7A5F" />
      <path
        d="M128 368V144h52l76 118 76-118h52v224h-48V228l-66 102h-28l-66-102v140h-48z"
        fill="#FFFFFF"
      />
    </svg>
  );
};
