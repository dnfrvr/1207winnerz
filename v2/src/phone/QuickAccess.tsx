import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { mdiApplication, mdiMagnify } from "@mdi/js";
import { useData, useValue } from "../data/hooks";
import { useScopedDraft } from "../lib/useDraft";
import { loreToMs } from "../lib/loreTime";
import { img } from "../lib/img";
import { Glyph } from "../kit/glyph";
import "./quick.css";

type View = { app: string; path: string };
type App = { id: string; name: string; icon?: string };
type Command = "home" | "back" | "recent" | "search";
const eventName = "uma:phone-key";
export const phoneKey = (pid: string, command: Command) =>
  window.dispatchEvent(new CustomEvent(eventName, { detail: { pid, command } }));
const Resume = createContext<View[]>([]);
export function useResume(pid: string, id: string) {
  return useContext(Resume).find(v => v.app === id)?.path ?? `/${pid}/${id}`;
}

export function QuickAccess({ pid, apps, children }: { pid: string; apps: App[]; children: ReactNode }) {
  const nav = useNavigate();
  const loc = useLocation();
  const app = loc.pathname.split("/")[2];
  const [history, save] = useScopedDraft<View[]>([], "navigation", pid);
  const [panel, show] = useState<"search" | "recent" | null>(null);
  const homeAt = useRef(0);
  const recent = history.filter(v => apps.some(a => a.id === v.app) && v.path.startsWith(`/${pid}/${v.app}`));
  useEffect(() => {
    show(null);
    if (!app || app === "home") return;
    const path = loc.pathname.endsWith("/new") ? `/${pid}/${app}` : loc.pathname;
    if (history[0]?.path !== path) save([{ app, path }, ...history.filter(v => v.app !== app)]);
  }, [loc.pathname]);

  useEffect(() => {
    function command(key: Command) {
      if (key === "home") {
        const now = Date.now();
        if (now - homeAt.current < 380) { homeAt.current = 0; show("recent"); return; }
        homeAt.current = now;
        show(null);
        if (app !== "home") nav(`/${pid}/home`);
      } else if (key === "back") {
        if (panel) show(null);
        else if (app === "home") nav(`/${pid}`);
        else nav(loc.pathname.split("/").length > 3 ? `/${pid}/${app}` : `/${pid}/home`);
      } else show(panel === key ? null : key);
    }
    function hardware(e: Event) {
      const data = (e as CustomEvent).detail;
      if (data.pid === pid) command(data.command);
    }
    function keyboard(e: KeyboardEvent) {
      if (e.defaultPrevented || e.repeat || e.isComposing || e.ctrlKey || e.metaKey || e.shiftKey) return;
      const target = e.target as HTMLElement;
      if (target.closest?.(".regie, .k-form, [role=dialog]:not(.qa-panel)")) return;
      if (e.key === "Escape" && panel) { e.preventDefault(); show(null); return; }
      if (target.closest?.("input,textarea,select,[contenteditable=true]")) return;
      if (e.key === "Escape") { e.preventDefault(); command("back"); return; }
      if (!e.altKey) return;
      const action = ({ KeyH: "home", KeyM: "recent", KeyS: "search" } as Record<string, Command>)[e.code];
      if (action) { e.preventDefault(); command(action); }
      else if (/^Digit[1-9]$/.test(e.code)) {
        const v = recent[Number(e.code.slice(-1)) - 1];
        if (v) { e.preventDefault(); show(null); nav(v.path); }
      }
    }
    window.addEventListener(eventName, hardware);
    window.addEventListener("keydown", keyboard);
    return () => { window.removeEventListener(eventName, hardware); window.removeEventListener("keydown", keyboard); };
  }, [pid, loc.pathname, panel, history, apps]);

  const open = (path: string, message?: string) => {
    show(null);
    nav(path, { state: message ? { spotlight: message } : null });
  };
  return <Resume.Provider value={recent}>
    {children}
    {panel && <div className="qa-panel" role="dialog" aria-label={panel === "recent" ? "Recent apps" : "Spotlight"}>
      <header><b>{panel === "recent" ? "Recent apps" : "Spotlight"}</b><button onClick={() => show(null)}>Done</button></header>
      {panel === "recent" ? <>
        <div className="qa-grid">
          {recent.map(({ app, path }, i) => {
            const item = apps.find(a => a.id === app)!;
            return <button key={app} onClick={() => open(path)} title={i < 9 ? `Alt + ${i + 1}` : item.name}>
              {item.icon ? <img src={img(item.icon)} alt="" /> : <Glyph i={mdiApplication} size={44} />}
              <span>{item.name}</span>
            </button>;
          })}
          {!recent.length && <p>No recent apps</p>}
        </div>
        <button className="qa-search" onClick={() => show("search")}><Glyph i={mdiMagnify} size={17} /> Spotlight</button>
        <small>Alt + H · Home　 Alt + M · Recents　 Alt + S · Search</small>
      </> : <Spotlight pid={pid} apps={apps} open={open} />}
    </div>}
  </Resume.Provider>;
}

type Entry = { name?: string; title?: string; phone?: string; body?: string; contact?: string; deleted?: boolean; members?: Record<string, boolean> };
type Sms = { text?: string; deleted?: boolean; time?: string };
type Records = Record<string, Entry>;
const fold = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
function Spotlight({ pid, apps, open }: { pid: string; apps: App[]; open: (path: string, message?: string) => void }) {
  const [query, setQuery] = useState("");
  const q = fold(query.trim());
  const { store } = useData();
  const notes = useValue<Records>(`phones/${pid}/data/notes`);
  const contacts = useValue<Records>(`phones/${pid}/data/contacts`);
  const inbox = useValue<Records>(`phones/${pid}/inbox`);
  const threads = useValue<Records>("threads");
  const ids = useMemo(() => Object.keys(threads ?? {}).filter(id =>
    threads?.[id]?.members?.[pid] && !threads[id].deleted && !inbox?.[id]?.deleted), [threads, inbox, pid]);
  const [texts, setTexts] = useState<Record<string, Record<string, Sms>>>({});
  const active = !!q && apps.some(a => a.id === "messages");
  useEffect(() => {
    if (!active) return;
    const offs = ids.map(id => store.subscribe(`threadMessages/${id}`, data =>
      setTexts(old => ({ ...old, [id]: (data ?? {}) as Record<string, Sms> }))));
    return () => offs.forEach(off => off());
  }, [store, ids, active]);
  const results: { section: string; title: string; sub?: string; path: string; message?: string }[] = [];
  const matches = (s?: string) => s && fold(s).includes(q);
  for (const a of apps) if (matches(a.name)) results.push({ section: "Applications", title: a.name, path: a.id });
  if (q) {
    for (const [id, c] of Object.entries(contacts ?? {})) {
      if (c && !c.deleted && (matches(c.name) || matches(c.phone))) results.push({ section: "Contacts", title: c.name || c.phone || "Contact", sub: c.phone, path: `${apps.some(a => a.id === "contacts") ? "contacts" : "phone"}/contact/${id}` });
    }
    for (const [id, n] of Object.entries(notes ?? {})) {
      if (n && !n.deleted && (matches(n.title) || matches(n.body))) results.push({ section: "Notes", title: n.title || "Note", sub: n.body, path: "notes/" + id });
    }
    const hits = [];
    if (active) for (const id of ids) {
      const t = threads![id];
      const title = inbox?.[id]?.contact || t.name || t.contact || Object.keys(t.members ?? {}).filter(m => m !== pid).join(", ");
      const path = "messages/" + id;
      if (matches(title)) results.push({ section: "Conversations", title, path });
      for (const [message, m] of Object.entries(texts[id] ?? {})) {
        if (m && !m.deleted && matches(m.text)) hits.push({ section: "Messages", title, path, message, sub: m.text, date: loreToMs(m.time) ?? 0 });
      }
    }
    results.push(...hits.sort((a,b) => b.date - a.date));
  }
  return <>
    <input autoFocus type="search" placeholder="Search phone" aria-label="Search phone" value={query} onChange={e => setQuery(e.target.value)}
      onKeyDown={e => { if (e.key === "Enter" && results[0]) open(`/${pid}/${results[0].path}`, results[0].message); }} />
    <div className="qa-results" key={q}>
      {results.map((r, i) => <div key={r.path + "/" + (r.message ?? "")}>
        {results[i-1]?.section !== r.section && <h3>{r.section}</h3>}
        <button onClick={() => open(`/${pid}/${r.path}`, r.message)}><b>{r.title}</b>{r.sub && <span>{r.sub}</span>}</button>
      </div>)}
      {!results.length && <p>No results</p>}
    </div>
  </>;
}
