import React, { useEffect, useRef, useState } from "react";
import { Check, Crop, RotateCw, RotateCcw, X } from "lucide-react";
import type { UiLanguage } from "../types/book";
import { t } from "../lib/i18n";
import { useRegisterBackDismiss } from "../lib/backNavigation";

interface CropBox {
  x: number; // 0..1 normalized
  y: number; // 0..1 normalized
  w: number; // 0..1 normalized
  h: number; // 0..1 normalized
}

interface ImageCropModalProps {
  isOpen: boolean;
  imageDataUrl: string;
  title: string;
  uiLanguage: UiLanguage;
  onConfirm: (croppedDataUrl: string) => void;
  onCancel: () => void;
}

type DragHandle = "move" | "nw" | "ne" | "sw" | "se" | null;

const MIN_CROP_SIZE = 0.12;

export const ImageCropModal: React.FC<ImageCropModalProps> = ({
  isOpen,
  imageDataUrl,
  title,
  uiLanguage,
  onConfirm,
  onCancel,
}) => {
  useRegisterBackDismiss(isOpen, onCancel);
  const [rotation, setRotation] = useState(0);
  const [rotatedDataUrl, setRotatedDataUrl] = useState(imageDataUrl);
  const [crop, setCrop] = useState<CropBox>({ x: 0.04, y: 0.04, w: 0.92, h: 0.92 });
  const [processing, setProcessing] = useState(false);

  const stageRef = useRef<HTMLDivElement | null>(null);
  const dragStateRef = useRef<{
    handle: DragHandle;
    startX: number;
    startY: number;
    initialCrop: CropBox;
  } | null>(null);

  useEffect(() => {
    setRotation(0);
    setCrop({ x: 0.04, y: 0.04, w: 0.92, h: 0.92 });
  }, [imageDataUrl, isOpen]);

  useEffect(() => {
    if (!isOpen || !imageDataUrl) return;
    if (rotation % 360 === 0) {
      setRotatedDataUrl(imageDataUrl);
      return;
    }

    let cancelled = false;
    const img = new Image();
    img.onload = () => {
      if (cancelled) return;
      const canvas = document.createElement("canvas");
      const rightAngle = Math.abs(rotation % 180) === 90;
      canvas.width = rightAngle ? img.height : img.width;
      canvas.height = rightAngle ? img.width : img.height;
      const ctx = canvas.getContext("2d");
      if (ctx) {
        ctx.translate(canvas.width / 2, canvas.height / 2);
        ctx.rotate((rotation * Math.PI) / 180);
        ctx.drawImage(img, -img.width / 2, -img.height / 2);
        setRotatedDataUrl(canvas.toDataURL("image/jpeg", 0.92));
      }
      canvas.width = 0;
      canvas.height = 0;
    };
    img.src = imageDataUrl;
    return () => {
      cancelled = true;
    };
  }, [imageDataUrl, rotation, isOpen]);

  if (!isOpen) return null;

  const clampCrop = (next: CropBox): CropBox => {
    const w = Math.max(MIN_CROP_SIZE, Math.min(1, next.w));
    const h = Math.max(MIN_CROP_SIZE, Math.min(1, next.h));
    const x = Math.max(0, Math.min(1 - w, next.x));
    const y = Math.max(0, Math.min(1 - h, next.y));
    return { x, y, w, h };
  };

  const handlePointerDown = (
    e: React.PointerEvent,
    handle: DragHandle
  ) => {
    e.stopPropagation();
    (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
    dragStateRef.current = {
      handle,
      startX: e.clientX,
      startY: e.clientY,
      initialCrop: { ...crop },
    };
  };

  const handlePointerMove = (e: React.PointerEvent) => {
    const drag = dragStateRef.current;
    const stage = stageRef.current;
    if (!drag || !stage) return;
    const rect = stage.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;

    const dx = (e.clientX - drag.startX) / rect.width;
    const dy = (e.clientY - drag.startY) / rect.height;
    const init = drag.initialCrop;

    if (drag.handle === "move") {
      setCrop(clampCrop({ ...init, x: init.x + dx, y: init.y + dy }));
      return;
    }

    let { x, y, w, h } = init;
    if (drag.handle === "nw") {
      const right = init.x + init.w;
      const bottom = init.y + init.h;
      x = Math.min(right - MIN_CROP_SIZE, Math.max(0, init.x + dx));
      y = Math.min(bottom - MIN_CROP_SIZE, Math.max(0, init.y + dy));
      w = right - x;
      h = bottom - y;
    } else if (drag.handle === "ne") {
      const bottom = init.y + init.h;
      w = Math.max(MIN_CROP_SIZE, Math.min(1 - init.x, init.w + dx));
      y = Math.min(bottom - MIN_CROP_SIZE, Math.max(0, init.y + dy));
      h = bottom - y;
    } else if (drag.handle === "sw") {
      const right = init.x + init.w;
      x = Math.min(right - MIN_CROP_SIZE, Math.max(0, init.x + dx));
      w = right - x;
      h = Math.max(MIN_CROP_SIZE, Math.min(1 - init.y, init.h + dy));
    } else if (drag.handle === "se") {
      w = Math.max(MIN_CROP_SIZE, Math.min(1 - init.x, init.w + dx));
      h = Math.max(MIN_CROP_SIZE, Math.min(1 - init.y, init.h + dy));
    }

    setCrop(clampCrop({ x, y, w, h }));
  };

  const handlePointerUp = () => {
    dragStateRef.current = null;
  };

  const handleConfirm = async () => {
    if (!rotatedDataUrl || processing) return;
    setProcessing(true);
    try {
      const img = new Image();
      const croppedUrl = await new Promise<string>((resolve) => {
        img.onload = () => {
          const sx = Math.round(crop.x * img.width);
          const sy = Math.round(crop.y * img.height);
          const sw = Math.max(32, Math.round(crop.w * img.width));
          const sh = Math.max(32, Math.round(crop.h * img.height));

          const canvas = document.createElement("canvas");
          canvas.width = sw;
          canvas.height = sh;
          const ctx = canvas.getContext("2d", { alpha: false });
          let out = rotatedDataUrl;
          if (ctx) {
            ctx.fillStyle = "#FFFFFF";
            ctx.fillRect(0, 0, sw, sh);
            ctx.drawImage(img, sx, sy, sw, sh, 0, 0, sw, sh);
            out = canvas.toDataURL("image/jpeg", 0.92);
          }
          canvas.width = 0;
          canvas.height = 0;
          resolve(out);
        };
        img.onerror = () => resolve(rotatedDataUrl);
        img.src = rotatedDataUrl;
      });
      onConfirm(croppedUrl);
    } finally {
      setProcessing(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/75 backdrop-blur-xs p-3 sm:p-5"
      role="dialog"
      aria-modal="true"
      aria-labelledby="crop-modal-title"
    >
      <div className="w-full max-w-2xl rounded-2xl bg-white dark:bg-[#141922] border border-slate-200 dark:border-slate-800 shadow-2xl overflow-hidden flex flex-col max-h-[92vh]">
        <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <Crop className="w-4 h-4 text-teal-700 dark:text-teal-300 shrink-0" />
            <div className="min-w-0">
              <h2
                id="crop-modal-title"
                className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate"
              >
                {t(uiLanguage, "cropImageTitle")}
              </h2>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                {title}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onCancel}
            aria-label={t(uiLanguage, "cancel")}
            className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-auto p-4 flex items-center justify-center bg-slate-900/95">
          <div
            ref={stageRef}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onPointerCancel={handlePointerUp}
            className="relative inline-block touch-none select-none max-h-[58vh]"
          >
            <img
              src={rotatedDataUrl}
              alt={title}
              draggable={false}
              className="block max-h-[58vh] max-w-full w-auto h-auto rounded-md"
            />

            {/* Dimmed backdrop via clip-path outside crop rectangle */}
            <div
              onPointerDown={(e) => handlePointerDown(e, "move")}
              style={{
                left: `${crop.x * 100}%`,
                top: `${crop.y * 100}%`,
                width: `${crop.w * 100}%`,
                height: `${crop.h * 100}%`,
                boxShadow: "0 0 0 9999px rgba(15, 23, 42, 0.52)",
              }}
              className="absolute border-2 border-[#E5F463] cursor-move rounded-xs"
            >
              {/* Corner handles */}
              {(["nw", "ne", "sw", "se"] as const).map((corner) => (
                <button
                  key={corner}
                  type="button"
                  aria-label={`Resize ${corner}`}
                  onPointerDown={(e) => handlePointerDown(e, corner)}
                  className={`absolute w-5 h-5 rounded-full bg-[#E5F463] border-2 border-slate-900 shadow-sm ${
                    corner === "nw"
                      ? "-top-2.5 -left-2.5 cursor-nwse-resize"
                      : corner === "ne"
                        ? "-top-2.5 -right-2.5 cursor-nesw-resize"
                        : corner === "sw"
                          ? "-bottom-2.5 -left-2.5 cursor-nesw-resize"
                          : "-bottom-2.5 -right-2.5 cursor-nwse-resize"
                  }`}
                />
              ))}
            </div>
          </div>
        </div>

        <div className="px-4 py-3 border-t border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2 bg-white dark:bg-[#141922]">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setRotation((r) => (r + 90) % 360)}
              className="min-h-[38px] px-3 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 flex items-center gap-1.5"
            >
              <RotateCw className="w-3.5 h-3.5" />
              <span>Rotate 90°</span>
            </button>
            <button
              type="button"
              onClick={() =>
                setCrop({ x: 0.02, y: 0.02, w: 0.96, h: 0.96 })
              }
              className="min-h-[38px] px-3 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 flex items-center gap-1.5"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>Full Page</span>
            </button>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onCancel}
              className="min-h-[38px] px-3.5 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-300"
            >
              {t(uiLanguage, "cancel")}
            </button>
            <button
              type="button"
              disabled={processing}
              onClick={() => void handleConfirm()}
              className="min-h-[38px] px-4 rounded-lg bg-[#0F766E] hover:bg-[#0D625B] text-white text-xs font-semibold flex items-center gap-1.5 disabled:opacity-60"
            >
              <Check className="w-3.5 h-3.5" />
              <span>{t(uiLanguage, "cropConfirm")}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
