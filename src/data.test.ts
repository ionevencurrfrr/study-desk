import { describe, it, expect } from 'vitest';
import { createStudyData, validatePreferences, downloadText } from './data';
describe('new learner state', () => {
  it('starts without invented achievements or personal identifiers', () => {
    const data = createStudyData();
    expect(data.schemaVersion).toBe(1);
    expect(data.documents).toEqual([]);
    expect(data.sessions).toEqual([]);
    expect(data.cardsReviewed).toBe(0);
    expect(data.profile.onboarded).toBe(false);
    expect(data.profile.grade).toBe('');
  });
  it('uses separate mutable collections for separate students', () => {
    const first=createStudyData(),second=createStudyData();
    first.profile.subjects.push('Math');
    expect(second.profile.subjects).toEqual([]);
  });
  it('bounds imported preferences and keeps practical defaults', () => {
    const p=validatePreferences({ studyMinutes: 100000, explanation:'bogus', language:'', repeat:'often' });
    expect(p.studyMinutes).toBe(15);
    expect(p.explanation).toBe('simple');
    expect(p.language).toBe('English');
    expect(p.repeat).toBe('often');
  });
});
