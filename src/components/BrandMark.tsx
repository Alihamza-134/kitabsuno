import React from "react";

interface BrandMarkProps {
  size?: number;
  className?: string;
}

/**
 * KitabSuno official emblem: open book turning into acoustic soundwaves
 * with an amber-gold ribbon bookmark over deep literary emerald.
 */
export const BrandMark: React.FC<BrandMarkProps> = ({
  size = 32,
  className = "",
}) => {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 512 512"
      fill="none"
      aria-hidden="true"
      className={`shrink-0 select-none ${className}`}
    >
      <defs>
        <linearGradient
          id="ksMarkBg"
          x1="48"
          y1="24"
          x2="464"
          y2="488"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0%" stopColor="#148073" />
          <stop offset="100%" stopColor="#094F48" />
        </linearGradient>
        <linearGradient
          id="ksMarkGold"
          x1="196"
          y1="320"
          x2="228"
          y2="394"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0%" stopColor="#F59E0B" />
          <stop offset="100%" stopColor="#D97706" />
        </linearGradient>
      </defs>

      <rect width="512" height="512" rx="118" fill="url(#ksMarkBg)" />
      <rect
        x="24"
        y="24"
        width="464"
        height="464"
        rx="98"
        stroke="#99F6E4"
        strokeOpacity="0.16"
        strokeWidth="3"
      />

      <path
        d="M150 166H126C119.373 166 114 171.373 114 178V338C114 344.627 119.373 350 126 350H186"
        stroke="#F8F7F2"
        strokeWidth="18"
        strokeLinecap="round"
        strokeLinejoin="round"
      />

      <path
        d="M148 138C184 138 220 150 246 174V352C220 330 184 318 148 318V138Z"
        fill="#F8F7F2"
      />

      <path
        d="M196 322V388L212 374L228 388V326L196 322Z"
        fill="url(#ksMarkGold)"
      />

      <path
        d="M262 174C272 162 284 152 296 144C282 206 282 294 296 354C282 358 270 356 262 350V174Z"
        fill="#F8F7F2"
      />
      <path
        d="M234 346C248 358 272 362 294 352"
        stroke="#F8F7F2"
        strokeWidth="16"
        strokeLinecap="round"
      />

      <path
        d="M302 202C326 226 326 280 302 304"
        stroke="#F8F7F2"
        strokeWidth="20"
        strokeLinecap="round"
      />
      <path
        d="M332 174C370 214 370 292 332 332"
        stroke="#F8F7F2"
        strokeWidth="20"
        strokeLinecap="round"
      />
      <path
        d="M362 146C414 202 414 304 362 360"
        stroke="#F8F7F2"
        strokeWidth="20"
        strokeLinecap="round"
      />
    </svg>
  );
};
