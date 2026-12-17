import { useIncomingCount, useReading } from "../lib/useReading";
// Messages — iOS 6. Bulles brillantes bleues (iMessage) / vertes (SMS), en-têtes horodatés.
// Édition « fluide » : on écrit dans la barre du bas comme sur un vrai téléphone ; appui long
// sur une bulle → Modifier | Heure | Insérer après | Supprimer. Appui long sur une conversation
// → feuille d'actions (supprimer, marquer non lue). Rien n'est jamais effacé : corbeille.
import { useDraft } from "../lib/useDraft";
import { Fragment, useLayoutEffect, useEffect, useMemo, useRef, useState } from "react";
import { Route, Routes, useNavigate, useParams, useLocation } from "react-router-dom";
import { useCanEdit, useData, useValue, useWriter } from "../data/hooks";
import { orderBetween } from "../data/order";
import { type Notif, contactKey, localContactKey, findNpcThread, notifBody, notifPatch } from "../data/notify";
import type { Json, Patches } from "../data/store";
import { clockLabel, dayLabel, inboxLabel, loreBetween, loreNowMs, loreToMs, msToLore, parseDateField, stampLabel } from "../lib/loreTime";
import { useOS } from "../phone/common";
import { img } from "../lib/img";
import { canUpload, uploadImage } from "../lib/upload";
import { AppFrame, BackButton, LORE_DATE_DEFAULT } from "../phone/IOSChrome";
import { ActionSheet, Callout, PromptAlert, useLongPress, type SheetAction } from "../phone/Sheets";
import { Glyph } from "../kit/glyph";
import { mdiImageMultipleOutline, mdiMagnify, mdiAccount, mdiCamera, mdiMessagePlus, mdiSend, mdiSquareEditOutline, mdiSwapHorizontal, mdiTrashCan } from "@mdi/js";
import "./messages.css";

const PIDS = ["glinda", "eoghan", "drew", "elias"];
// Contacts sur Android en 2012 → bulles vertes (SMS) plutôt que bleues (iMessage).
const ANDROID_CONTACTS = ["drew", "gwen", "nils", "abby", "hector", "matthew", "louis", "vicky", "james", "harry", "asra", "nayati", "sophie",
  "zoe", "tyrone", "ilya", "morgane"];

type Msg = { from: string; npcName?: string | null; text?: string; img?: string; time?: string; ts?: number; order?: number; deleted?: boolean; readAt?: number };
// Champs éphémères de l'entrée de boîte de chaque membre : lu jusqu'à (ms lore), en train d'écrire (ms réelles).
type Presence = { readAt?: number; typing?: number; npcTyping?: number };
const TYPING_MS = 12_000;
type Thread = { isGroup?: boolean; deleted?: boolean; kind: "pair" | "group" | "local"; members?: Record<string, boolean>; name?: string; contact?: string | null };
type InboxEntry = { readAt?: number; contact?: string; threadId: string; unread?: boolean; isGroup?: boolean; deleted?: boolean; order?: number };

// ── données ──────────────────────────────────────────────────────────────────
const sortMsgs = (map: Record<string, Msg> | undefined) =>
  Object.entries(map ?? {}).filter(([, m]) => m && !m.deleted)
    .map(([id, m]) => [id, { ...m, ts: loreToMs(m.time) ?? 0 }] as [string, Msg & { ts: number }])
    .sort((a, b) => a[1].ts - b[1].ts || (a[1].order ?? 0) - (b[1].order ?? 0));

function useNames() {
  const { store } = useData();
  const [names, setNames] = useState<Record<string, { name: string; os?: string }>>({});
  useEffect(() => {
    const offs = PIDS.map((p) => store.subscribe(`phones/${p}/profile`, (v) => {
      const pr = (v ?? {}) as { name?: string; os?: string };
      setNames((n) => ({ ...n, [p]: { name: (pr.name ?? p).split(" ")[0], os: pr.os } }));
    }));
    return () => offs.forEach((o) => o());
  }, [store]);
  return names;
}

/** Dernier message de chaque fil (abonnement ciblé par fil). */
function useLastMessages(tids: string[]) {
  const { store } = useData();
  const [last, setLast] = useState<Record<string, (Msg & { ts: number }) | null>>({});
  const key = tids.join("|");
  useEffect(() => {
    const offs = tids.map((t) => store.subscribe(`threadMessages/${t}`, (v) => {
      const s = sortMsgs(v as Record<string, Msg> | undefined);
      setLast((l) => ({ ...l, [t]: s.length ? s[s.length - 1][1] : null }));
    }));
    return () => offs.forEach((o) => o());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [store, key]);
  return last;
}

/** Entrée de boîte de chaque membre du fil (accusés de lecture, « en train d'écrire »). */
function usePresence(tid: string, members: string[]) {
  const { store } = useData();
  const [p, setP] = useState<Record<string, Presence>>({});
  const key = members.join("|");
  useEffect(() => {
    const offs = members.map((m) => store.subscribe(`phones/${m}/inbox/${tid}`, (v) => setP((x) => ({ ...x, [m]: (v ?? {}) as Presence }))));
    return () => offs.forEach((o) => o());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [store, tid, key]);
  return p;
}

/** Boîte de réception = entrées du téléphone + fils du personnage, y compris les PNJ sans entrée. */
function useInbox(pid: string) {
  const inbox = useValue<Record<string, InboxEntry>>(`phones/${pid}/inbox`);
  const threads = useValue<Record<string, Thread>>("threads");
  return useMemo(() => {
    const rows = new Map<string, InboxEntry>();
    for (const [tid, e] of Object.entries(inbox ?? {})) if (e) rows.set(tid, { ...e, threadId: e.threadId ?? tid });
    // Une entrée existante, même dans la corbeille, reste prioritaire.
    // Reconstituer uniquement la vue évite de réécrire les données pendant la synchronisation.
    for (const [tid, t] of Object.entries(threads ?? {})) {
      if (!t?.members?.[pid] || t.deleted || rows.has(tid)) continue;
      rows.set(tid, { threadId: tid, isGroup: t.kind === "group" || !!t.isGroup });
    }
    return { rows: [...rows.entries()], threads: threads ?? {} };
  }, [inbox, threads, pid]);
}

const contactOf = (pid: string, e: InboxEntry, t: Thread | undefined, names: Record<string, { name: string }>) => {
  if (e.contact) return e.contact;
  if (t?.name) return t.name;
  const others = Object.keys(t?.members ?? {}).filter((m) => m !== pid);
  return others.map((o) => names[o]?.name ?? o).join(", ") || t?.contact || "Inconnu";
};

const isSms = (contact: string, t: Thread | undefined, pid: string, names: Record<string, { os?: string }>) => {
  if (t?.kind === "pair") return Object.keys(t.members ?? {}).some((m) => m !== pid && names[m]?.os === "android");
  // Groupe avec au moins un Android (Drew) : iOS 6 passe tout le groupe en SMS/MMS → vert.
  if (t?.kind === "group") return Object.keys(t.members ?? {}).some((m) => m !== pid && names[m]?.os === "android");
  const c = contact.toLowerCase();
  return ANDROID_CONTACTS.some((n) => c.includes(n));
};

// ── app ──────────────────────────────────────────────────────────────────────
export default function MessagesApp({ pid }: { pid: string }) {
  return (
    <Routes>
      <Route index element={<Inbox pid={pid} trash={false} />} />
      <Route path="trash" element={<Inbox pid={pid} trash />} />
      <Route path="new" element={<NewConversation pid={pid} />} />
      <Route path=":tid" element={<Conversation pid={pid} />} />
    </Routes>
  );
}

function Inbox({ pid, trash }: { pid: string; trash: boolean }) {
  const { rows, threads } = useInbox(pid);
  const { session } = useData();
  const drafts = useMemo(() => {
    const found = new Map<string, string>();
    try {
      for (const key of Object.keys(sessionStorage)) {
        if (!key.startsWith('["sms",')) continue;
        const [, uid, phone, tid, sender, after] = JSON.parse(key);
        if (uid !== session.uid || phone !== pid || after || (sender !== pid && session.role !== "mdj" && sender !== "npc")) continue;
        const text = JSON.parse(sessionStorage.getItem(key) ?? "null");
        if (typeof text === "string" && text.trim() && (sender === pid || !found.has(tid))) found.set(tid, text.trim());
      }
    } catch { /* private browsing */ }
    return found;
  }, [pid, session.uid, session.role]);
  const names = useNames();
  const canEdit = useCanEdit(pid);
  const { write } = useWriter(pid);
  const nav = useNavigate();
  const lore = useValue<string>("meta/loreDate") || LORE_DATE_DEFAULT;
  const today = loreNowMs(lore);
  const last = useLastMessages(rows.map(([t]) => t));
  const [sheet, setSheet] = useState<{ tid: string; e: InboxEntry; contact: string } | null>(null);

  const inboxNotes = useValue<Record<string, Notif>>(`phones/${pid}/notifs`);
  const [filter, setFilter] = useState("");
  const [expanded, setExpanded] = useState<string | null>(null);
  const query = contactKey(filter);
  const visible = rows.filter(([, e]) => !!e.deleted === trash)
    .sort((a, b) => (last[b[0]]?.ts ?? 0) - (last[a[0]]?.ts ?? 0));
  // Keep the original routes, unread flags and actions for each separate history.
  const groups = new Map<string, typeof rows>();
  for (const row of visible) {
    const [tid, e] = row;
    const t = threads[tid];
    const contact = contactOf(pid, e, t, names);
    const key = contactKey(contact);
    if (query && !key.includes(query) && !contact.toLowerCase().includes(filter.trim().toLowerCase())) continue;
    const local = !trash && t?.kind === "local" && !e.isGroup && !t.isGroup;
    const group = local ? "contact:" + localContactKey(pid, contact) : "thread:" + tid;
    const existing = groups.get(group);
    if (existing) existing.push(row);
    else groups.set(group, [row]);
  }
  // Hide only empty duplicates once another history for that contact is confirmed.
  for (const [key, items] of groups) {
    if (items.length > 1 && items.some(([id]) => last[id])) {
      groups.set(key, items.filter(([id, entry]) => last[id] !== null || entry.unread));
    }
  }
  const trashCount = rows.filter(([, e]) => e.deleted).length;

  const entryPatch = (tid: string, field: string, value: Json | undefined): Patches => {
    const base = `phones/${pid}/inbox/${tid}`;
    // Écrire seulement le champ concerné pour préserver lecture et frappe des fils récupérés.
    return { [`${base}/${field}`]: value };
  };

  const actions = (s: NonNullable<typeof sheet>): SheetAction[] => trash
    ? [{ label: "Restore", onPress: () => write(entryPatch(s.tid, "deleted", null)) }]
    : [
        { label: s.e.unread ? "Mark as read" : "Mark as unread", onPress: () => write(entryPatch(s.tid, "unread", !s.e.unread)) },
        { label: "Delete conversation", destructive: true, onPress: () => write(entryPatch(s.tid, "deleted", true)) },
      ];

  return (
    <AppFrame
      title={trash ? "Deleted" : "Messages"}
      left={<BackButton to={trash ? `/${pid}/messages` : `/${pid}/home`} label={trash ? "Messages" : "Home"} />}
      right={canEdit && !trash ? <NewButton onClick={() => nav("new")} /> : undefined}
    >
      <div className="msg-filter">
        <input type="search" aria-label="Search contacts" placeholder="Search contacts" value={filter}
          onChange={e => {
            setFilter(e.target.value);
            const body = e.currentTarget.closest(".app-body");
            if (body) body.scrollTop = 0;
          }} />
      </div>
      {!query && !trash && trashCount > 0 && (
        <button className="msg-trash-row" onClick={() => nav("trash")}><Glyph i={mdiTrashCan} size={18} /> <span style={{ flex: 1 }}>Deleted conversations</span>{trashCount} ›</button>
      )}
      <ul className="msg-list">
        {Array.from(groups, ([key, items]) => {
          const open = expanded === key;
          const renderRow = ([tid, e]: typeof rows[number], primary: boolean) => {
            const contact = contactOf(pid, e, threads[tid], names);
            const lm = last[tid];
            return <InboxRow key={tid} contact={contact} draft={!trash && canEdit ? drafts.get(tid) : undefined}
              unread={primary && !open ? items.some(([, item]) => item.unread) : !!e.unread} dim={trash}
              when={lm ? inboxLabel(lm.ts, today) : ""} preview={lm ? lm.text || (lm.img ? "Photo" : "") : ""}
              onOpen={() => nav(`/${pid}/messages/${tid}`, { state: {
                unreadMessages: Object.values(inboxNotes ?? {}).filter(n => n?.thread === tid && !n.seen && n.msg).map(n => n.msg),
              } })}
              onLong={canEdit ? () => setSheet({ tid, e, contact }) : undefined} />;
          };
          return <Fragment key={key}>
            {renderRow(items[0], true)}
            {items.length > 1 && <li><button className="msg-history" aria-expanded={open}
              onClick={() => setExpanded(open ? null : key)}>
              {open ? "Hide earlier conversations" : `Earlier conversations (${items.length - 1})`}
            </button></li>}
            {open && items.slice(1).map(row => renderRow(row, false))}
          </Fragment>;
        })}
        {!groups.size && <li className="msg-empty">{query ? "No matching contacts" : trash ? "No deleted conversations." : "No messages."}</li>}
      </ul>
      {sheet && <ActionSheet title={sheet.contact} actions={actions(sheet)} onClose={() => setSheet(null)} />}
    </AppFrame>
  );
}

/** Bouton « nouveau message » : icône de composition (iOS 6) / bulle + (Jelly Bean). */
function NewButton({ onClick }: { onClick: () => void }) {
  const os = useOS();
  return (
    <button className="barbtn icon-btn" aria-label="New message" onClick={onClick}>
      <Glyph i={os === "ios" ? mdiSquareEditOutline : mdiMessagePlus} size={os === "ios" ? 20 : 24} />
    </button>
  );
}

function InboxRow({ contact, draft, unread, dim, when, preview, onOpen, onLong }: {
  contact: string; draft?: string; unread: boolean; dim: boolean; when: string; preview: string; onOpen: () => void; onLong?: () => void;
}) {
  const lp = useLongPress(() => onLong?.());
  const os = useOS();
  return (
    <li>
      <button className={`msg-row ${dim ? "dim" : ""} ${unread ? "unread" : ""}`} {...(onLong ? lp.handlers : {})} onClick={() => { if (!lp.fired.current) onOpen(); }}>
        {os === "android"
          ? <span className="avatar"><Glyph i={mdiAccount} size={40} /></span>
          : <span className="dot">{unread && <i />}</span>}
        <span className="body">
          <span className="top"><span className="who">{contact}</span><span className="when">{when}</span></span>
          <span className="prev">{draft ? <><b className="msg-draft">Draft · </b>{draft}</> : preview}</span>
        </span>
        <span className="chev">›</span>
      </button>
    </li>
  );
}

// ── conversation ─────────────────────────────────────────────────────────────
function Conversation({ pid }: { pid: string }) {
  const { tid = "" } = useParams();
  return <ThreadView key={pid + "/" + tid} pid={pid} tid={tid} />;
}

function ThreadView({ pid, tid }: { pid: string; tid: string }) {
  const thread = useValue<Thread>(`threads/${tid}`);
  const entry = useValue<InboxEntry>(`phones/${pid}/inbox/${tid}`);
  const raw = useValue<Record<string, Msg>>(`threadMessages/${tid}`);
  const names = useNames();
  const canEditPhone = useCanEdit(pid);
  const { write } = useWriter(pid);
  const lore = useValue<string>("meta/loreDate") || LORE_DATE_DEFAULT;
  const msgs = useMemo(() => sortMsgs(raw), [raw]);
  const os = useOS();

  const contact = contactOf(pid, entry ?? { threadId: tid }, thread, names);
  const isLocal = thread?.kind === "local";
  const isGroup = thread?.kind === "group" || (!!entry?.isGroup && !isLocal);
  const sms = isSms(contact, thread, pid, names);
  // Le MDJ écrit et corrige au nom de n'importe quel membre, directement dans le téléphone.
  const { store, session } = useData();
  const mdj = session.role === "mdj";
  const canSend = canEditPhone && (isLocal || !!thread?.members?.[pid]);
  const canEditMsg = (m: Msg) => canEditPhone && (isLocal || m.from === pid || mdj);

  // Expéditeurs possibles : fil local → le perso ou son contact ; fil partagé → le perso (MDJ : tous les membres).
  const senders = isLocal ? [pid, "npc"] : mdj ? [pid, ...Object.keys(thread?.members ?? {}).filter((m) => m !== pid)] : [pid];
  const [senderIdx, setSenderIdx] = useState(0);
  const sender = senders[senderIdx % senders.length];
  const senderLabel = sender === "npc" ? contact : sender === pid ? "Me" : names[sender]?.name ?? sender;
  const [insertAfter, setInsertAfter] = useState<string | null>(null);
  const [callout, setCallout] = useState<{ id: string; x: number; y: number } | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [timeFor, setTimeFor] = useState<string | null>(null);

  // Snapshot before the phone marks notifications seen. Never move the divider on a live update.
  const location = useLocation();
  const notes = useValue<Record<string, Notif>>(`phones/${pid}/notifs`);
  const [pending] = useState(() => new Set<string>(location.state?.unreadMessages ?? []));
  const [divider, setDivider] = useState<string | null>();
  const unseen = useMemo(() => new Set(Object.values(notes ?? {})
    .filter(n => n?.thread === tid && !n.seen && n.msg).map(n => n.msg)), [notes, tid]);
  const firstUnread = divider !== undefined ? divider ?? undefined :
    msgs.find(([id, m]) => m.from !== pid && (pending.has(id) || unseen.has(id)))?.[0]
    ?? (entry?.unread ? msgs.find(([, m]) => m.from !== pid && !!entry.readAt && m.ts > entry.readAt)?.[0]
      ?? [...msgs].reverse().find(([, m]) => m.from !== pid)?.[0] : undefined);
  useLayoutEffect(() => {
    if (msgs.length && divider === undefined && (entry || notes || firstUnread)) setDivider(firstUnread ?? null);
  }, [msgs.length, entry, notes, firstUnread, divider]);
  const { scroller, follow, away, bottom, onScroll } = useReading(`sms/${pid}/${tid}`, msgs.length, firstUnread);
  const incomingCount = useIncomingCount(msgs, away, pid);
  const photos = useMemo(() => msgs.filter(([, m]) => !!m.img), [msgs]);
  const [gallery, setGallery] = useState(false);
  const [photo, setPhoto] = useState<string | null>(null);
  const previousTail = useRef<string>();
  useLayoutEffect(() => {
    const tail = previousTail.current;
    previousTail.current = msgs[msgs.length - 1]?.[0];
    if (!tail || follow.current || firstUnread || tail === previousTail.current) return;
    const i = msgs.findIndex(([id]) => id === tail);
    const incoming = i >= 0 && msgs.slice(i + 1).find(([, m]) => m.from !== pid);
    if (incoming) setDivider(incoming[0]);
  }, [msgs, firstUnread, pid]);
  const [search, setSearch] = useState<string | null>(null);
  const [index, setIndex] = useState(0);
  const query = search?.trim().toLowerCase();
  const matches = useMemo(() => query ? msgs.filter(([, m]) => m.text?.toLowerCase().includes(query)) : [], [msgs, query]);
  const position = Math.min(index, matches.length - 1);
  const spotlight = location.state?.spotlight as string | undefined;
  const hit = search === null && spotlight && msgs.some(([id]) => id === spotlight) ? spotlight : matches[position]?.[0];
  const selected = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!hit || !selected.current) return;
    follow.current = false;
    selected.current.scrollIntoView({ block: "center" });
  }, [hit, query, location.key]);

  // ── « Read 2:02 PM » / « Delivered » et « en train d'écrire » (iMessage seulement, comme en 2012).
  const members = Object.keys(thread?.members ?? {});
  const presence = usePresence(tid, isLocal ? [pid] : members);
  const imsg = !sms && os === "ios";
  const lastOther = useMemo(() => [...msgs].reverse().find(([, m]) => m.from !== pid)?.[1], [msgs, pid]);
  const myReadAt = presence[pid]?.readAt ?? 0;
  useEffect(() => {
    // Seul le joueur qui ouvre son propre téléphone « lit » (le MDJ qui passe ne déclenche pas d'accusé).
    if (session.phone !== pid || !lastOther?.ts || lastOther.ts <= myReadAt) return;
    void store.update({ [`phones/${pid}/inbox/${tid}/readAt`]: Math.max(loreNowMs(lore), lastOther.ts) });
  }, [session.phone, pid, tid, lastOther, myReadAt, lore, store]);

  const lastMsg = msgs[msgs.length - 1];
  const other = members.find((m) => m !== pid);
  const readMs = lastMsg && (isLocal ? lastMsg[1].readAt : other ? presence[other]?.readAt : undefined);
  const receipt = imsg && !isGroup && lastMsg?.[1].from === pid && editing !== lastMsg[0]
    ? (readMs && readMs >= lastMsg[1].ts ? `Read ${clockLabel(readMs)}` : "Delivered") : null;

  const [, tick] = useState(0);
  const typers = isLocal ? [presence[pid]?.npcTyping] : members.filter((m) => m !== pid).map((m) => presence[m]?.typing);
  const typingSeen = typers.some((t) => t && Date.now() - t < TYPING_MS);
  useEffect(() => {
    if (!typers.some(Boolean)) return;
    const iv = setInterval(() => tick((n) => n + 1), 2000);
    return () => clearInterval(iv);
  }, [typers.join("|")]); // eslint-disable-line react-hooks/exhaustive-deps
  // Only follow live activity if the reader was already at the bottom.
  useLayoutEffect(() => {
    if (follow.current && !insertAfter && !editing && search === null) bottom();
  }, [msgs, typingSeen, receipt, insertAfter, editing, search]);

  const typingPath = sender === "npc" ? `phones/${pid}/inbox/${tid}/npcTyping` : `phones/${sender}/inbox/${tid}/typing`;
  const typingRef = useRef<{ path: string; at: number }>({ path: typingPath, at: 0 });
  const setTyping = (on: boolean) => {
    const r = typingRef.current, now = Date.now();
    if (r.at && r.path !== typingPath) void store.update({ [r.path]: null }); // expéditeur changé en cours de frappe
    if (on ? r.path === typingPath && now - r.at < 4000 : !r.at) return; // une écriture toutes les 4 s au plus
    typingRef.current = { path: typingPath, at: on ? now : 0 };
    void store.update({ [typingPath]: on ? now : null });
  };
  useEffect(() => () => { const r = typingRef.current; if (r.at) void store.update({ [r.path]: null }); }, [store, tid]);

  const base = `threadMessages/${tid}`;
  const senderOf = (m: Msg) => (m.from === "npc" ? (m.npcName || contact) : names[m.from]?.name ?? m.from);

  const send = (text: string, photo?: string) => {
    const idx = insertAfter ? msgs.findIndex(([id]) => id === insertAfter) : msgs.length - 1;
    const prev = msgs[idx]?.[1], next = insertAfter ? msgs[idx + 1]?.[1] : undefined;
    let time: string;
    if (insertAfter) time = loreBetween(prev?.time, next?.time) ?? msToLore(loreNowMs(lore));
    else {
      const lastMs = prev ? loreToMs(prev.time) : null;
      time = msToLore(Math.max(loreNowMs(lore), (lastMs ?? 0) + 60_000));
    }
    const from = sender === "npc" ? { from: "npc", npcName: contact } : { from: sender };
    const id = `m_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    // Nouveau message à la fin du fil → notif (bannière, écran verrouillé, pastille) et « non lu » chez
    // chaque destinataire :
    // - fil partagé (à deux ou groupe des Winnerz) : tous les membres sauf l'expéditeur, que le message
    //   vienne d'un joueur ou du MDJ ;
    // - fil avec un PNJ : seulement quand le MDJ écrit au nom du contact.
    // Une insertion au milieu du fil (correction du passé) ne notifie personne.
    const told = insertAfter ? [] : !isLocal && thread?.members ? Object.keys(thread.members).filter((m) => m !== sender)
      : mdj && sender !== pid ? [pid] : [];
    const notif: Patches = {};
    const body = notifBody(text);
    const who = sender === "npc" ? contact : names[sender]?.name ?? sender;
    // Titre vu par chaque destinataire : nom du groupe (sa propre boîte peut le renommer), sinon l'expéditeur.
    for (const m of told) Object.assign(notif, notifPatch(m, isGroup
      ? { app: "messages", title: String(store.peek(`phones/${m}/inbox/${tid}/contact`) ?? "") || thread?.name || contact, body: body ? `${who}: ${body}` : `${who}:`, ...(photo ? { attach: 1 } : {}), link: `messages/${tid}`, thread: tid, msg: id }
      : { app: "messages", title: who, body, ...(photo ? { attach: 1 } : {}), link: `messages/${tid}`, thread: tid, msg: id }),
      { [`phones/${m}/inbox/${tid}/unread`]: true, [`phones/${m}/inbox/${tid}/deleted`]: null });
    if (!insertAfter) { setSearch(null); bottom(); }
    write({ [`${base}/${id}`]: { ...from, text, ...(photo ? { img: photo } : {}), time, order: orderBetween(prev?.order, next?.order) } as Json, ...notif });
    if (insertAfter) setInsertAfter(id);
  };

  const menuFor = (id: string, m: Msg): SheetAction[] => [
    { label: "Modifier", onPress: () => setEditing(id) },
    { label: "Heure", onPress: () => setTimeFor(id) },
    { label: "Insérer après", onPress: () => setInsertAfter(id) },
    // Conversation avec un PNJ : c'est au téléphone de dire si le contact a lu (« Read 2:02 PM »).
    ...(isLocal && imsg && m.from === pid && id === lastMsg?.[0]
      ? [{ label: m.readAt ? "Non lu" : "Lu", onPress: () => write({ [`${base}/${id}/readAt`]: m.readAt ? null : Math.max(loreNowMs(lore), loreToMs(m.time) ?? 0) }) }]
      : []),
    { label: "Supprimer", destructive: true, onPress: () => write({ [`${base}/${id}/deleted`]: true }) },
  ].filter((a) => canEditMsg(m) || a.label === "Insérer après");

  const draftKey = JSON.stringify(["sms", session.uid, pid, tid, sender, insertAfter]);
  let prevTs = 0;
  const android = os === "android";
  return (
    <AppFrame title={contact} left={<BackButton to={`/${pid}/messages`} label="Messages" />} bodyClass="conv-wrap"
      right={<>
        {photos.length > 0 && <button className="msg-find" aria-label="Shared photos" onClick={() => setGallery(true)}><Glyph i={mdiImageMultipleOutline} size={19} /></button>}
        <button className="msg-find" aria-label="Search messages" onClick={() => { setIndex(0); setSearch(search === null ? "" : null); }}><Glyph i={mdiMagnify} size={21} /></button></>}>
      {search !== null && <div className="msg-search">
        <input autoFocus type="search" placeholder="Search messages" aria-label="Search this conversation" value={search}
          onChange={e => { setSearch(e.target.value); setIndex(0); }}
          onKeyDown={e => {
            if (e.key === "Escape") setSearch(null);
            if (e.key === "Enter" && matches.length) setIndex((position + 1) % matches.length);
          }} />
        {query && <span aria-live="polite">{position + 1}/{matches.length}</span>}
        <button disabled={!matches.length} aria-label="Previous match" onClick={() => setIndex((position + matches.length - 1) % matches.length)}>↑</button>
        <button disabled={!matches.length} aria-label="Next match" onClick={() => setIndex((position + 1) % matches.length)}>↓</button>
        <button aria-label="Close search" onClick={() => setSearch(null)}>×</button>
      </div>}
      <div className="msg-viewport">
      <div className="conv" ref={scroller} onScroll={onScroll}>
        {msgs.map(([id, m], i) => {
          // iOS : en-tête horodaté après 1 h de silence. Android : pastille à chaque changement de jour.
          const showStamp = android ? (i === 0 || dayLabel(m.ts) !== dayLabel(prevTs)) : (i === 0 || m.ts - prevTs > 60 * 60_000);
          prevTs = m.ts;
          const mine = m.from === pid;
          const prevM = msgs[i - 1]?.[1];
          const showSender = isGroup && !mine && (!prevM || prevM.from !== m.from || prevM.npcName !== m.npcName);
          return (
            <div key={id} ref={hit === id ? selected : undefined} className={hit === id ? "msg-hit" : undefined}>
              {id === firstUnread && <div className="msg-unread" role="separator">New messages</div>}
              {showStamp && m.ts > 0 && (android
                ? <div className="day-pill"><span>{dayLabel(m.ts)}</span></div>
                : <div className="stamp">{stampLabel(m.ts)}</div>)}
              <div className={`line ${mine ? "me" : "them"}`}>
                {showSender && <span className="sender">{senderOf(m)}</span>}
                {editing === id
                  ? <BubbleEditor initial={m.text ?? ""} onCancel={() => setEditing(null)}
                      onSave={(t) => { setEditing(null); if (t !== (m.text ?? "")) write({ [`${base}/${id}/text`]: t }); }} />
                  : <Bubble m={m} mine={mine} sms={sms} selected={callout?.id === id || insertAfter === id}
                      onLong={canSend ? (x, y) => setCallout({ id, x, y }) : undefined} />}
                {android && m.ts > 0 && editing !== id && <span className="clock">{clockLabel(m.ts)}</span>}
              </div>
            </div>
          );
        })}
        {receipt && <div className="receipt">{receipt}</div>}
        {(imsg || isLocal) && typingSeen && <div className="line them"><div className="bubble them typing" aria-label="Typing"><i /><i /><i /></div></div>}
        {msgs.length === 0 && <div className="msg-empty">Aucun message</div>}
      </div>
      {away && <button className="msg-bottom" aria-label="Latest messages" onClick={() => { setSearch(null); bottom(); }}>↓{incomingCount > 0 && <b className="msg-count">{incomingCount}</b>}</button>}
      </div>
      {insertAfter && (
        <div className="insert-banner">
          <span>Insertion après « {(msgs.find(([id]) => id === insertAfter)?.[1].text ?? "").slice(0, 28)}… »</span>
          <button onClick={() => setInsertAfter(null)}>Terminer</button>
        </div>
      )}
      {canSend && (
        <Composer key={draftKey} draftKey={draftKey} pid={pid} sms={sms} onSend={send} onTyping={imsg ? setTyping : undefined}
          who={senders.length > 1 ? senderLabel : null} onToggleWho={() => setSenderIdx((i) => (i + 1) % senders.length)} />
      )}
      {gallery && <div className="msg-gallery" role="dialog" aria-label="Shared photos" onKeyDown={e => {
        if (e.key === "Escape") { e.preventDefault(); if (photo) setPhoto(null); else setGallery(false); }
      }}>
        <header><button autoFocus onClick={() => photo ? setPhoto(null) : setGallery(false)}>{photo ? "Photos" : "Done"}</button>
          <b>{photos.length} {photos.length === 1 ? "photo" : "photos"}</b></header>
        {photo ? <button className="msg-full" onClick={() => setPhoto(null)}><img src={img(photo)} alt="Shared photo" /></button>
          : <div className="msg-thumbs">{photos.map(([id, m]) =>
            <button key={id} onClick={() => setPhoto(m.img!)}><img loading="lazy" src={img(m.img!)} alt={m.time || "Shared photo"} /></button>
          )}</div>}
      </div>}
      {callout && (() => {
        const m = msgs.find(([id]) => id === callout.id)?.[1];
        return m ? <Callout x={callout.x} y={callout.y} items={menuFor(callout.id, m)} onClose={() => setCallout(null)} /> : null;
      })()}
      {timeFor && (() => {
        const m = msgs.find(([id]) => id === timeFor)?.[1];
        return (
          // Sélecteur date + heure (2012) ; enregistré au format lore « 6 oct, 2:30pm » que les Messages savent trier.
          <PromptAlert title="Heure du message" type="datetime-local" min="2012-01-01T00:00" max="2012-12-31T23:59"
            initial={parseDateField(m?.time ?? "")?.value || "2012-10-06T12:00"}
            validate={(v) => !!v} onClose={() => setTimeFor(null)}
            onOk={(v) => write({ [`${base}/${timeFor}/time`]: msToLore(new Date(v).getTime()) })} />
        );
      })()}
    </AppFrame>
  );
}

function Bubble({ m, mine, sms, selected, onLong }: { m: Msg; mine: boolean; sms: boolean; selected: boolean; onLong?: (x: number, y: number) => void }) {
  const lp = useLongPress((x, y) => onLong?.(x, y));
  const cls = `bubble ${mine ? `me ${sms ? "sms" : "imsg"}` : "them"} ${selected ? "selected" : ""}`;
  const handlers = onLong ? lp.handlers : {};
  // Comme sur iOS, la photo a sa propre bulle (au-dessus du texte s'il y en a).
  return (
    <>
      {m.img && <div className={`${cls} photo`} {...handlers}><img src={img(m.img)} alt="" loading="lazy" /></div>}
      {(m.text || !m.img) && <div className={cls} {...handlers}>{m.text}</div>}
    </>
  );
}

function BubbleEditor({ initial, onSave, onCancel }: { initial: string; onSave: (t: string) => void; onCancel: () => void }) {
  const [v, setV] = useState(initial);
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => { const el = ref.current; if (el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); } }, []);
  return (
    <>
      <div className="bubble editing"><textarea ref={ref} value={v} onChange={(e) => setV(e.target.value)} /></div>
      <div className="edit-actions"><button onClick={onCancel}>Cancel</button><button className="ok" onClick={() => onSave(v)}>OK</button></div>
    </>
  );
}

/** Bouton appareil photo : choisir une image, l'envoyer en ligne, puis l'envoyer dans le fil. */
function PhotoPicker({ pid, className, onPick, size }: { pid: string; className: string; onPick: (url: string) => void; size: number }) {
  const [busy, setBusy] = useState(false);
  if (!canUpload) return null;
  return (
    <label className={`${className} ${busy ? "busy" : ""}`} aria-label="Photo">
      <Glyph i={mdiCamera} size={size} />
      <input type="file" accept="image/*" hidden disabled={busy} onChange={async (e) => {
        const f = e.target.files?.[0]; e.target.value = "";
        if (!f) return;
        setBusy(true);
        try { onPick(await uploadImage(f, pid)); } catch { alert("Envoi de la photo impossible."); } finally { setBusy(false); }
      }} />
    </label>
  );
}

function Composer({ draftKey, pid, sms, onSend, onTyping, who, onToggleWho }: {
  draftKey: string; pid: string; sms: boolean; onSend: (t: string, photo?: string) => void; onTyping?: (on: boolean) => void; who: string | null; onToggleWho: () => void;
}) {
  const photo = (cls: string, size: number) => <PhotoPicker pid={pid} className={cls} size={size} onPick={(url) => onSend("", url)} />;
  const [text, setTextRaw] = useDraft(draftKey, "");
  const setText = (t: string) => { setTextRaw(t); onTyping?.(!!t.trim()); };
  const ref = useRef<HTMLTextAreaElement>(null);
  const submit = () => { const t = text.trim(); if (!t) return; onSend(t); setText(""); ref.current?.focus(); };
  useEffect(() => { const el = ref.current; if (el) { el.style.height = "auto"; el.style.height = `${Math.min(el.scrollHeight, 96)}px`; } }, [text]);
  const os = useOS();
  if (os === "android") return (
    <div className="composer">
      {who !== null && <button className="who-btn" onClick={onToggleWho} title="Changer l'expéditeur">{who} <Glyph i={mdiSwapHorizontal} size={13} /></button>}
      {photo("attach-holo", 24)}
      <textarea ref={ref} rows={1} value={text} placeholder="Text message"
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); submit(); } }} />
      <button className="send-holo" disabled={!text.trim()} onClick={submit} aria-label="Send"><Glyph i={mdiSend} size={26} /></button>
    </div>
  );
  return (
    <div className="composer">
      {who !== null && <button className="who-btn" onClick={onToggleWho} title="Changer l'expéditeur">{who} <Glyph i={mdiSwapHorizontal} size={13} /></button>}
      {photo("cam-btn", 18)}
      <textarea ref={ref} rows={1} value={text} placeholder={sms ? "Text Message" : "iMessage"}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); submit(); } }} />
      <button className={`send ${sms ? "sms" : ""}`} disabled={!text.trim()} onClick={submit}>Send</button>
    </div>
  );
}

// ── nouvelle conversation ────────────────────────────────────────────────────
function NewConversation({ pid }: { pid: string }) {
  const names = useNames();
  const threads = useValue<Record<string, Thread>>("threads") ?? {};
  const { write } = useWriter(pid);
  const { store } = useData();
  const nav = useNavigate();
  const [to, setTo] = useState("");
  const inbox = useValue<Record<string, InboxEntry>>(`phones/${pid}/inbox`);
  const existingLocal = findNpcThread(pid, to, threads, inbox);

  const openPair = (other: string) => {
    const existing = Object.entries(threads).find(([, t]) => t?.kind === "pair" && t.members?.[pid] && t.members?.[other]);
    if (existing) { write({ [`phones/${pid}/inbox/${existing[0]}/deleted`]: null }); nav(`/${pid}/messages/${existing[0]}`, { replace: true }); return; }
    const tid = `${pid}_${other}`;
    write({
      [`threads/${tid}`]: { kind: "pair", members: { [pid]: true, [other]: true } },
      [`phones/${pid}/inbox/${tid}`]: { threadId: tid, order: Date.now() },
    });
    nav(`/${pid}/messages/${tid}`, { replace: true });
  };
  const openLocal = (contact: string) => {
    if (existingLocal) {
      nav(`/${pid}/messages/${existingLocal}`, { replace: true });
      return;
    }
    const tid = store.newId("t");
    write({
      [`threads/${tid}`]: { kind: "local", members: { [pid]: true }, contact },
      [`phones/${pid}/inbox/${tid}`]: { threadId: tid, contact, order: Date.now() },
    });
    nav(`/${pid}/messages/${tid}`, { replace: true });
  };

  const q = to.trim().toLowerCase();
  const mains = PIDS.filter((p) => p !== pid && (!q || (names[p]?.name ?? p).toLowerCase().includes(q)));
  return (
    <AppFrame title="New message" left={<BackButton to={`/${pid}/messages`} label="Cancel" />}>
      <form className="to-field" onSubmit={(e) => { e.preventDefault(); if (to.trim()) openLocal(to.trim()); }}>
        To: <input autoFocus value={to} onChange={(e) => setTo(e.target.value)} placeholder="Contact name" />
      </form>
      <ul className="suggest">
        {mains.map((p) => (
          <li key={p}><button onClick={() => openPair(p)}>{names[p]?.name ?? p}<small>Conversation partagée avec son téléphone</small></button></li>
        ))}
        {to.trim() && !mains.some((p) => (names[p]?.name ?? "").toLowerCase() === q) && (
          <li><button onClick={() => openLocal(to.trim())}>{to.trim()}<small>{existingLocal ? "Open conversation" : "Nouveau contact (PNJ)"}</small></button></li>
        )}
      </ul>
    </AppFrame>
  );
}
