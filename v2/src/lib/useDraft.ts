import { useState } from "react";
import { useData } from "../data/hooks";

export function useDraft<T>(key: string, empty: T) {
  function read(): T {
    try { return JSON.parse(sessionStorage.getItem(key) ?? "null") ?? empty; }
    catch { return empty; }
  }
  const [state, setState] = useState(() => ({ key, value: read() }));
  // A sender or destination may change without remounting the composer.
  if (state.key !== key) setState({ key, value: read() });
  function save(next: T) {
    setState({ key, value: next });
    try {
      if (next === "" || next == null) sessionStorage.removeItem(key);
      else sessionStorage.setItem(key, JSON.stringify(next));
    } catch { /* Storage disabled or full. Keep editing in memory. */ }
  }
  return [state.value, save] as const;
}

export function useScopedDraft<T>(initial: T, ...parts: string[]) {
  const { session, store } = useData();
  return useDraft(JSON.stringify(["draft", store.kind, session.uid, ...parts]), initial);
}
