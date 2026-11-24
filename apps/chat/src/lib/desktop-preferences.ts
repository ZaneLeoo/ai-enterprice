import { useCallback, useEffect, useState } from "react";
import {
  getDesktopBridge,
  type DesktopPreferences,
  type DesktopPreferencesPatch,
} from "@/lib/desktop-bridge";

export function formatShortcutDisplay(shortcut: string): string {
  return shortcut.replace("CommandOrControl", "Ctrl").replaceAll("+", " + ");
}

export function useDesktopPreferences(): {
  preferences: DesktopPreferences | null;
  updating: boolean;
  updatePreferences: (patch: DesktopPreferencesPatch) => Promise<void>;
} {
  const bridge = getDesktopBridge();
  const [preferences, setPreferences] = useState<DesktopPreferences | null>(null);
  const [updating, setUpdating] = useState(false);

  useEffect(() => {
    if (!bridge?.getPreferences) return;
    let cancelled = false;
    void bridge
      .getPreferences()
      .then((loaded) => {
        if (!cancelled) setPreferences(loaded);
      })
      .catch(() => undefined);

    const unsubscribe = bridge.onPreferencesChanged?.((next) => {
      if (!cancelled) setPreferences(next);
    });
    return () => {
      cancelled = true;
      unsubscribe?.();
    };
  }, [bridge]);

  const updatePreferences = useCallback(
    async (patch: DesktopPreferencesPatch) => {
      if (!bridge?.updatePreferences) return;
      setUpdating(true);
      try {
        const next = await bridge.updatePreferences(patch);
        setPreferences(next);
      } catch {
        // Keep current snapshot on IPC failure.
      } finally {
        setUpdating(false);
      }
    },
    [bridge],
  );

  return { preferences, updating, updatePreferences };
}
