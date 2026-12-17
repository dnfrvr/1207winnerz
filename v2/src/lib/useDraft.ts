import { useState } from "react";

// The owner component is keyed by the conversation or profile.
export function useDraft<T>(key: string, empty: T) {
  const [value, setValue] = useState<T>(() => {
    try {
      return JSON.parse(sessionStorage.getItem(key) ?? "null") ?? empty;
    } catch { return empty; }
  });
  function save(next: T) {
    setValue(next);
    try {
      if (next === "" || JSON.stringify(next) === "{}") sessionStorage.removeItem(key);
      else sessionStorage.setItem(key, JSON.stringify(next));
    } catch { /* Storage disabled or full. Keep editing in memory. */ }
  }
  return [value, save] as const;
}
