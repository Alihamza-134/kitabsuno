import { useCallback, useEffect, useState } from "react";
import type { DeviceVoiceStatus } from "../types/book";
import {
  inspectDeviceVoices,
  inspectDeviceVoicesAsync,
} from "../lib/ttsEngine";

export function useDeviceVoices() {
  const [status, setStatus] = useState<DeviceVoiceStatus>(() =>
    inspectDeviceVoices()
  );
  const [checking, setChecking] = useState(false);

  const recheck = useCallback(async () => {
    setChecking(true);
    try {
      const next = await inspectDeviceVoicesAsync(1200);
      setStatus(next);
      return next;
    } finally {
      setChecking(false);
    }
  }, []);

  useEffect(() => {
    void recheck();
    const onResume = () => {
      void recheck();
    };
    const onVisibility = () => {
      if (document.visibilityState === "visible") {
        void recheck();
      }
    };
    window.addEventListener("kitabsunoResume", onResume);
    document.addEventListener("visibilitychange", onVisibility);
    if ("speechSynthesis" in window) {
      window.speechSynthesis.addEventListener("voiceschanged", onResume);
    }
    return () => {
      window.removeEventListener("kitabsunoResume", onResume);
      document.removeEventListener("visibilitychange", onVisibility);
      if ("speechSynthesis" in window) {
        window.speechSynthesis.removeEventListener("voiceschanged", onResume);
      }
    };
  }, [recheck]);

  return { voiceStatus: status, checkingVoices: checking, recheckVoices: recheck };
}
