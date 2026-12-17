import type { Notif } from "./notify";
import type { Patches } from "./store";

// The existing cross-phone permission allows only new notifications.
// Keep the question here until its owner publishes an answer.
export type AskNote = Notif & { question: true; answered?: boolean };

export function askPatch(to: string, id: string, text: string, signature: string | null, at: number): Patches {
  const body = text.trim();
  if (!body || body.length > 300) throw new Error("Invalid question");
  return { [`phones/${to}/notifs/${id}`]: {
    app: "askfm", link: "askfm", question: true, title: signature || "Anonymous", body, at,
  } };
}

export function answerPatch(pid: string, id: string, note: AskNote, text: string, time: string): Patches {
  const a = text.trim();
  if (!a || note.answered) throw new Error("Invalid answer");
  const base = `phones/${pid}`;
  return {
    [`${base}/data/askfm/${id}`]: { q: note.body, from: note.title, a, time, likes: 0 },
    [`${base}/notifs/${id}/answered`]: true,
    [`${base}/notifs/${id}/seen`]: true,
  };
}
