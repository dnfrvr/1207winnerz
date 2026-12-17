import { useLayoutEffect, useRef, useState } from "react";
import { useData } from "../data/hooks";

// Restore only once the messages have arrived. Zero is a valid saved position.
export function useReading(thread: string, count: number, unread?: string) {
  const { session, store } = useData();
  const key = JSON.stringify(["reading", store.kind, session.uid, thread]);
  const scroller = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const [away, setAway] = useState(false);
  const restored = useRef("");
  const remember = (top: number | null) => {
    try {
      if (top === null) sessionStorage.removeItem(key);
      else sessionStorage.setItem(key, String(top));
    } catch { /* session storage unavailable */ }
  };
  const bottom = () => {
    follow.current = true;
    setAway(false);
    const el = scroller.current;
    if (el) el.scrollTop = el.scrollHeight;
    // Do not discard a saved position during the initial empty Firebase render.
    if (count) remember(null);
  };
  const onScroll = () => {
    const el = scroller.current;
    if (!el || restored.current !== key) return;
    follow.current = el.scrollHeight - el.clientHeight - el.scrollTop <= 4;
    setAway(!follow.current);
    remember(follow.current ? null : el.scrollTop);
  };
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el || !count || restored.current === key) return;
    restored.current = key;
    let top: string | null = null;
    try { top = sessionStorage.getItem(key); } catch { /* private browsing */ }
    const marker = unread && el.querySelector<HTMLElement>(".msg-unread");
    if (top !== null) el.scrollTop = Number(top);
    else if (marker) el.scrollTop = marker.offsetTop - el.offsetTop - 24;
    else el.scrollTop = el.scrollHeight;
    onScroll();
  }, [key, count, unread]);
  return { scroller, follow, away, bottom, onScroll };
}

// Snapshot the last visible tail when leaving the bottom. Edits and typing never count.
export function useIncomingCount<T extends { from?: string }>(
  rows: [string, T][], away: boolean, me: string,
) {
  const [tail, setTail] = useState<string>();
  useLayoutEffect(() => {
    if (!away) setTail(undefined);
    else if (!tail) setTail(rows[rows.length - 1]?.[0]);
  }, [away, tail, rows]);
  const index = tail && away ? rows.findIndex(([id]) => id === tail) : -1;
  return index < 0 ? 0 : rows.slice(index + 1).filter(([, m]) => m.from !== me).length;
}

// Wait for the feed to fill before restoring an offset saved on a previous visit.
export function useFeedScroll(pid: string, page: string) {
  const { session, store } = useData();
  const key = JSON.stringify(["feed", store.kind, session.uid, pid, page]);
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    let top = 0;
    try { top = Number(sessionStorage.getItem(key)) || 0; } catch { /* private browsing */ }
    const observer = new MutationObserver(restore);
    function restore() {
      if (!el) return;
      el.scrollTop = top;
      if (el.scrollTop >= top - 1) observer.disconnect();
    }
    const save = () => {
      if (el.scrollTop < top && el.scrollTop === el.scrollHeight - el.clientHeight) return;
      observer.disconnect();
      top = el.scrollTop;
      try { sessionStorage.setItem(key, String(top)); } catch { /* private browsing */ }
    };
    observer.observe(el, { childList: true, subtree: true });
    restore();
    el.addEventListener("scroll", save);
    return () => { observer.disconnect(); el.removeEventListener("scroll", save); };
  }, [key]);
  return ref;
}
