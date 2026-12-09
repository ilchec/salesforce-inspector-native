const KEY_PREFIX = 'inspectorNative.';

function storage() {
  try {
    return window.localStorage;
  } catch {
    return undefined;
  }
}

/**
 * Reads a tool's saved preferences, keeping only the keys in defaults whose saved value has the
 * same type, so an old or hand-edited entry can't put a wrong value into a component.
 * @param {string} key Preference name, e.g. 'permissionRisk'.
 * @param {object} defaults Every preference with its default value.
 * @returns {object} defaults overlaid with the saved values.
 */
export function loadPrefs(key, defaults) {
  const result = { ...defaults };
  try {
    const saved = JSON.parse(storage()?.getItem(KEY_PREFIX + key) || 'null');
    if (!saved || typeof saved !== 'object') return result;
    Object.keys(defaults).forEach((name) => {
      const value = saved[name];
      const expected = defaults[name];
      const sameType = Array.isArray(expected) ? Array.isArray(value) : typeof value === typeof expected;
      if (value !== undefined && sameType) result[name] = value;
    });
  } catch {
    // Unreadable entry: fall back to the defaults.
  }
  return result;
}

/**
 * Saves a tool's preferences. Fails silently when storage is full or blocked: the preferences
 * just aren't remembered.
 * @param {string} key Preference name, e.g. 'permissionRisk'.
 * @param {object} values Values to remember.
 */
export function savePrefs(key, values) {
  try {
    storage()?.setItem(KEY_PREFIX + key, JSON.stringify(values));
  } catch {
    // Storage full or blocked.
  }
}
