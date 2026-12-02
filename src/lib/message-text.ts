/**
 * Message text (docs/PLAN.md §11l, 12b): reference numbers that become links,
 * and @mentions. Pure functions, shared by the server and the browser.
 *
 * A message stays plain text. Links are worked out when it is read: the server
 * looks up each number-like token (ACK, PAY, OUN, DEF, REG) and returns the
 * ones that exist, with where they lead.
 */

/**
 * Anything shaped like an OGSERC number: slash-separated parts ending in a
 * year and a serial, e.g. OGSERC/ACK/2026/00012, OGSERC/PAY/2026/00003,
 * OGSERC/OUN/2026/0004, OGSERC/REG/2026/D-GEN/0001. The ACK prefix is an admin
 * setting, so the leading parts are not fixed; the database decides what is real.
 */
const REFERENCE = /(?<![A-Za-z0-9/-])[A-Za-z][A-Za-z0-9-]*(?:\/[A-Za-z0-9-]+)*?\/\d{4}\/(?:[A-Za-z]+-[A-Za-z]+\/)?\d{4,5}(?![A-Za-z0-9/])/g;

/** Every number-like token in a text, upper-cased, once each. */
export function referenceCandidates(text: string): string[] {
  return [...new Set([...text.matchAll(REFERENCE)].map((m) => m[0].toUpperCase()))];
}

export type MentionPerson = { id: string; name: string };

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const mentionPattern = (name: string, flags = "giu") => new RegExp(`(?<![\\p{L}\\p{N}@])@${escape(name)}(?![\\p{L}\\p{N}])`, flags);

/** The people whose "@Full Name" appears in the text. */
export function mentionsIn(text: string, people: MentionPerson[]): string[] {
  return people.filter((p) => p.name.trim() && mentionPattern(p.name, "iu").test(text)).map((p) => p.id);
}

export type Segment = { kind: "text"; text: string } | { kind: "link"; text: string; href: string } | { kind: "mention"; text: string; userId: string };

/**
 * The text cut into plain runs, links (only the numbers in `links`, keyed by the
 * upper-cased number) and mentions (only the people given).
 */
export function segments(text: string, links: Record<string, string> = {}, mentions: MentionPerson[] = []): Segment[] {
  type Hit = { start: number; end: number; seg: Segment };
  const hits: Hit[] = [];
  for (const m of text.matchAll(REFERENCE)) {
    const href = links[m[0].toUpperCase()];
    if (href) hits.push({ start: m.index, end: m.index + m[0].length, seg: { kind: "link", text: m[0], href } });
  }
  // Longer names first, so "@Ada Bello" wins over "@Ada".
  for (const p of [...mentions].sort((a, b) => b.name.length - a.name.length)) {
    if (!p.name.trim()) continue;
    for (const m of text.matchAll(mentionPattern(p.name))) {
      hits.push({ start: m.index, end: m.index + m[0].length, seg: { kind: "mention", text: m[0], userId: p.id } });
    }
  }
  hits.sort((a, b) => a.start - b.start || b.end - a.end);
  const out: Segment[] = [];
  let at = 0;
  for (const h of hits) {
    if (h.start < at) continue;
    if (h.start > at) out.push({ kind: "text", text: text.slice(at, h.start) });
    out.push(h.seg);
    at = h.end;
  }
  if (at < text.length) out.push({ kind: "text", text: text.slice(at) });
  return out;
}

/**
 * The @mention being typed at the caret, if any: where its "@" is and what
 * follows it. A name can have spaces, so the query runs to the caret, on one line.
 */
export function mentionAtCaret(text: string, caret: number): { start: number; query: string } | null {
  const before = text.slice(0, caret);
  const at = before.lastIndexOf("@");
  if (at < 0) return null;
  if (at > 0 && /[\p{L}\p{N}]/u.test(before[at - 1])) return null; // an email address, not a mention
  const query = before.slice(at + 1);
  if (query.length > 40 || /[\n@]/.test(query) || /^\s/.test(query) || /\s{2}/.test(query)) return null;
  return { start: at, query };
}

/** People whose name matches what is typed after "@": any word of the name starts with it. */
export function matchPeople<T extends MentionPerson>(people: T[], query: string, limit = 6): T[] {
  const q = query.trim().toLowerCase();
  if (!q) return people.slice(0, limit);
  return people
    .filter((p) => {
      const n = p.name.toLowerCase();
      return n.startsWith(q) || n.split(/\s+/).some((w) => w.startsWith(q)) || n.includes(` ${q}`);
    })
    .slice(0, limit);
}
