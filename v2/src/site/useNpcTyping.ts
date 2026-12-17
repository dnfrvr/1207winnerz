import { useEffect, useRef } from "react";
import { useData } from "../data/hooks";

// Only an existing thread can show dots. Never create an empty inbox entry for a draft.
export function useNpcTyping(pid: string, tid?: string | null) {
  const { store, session } = useData();
  const path = tid && session.role === "mdj" ? `phones/${pid}/inbox/${tid}/npcTyping` : null;
  const last = useRef(0);
  const timeout = useRef<number>();
  const stop = () => {
    window.clearTimeout(timeout.current);
    if (path && last.current) void store.update({ [path]: null });
    last.current = 0;
  };
  useEffect(() => stop, [store, path]);
  return (active: boolean) => {
    if (!active || !path) return stop();
    const now = Date.now();
    if (now - last.current > 3500) {
      last.current = now;
      void store.update({ [path]: now });
    }
    window.clearTimeout(timeout.current);
    timeout.current = window.setTimeout(stop, 5000);
  };
}
