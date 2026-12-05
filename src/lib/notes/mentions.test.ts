import { describe, expect, it } from 'vitest';
import { activeMentionQuery, extractMentionIds, filterMentionables } from './mentions';

const members = [
  { user_id: 'ravi', full_name: 'Ravi' },
  { user_id: 'ravik', full_name: 'Ravi Kumar' },
  { user_id: 'anna', full_name: 'Anna Lee' },
  { user_id: 'nobody', full_name: null },
];

describe('extractMentionIds', () => {
  it('prefers the longest name and does not double count', () => {
    expect(extractMentionIds('ping @Ravi Kumar please', members)).toEqual(['ravik']);
  });
  it('finds several mentions, case-insensitively, with punctuation after', () => {
    expect(extractMentionIds('@anna lee, and @Ravi: check', members).sort()).toEqual(['anna', 'ravi']);
  });
  it('needs a word boundary after the name', () => {
    expect(extractMentionIds('@Ravindra hi', members)).toEqual([]);
  });
  it('ignores text without mentions', () => {
    expect(extractMentionIds('Ravi Kumar said hi', members)).toEqual([]);
  });
});

describe('activeMentionQuery', () => {
  it('returns the text typed after @', () => {
    expect(activeMentionQuery('hey @Ra', 7)).toEqual({ query: 'Ra', start: 4 });
    expect(activeMentionQuery('@', 1)).toEqual({ query: '', start: 0 });
  });
  it('ignores emails and finished lines', () => {
    expect(activeMentionQuery('mail a@b', 8)).toBeNull();
    expect(activeMentionQuery('@Ravi\nok', 8)).toBeNull();
    expect(activeMentionQuery('no mention', 10)).toBeNull();
  });
});

describe('filterMentionables', () => {
  it('matches the start of any word and skips nameless members', () => {
    expect(filterMentionables(members, 'ku').map((m) => m.user_id)).toEqual(['ravik']);
    expect(filterMentionables(members, '').map((m) => m.user_id)).toEqual(['ravi', 'ravik', 'anna']);
  });
});
