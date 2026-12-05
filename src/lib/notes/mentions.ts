// ============================================================
// @mentions in private team notes (migration 065). Pure helpers used
// by the composer (autocomplete) and the notes API (who to notify).
// A mention is "@" followed by a teammate's full name, as the picker
// inserts it.
// ============================================================

export interface MentionableMember {
  user_id: string;
  full_name: string | null;
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * The teammates @mentioned in a note. Longer names are matched first so
 * "@Ravi Kumar" isn't also read as "@Ravi". The name must end at a
 * word boundary ("@Ravi," counts, "@Ravindra" doesn't count as "@Ravi").
 */
export function extractMentionIds(body: string, members: MentionableMember[]): string[] {
  const named = members
    .filter((m) => m.full_name && m.full_name.trim())
    .map((m) => ({ id: m.user_id, name: m.full_name!.trim() }))
    .sort((a, b) => b.name.length - a.name.length);

  let rest = body;
  const found: string[] = [];
  for (const { id, name } of named) {
    const re = new RegExp(`@${escapeRegExp(name)}(?![\\p{L}\\p{N}_])`, 'giu');
    if (re.test(rest)) {
      if (!found.includes(id)) found.push(id);
      // Blank out the match so a shorter name can't match inside it.
      rest = rest.replace(re, (m) => ' '.repeat(m.length));
    }
  }
  return found;
}

/**
 * The text typed after an "@" right before the caret, while the user is
 * still choosing who to mention. Null when the caret isn't in a mention.
 */
export function activeMentionQuery(text: string, caret: number): { query: string; start: number } | null {
  const before = text.slice(0, caret);
  const at = before.lastIndexOf('@');
  if (at < 0) return null;
  // "@" must start a word, so emails like a@b don't trigger it.
  if (at > 0 && /[\p{L}\p{N}_]/u.test(before[at - 1])) return null;
  const query = before.slice(at + 1);
  if (query.length > 40 || /\n/.test(query) || /\s{2,}/.test(query)) return null;
  return { query, start: at };
}

/** Teammates matching what was typed after "@". */
export function filterMentionables(
  members: MentionableMember[],
  query: string,
  limit = 6,
): MentionableMember[] {
  const q = query.trim().toLowerCase();
  return members
    .filter((m) => m.full_name && m.full_name.trim())
    .filter((m) => !q || m.full_name!.toLowerCase().split(/\s+/).some((w) => w.startsWith(q)) || m.full_name!.toLowerCase().startsWith(q))
    .slice(0, limit);
}
