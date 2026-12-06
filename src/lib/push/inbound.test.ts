import { describe, expect, it } from 'vitest';

import { pickPushRecipients, type PushMember } from './inbound';

const members: PushMember[] = [
  { user_id: 'owner', account_role: 'owner' },
  { user_id: 'admin', account_role: 'admin' },
  { user_id: 'agentA', account_role: 'agent' },
  { user_id: 'agentB', account_role: 'agent' },
];
const none = new Set<string>();
const all = new Set(members.map((m) => m.user_id));

describe('pickPushRecipients', () => {
  it('sends to everyone when the chat is unassigned', () => {
    expect(pickPushRecipients({ members, assignedTo: null, muted: none, withDevice: all })).toEqual([
      'owner',
      'admin',
      'agentA',
      'agentB',
    ]);
  });

  it('sends to the assignee plus owner and admins when assigned', () => {
    expect(
      pickPushRecipients({ members, assignedTo: 'agentA', muted: none, withDevice: all }).sort(),
    ).toEqual(['admin', 'agentA', 'owner']);
  });

  it('falls back to the whole team when nobody chosen has a device', () => {
    // The real case: chat assigned to a login with no phone set up.
    expect(
      pickPushRecipients({
        members,
        assignedTo: 'agentA',
        muted: none,
        withDevice: new Set(['agentB']),
      }),
    ).toEqual(['owner', 'admin', 'agentA', 'agentB']);
  });

  it('keeps the owner informed when only the owner has a device', () => {
    expect(
      pickPushRecipients({
        members,
        assignedTo: 'agentA',
        muted: none,
        withDevice: new Set(['owner']),
      }).sort(),
    ).toEqual(['admin', 'agentA', 'owner']);
  });

  it('leaves out teammates who muted the chat, even in the fallback', () => {
    const muted = new Set(['owner', 'agentB']);
    expect(pickPushRecipients({ members, assignedTo: null, muted, withDevice: all })).toEqual([
      'admin',
      'agentA',
    ]);
    expect(
      pickPushRecipients({ members, assignedTo: 'agentA', muted, withDevice: new Set(['agentB']) }),
    ).toEqual(['admin', 'agentA']);
  });

  it('treats an assignee who left the team as unassigned', () => {
    expect(
      pickPushRecipients({ members, assignedTo: 'gone', muted: none, withDevice: all }),
    ).toHaveLength(4);
  });
});
