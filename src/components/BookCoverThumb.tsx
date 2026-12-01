import React from "react";
import type { Book } from "../types/book";

interface BookCoverThumbProps {
  book: Pick<Book, "title" | "sourceType" | "primaryLanguage" | "coverDataUrl">;
  className?: string;
}

export const BookCoverThumb: React.FC<BookCoverThumbProps> = ({
  book,
  className = "w-14 h-20",
}) => {
  if (book.coverDataUrl) {
    return (
      <div
        className={`relative overflow-hidden rounded-xl border border-[var(--ks-border)] bg-white shrink-0 ${className}`}
      >
        <img
          src={book.coverDataUrl}
          alt=""
          loading="lazy"
          className="w-full h-full object-cover object-top"
        />
      </div>
    );
  }

  const palette =
    book.primaryLanguage === "ur"
      ? "from-[#0F766E] to-[#084C46] text-white"
      : book.primaryLanguage === "ar"
        ? "from-[#1B4332] to-[#0E291E] text-amber-100"
        : book.primaryLanguage === "mixed"
          ? "from-[#1E3A5F] to-[#0F233D] text-white"
          : "from-[#334155] to-[#1E293B] text-white";

  const isRtl =
    book.primaryLanguage === "ur" ||
    book.primaryLanguage === "ar" ||
    book.primaryLanguage === "mixed";

  return (
    <div
      className={`relative overflow-hidden rounded-xl bg-gradient-to-br ${palette} p-2 flex flex-col justify-between border border-black/10 shrink-0 ${className}`}
      aria-hidden="true"
    >
      <div className="text-[8px] font-mono-tabular uppercase tracking-wider opacity-75">
        {book.sourceType}
      </div>
      <div
        dir={isRtl ? "rtl" : "ltr"}
        className={`text-[10px] leading-snug font-semibold line-clamp-3 ${
          isRtl ? "font-ui-rtl" : ""
        }`}
      >
        {book.title}
      </div>
      <div className="h-0.5 w-6 rounded-full bg-white/40" />
    </div>
  );
};
