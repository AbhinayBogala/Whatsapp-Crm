// ============================================================
// Invite chain — pure, unit-testable, no I/O.
//
// Turns an account's flat member list plus the "who invited whom"
// lineage rows (migration 060) into a tree rooted at the owner:
//
//   Owner
//   ├─ Admin A          (invited by Owner)
//   │  └─ Agent B       (invited by Admin A)
//   └─ Viewer C         (invited by Owner)
//
// Members whose inviter is unknown (joined before lineage was
// recorded), has left the account, or would form a cycle are attached
// directly under the owner so nobody ever disappears from the view.
// ============================================================

import type { AccountRole } from "@/lib/auth/roles";

export interface TreeMember {
  userId: string;
  name: string;
  email: string;
  role: AccountRole;
  /** ISO timestamp the member joined via invitation, if known. */
  joinedAt: string | null;
}

export interface LineageRow {
  userId: string;
  invitedByUserId: string | null;
}

export interface InviteNode extends TreeMember {
  /** False when the inviter is unknown and the node was attached to the root. */
  inviterKnown: boolean;
  children: InviteNode[];
}

export function buildInviteTree(
  members: readonly TreeMember[],
  lineage: readonly LineageRow[],
  ownerUserId: string,
): InviteNode[] {
  const nodes = new Map<string, InviteNode>();
  for (const m of members) {
    nodes.set(m.userId, { ...m, inviterKnown: true, children: [] });
  }

  const inviterOf = new Map<string, string | null>();
  for (const row of lineage) inviterOf.set(row.userId, row.invitedByUserId);

  // True if walking up from `start` reaches `target` — attaching
  // `target` under `start` would then close a loop.
  const isDescendantOf = (start: string, target: string): boolean => {
    const seen = new Set<string>();
    let cursor: string | null | undefined = start;
    while (cursor && !seen.has(cursor)) {
      if (cursor === target) return true;
      seen.add(cursor);
      cursor = parentOf.get(cursor);
    }
    return false;
  };

  const parentOf = new Map<string, string>();
  const root = nodes.get(ownerUserId);
  const roots: InviteNode[] = [];

  for (const node of nodes.values()) {
    if (node.userId === ownerUserId) continue;

    const inviter = inviterOf.get(node.userId);
    const validInviter =
      !!inviter &&
      inviter !== node.userId &&
      nodes.has(inviter) &&
      !isDescendantOf(inviter, node.userId);

    if (validInviter) {
      parentOf.set(node.userId, inviter);
      nodes.get(inviter)!.children.push(node);
    } else if (root) {
      node.inviterKnown = false;
      parentOf.set(node.userId, ownerUserId);
      root.children.push(node);
    } else {
      // No owner row in the member list (should not happen) — keep
      // the member visible as a top-level entry.
      node.inviterKnown = false;
      roots.push(node);
    }
  }

  if (root) roots.unshift(root);
  return roots;
}

/** Total members in a tree (or forest), including the roots. */
export function countNodes(nodes: readonly InviteNode[]): number {
  return nodes.reduce((sum, n) => sum + 1 + countNodes(n.children), 0);
}
