import { loadPrefs, savePrefs } from 'c/inspectorNativePrefsUtils';

describe('preferences', () => {
  beforeEach(() => window.localStorage.clear());

  it('returns the defaults when nothing is saved', () => {
    expect(loadPrefs('tool', { a: 1, b: 'x' })).toEqual({ a: 1, b: 'x' });
  });

  it('round-trips saved values', () => {
    savePrefs('tool', { a: 5, hidden: ['why'] });
    expect(loadPrefs('tool', { a: 1, hidden: [] })).toEqual({ a: 5, hidden: ['why'] });
  });

  it('ignores values of the wrong type and unknown keys', () => {
    window.localStorage.setItem('inspectorNative.tool', JSON.stringify({ a: 'five', hidden: 'why', extra: true }));
    expect(loadPrefs('tool', { a: 1, hidden: [] })).toEqual({ a: 1, hidden: [] });
  });

  it('falls back to the defaults on an unreadable entry', () => {
    window.localStorage.setItem('inspectorNative.tool', '{not json');
    expect(loadPrefs('tool', { a: 1 })).toEqual({ a: 1 });
  });
});
