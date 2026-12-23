import React from "react";
import appLogoUrl from "../assets/images/app_logo_icon_1798012179591.jpg";

interface BrandMarkProps {
  size?: number;
  className?: string;
}

/**
 * Official emblem: open book turning into acoustic soundwaves
 * with an amber-gold ribbon bookmark over deep literary emerald.
 */
export const BrandMark: React.FC<BrandMarkProps> = ({
  size = 32,
  className = "",
}) => {
  return (
    <img
      src={appLogoUrl}
      width={size}
      height={size}
      alt=""
      aria-hidden="true"
      referrerPolicy="no-referrer"
      style={{ width: `${size}px`, height: `${size}px` }}
      className={`shrink-0 select-none object-cover rounded-[22%] shadow-xs ${className}`}
    />
  );
};
