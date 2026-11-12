import { describe, expect, it } from "vitest";

import { buildInviteTree, countNodes, type TreeMember } from "./invite-tree";

const member = (
  userId: string,
  role: TreeMember["role"] = "agent",
): TreeMember => ({
  userId,
  name: userId,
  email: `${userId}@example.test`,
  role,
  joinedAt: null,
});

describe("buildInviteTree", () => {
  it("nests members under whoever invited them", () => {
    const tree = buildInviteTree(
      [member("owner", "owner"), member("a", "admin"), member("b"), member("c")],
      [
        { userId: "a", invitedByUserId: "owner" },
        { userId: "b", invitedByUserId: "a" },
        { userId: "c", invitedByUserId: "owner" },
      ],
      "owner",
    );

    expect(tree).toHaveLength(1);
    expect(tree[0].userId).toBe("owner");
    expect(tree[0].children.map((n) => n.userId)).toEqual(["a", "c"]);
    expect(tree[0].children[0].children.map((n) => n.userId)).toEqual(["b"]);
    expect(tree[0].children[0].children[0].inviterKnown).toBe(true);
  });

  it("attaches members with no lineage under the owner, flagged unknown", () => {
    const tree = buildInviteTree(
      [member("owner", "owner"), member("old")],
      [],
      "owner",
    );

    expect(tree[0].children).toHaveLength(1);
    expect(tree[0].children[0].userId).toBe("old");
    expect(tree[0].children[0].inviterKnown).toBe(false);
  });

  it("falls back to the owner when the inviter has left the account", () => {
    const tree = buildInviteTree(
      [member("owner", "owner"), member("b")],
      [{ userId: "b", invitedByUserId: "gone" }],
      "owner",
    );

    expect(tree[0].children[0].userId).toBe("b");
    expect(tree[0].children[0].inviterKnown).toBe(false);
  });

  it("never loses a member to a lineage cycle", () => {
    const tree = buildInviteTree(
      [member("owner", "owner"), member("a"), member("b")],
      [
        { userId: "a", invitedByUserId: "b" },
        { userId: "b", invitedByUserId: "a" },
      ],
      "owner",
    );

    expect(countNodes(tree)).toBe(3);
  });

  it("keeps members visible when the owner row is missing", () => {
    const tree = buildInviteTree([member("a"), member("b")], [], "owner");

    expect(countNodes(tree)).toBe(2);
  });
});
