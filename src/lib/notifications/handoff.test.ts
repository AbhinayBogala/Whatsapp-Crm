import { describe, expect, it } from 'vitest';

import { pickHandoffRecipients, type HandoffMember } from './handoff';

const members: HandoffMember[] = [
  { user_id: 'owner', account_role: 'owner' },
  { user_id: 'admin', account_role: 'admin' },
  { user_id: 'agentA', account_role: 'agent' },
  { user_id: 'agentB', account_role: 'agent' },
  { user_id: 'viewer', account_role: 'viewer' },
];

describe('pickHandoffRecipients', () => {
  it('alerts the assigned agent plus owner and admins', () => {
    expect(pickHandoffRecipients(members, 'agentA').sort()).toEqual(['admin', 'agentA', 'owner']);
  });

  it('alerts every owner, admin and agent when nobody is assigned', () => {
    expect(pickHandoffRecipients(members, null)).toEqual(['owner', 'admin', 'agentA', 'agentB']);
  });

  it('never alerts viewers, who cannot reply', () => {
    expect(pickHandoffRecipients(members, null)).not.toContain('viewer');
  });

  it('treats an assignee who left the team as unassigned', () => {
    expect(pickHandoffRecipients(members, 'gone')).toHaveLength(4);
  });

  it('does not list a manager twice when they are the assignee', () => {
    expect(pickHandoffRecipients(members, 'owner').sort()).toEqual(['admin', 'owner']);
  });
});
