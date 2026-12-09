/**
 * Pure functions behind the Picklist Manager tab.
 */

/**
 * Every custom picklist field on the object, sorted by label.
 */
export function filterPicklistFields(objectInfo) {
  const fields = objectInfo?.fields || {};
  return Object.keys(fields)
    .filter((apiName) => fields[apiName].dataType === 'Picklist' && fields[apiName].custom)
    .map((apiName) => ({ apiName, label: fields[apiName].label || apiName }))
    .sort((a, b) => a.label.localeCompare(b.label));
}

/**
 * Case-insensitive check against a value already present in the list - the picklist API value
 * ("fullName"), not the label, since that's what actually has to be unique on the platform.
 */
export function isDuplicatePicklistValue(values, candidateValue) {
  const normalized = (candidateValue || '').trim().toLowerCase();
  if (!normalized) {
    return false;
  }
  return values.some((value) => (value.value || '').trim().toLowerCase() === normalized);
}

/** Flips one value's isActive flag, leaving every other entry (and their order) untouched. */
export function toggleValueActive(values, index) {
  return values.map((value, i) => (i === index ? { ...value, isActive: !value.isActive } : value));
}

/**
 * Changes one value's label. The API value itself is never edited.
 */
export function updateValueLabel(values, index, newLabel) {
  return values.map((value, i) => (i === index ? { ...value, label: newLabel } : value));
}

/**
 * Appends a new active value at the end. Blank input returns the same list; duplicates are checked
 * by the caller (isDuplicatePicklistValue).
 */
export function appendNewValue(values, rawValue) {
  const trimmed = (rawValue || '').trim();
  if (!trimmed) {
    return values;
  }
  return [...values, { value: trimmed, label: trimmed, isActive: true, isDefault: false }];
}

/**
 * Swaps the value at index with its neighbour (direction -1 up, +1 down). At either end the same
 * list is returned.
 */
export function moveValue(values, index, direction) {
  const targetIndex = index + direction;
  if (targetIndex < 0 || targetIndex >= values.length) {
    return values;
  }
  const updated = [...values];
  const moved = updated[index];
  updated[index] = updated[targetIndex];
  updated[targetIndex] = moved;
  return updated;
}

/**
 * What a save changes, one entry per change, for the change log: { name, operation } with operation
 * add, activate, deactivate, relabel or reorder (one entry for the whole order).
 */
export function describePicklistChanges(originalValues, values) {
  const originalByValue = new Map(originalValues.map((value) => [value.value, value]));
  const changes = [];
  values.forEach((value) => {
    const original = originalByValue.get(value.value);
    if (!original) {
      changes.push({ name: value.value, operation: 'add' });
      return;
    }
    if (original.isActive !== value.isActive) {
      changes.push({ name: value.value, operation: value.isActive ? 'activate' : 'deactivate' });
    }
    if (original.label !== value.label) {
      changes.push({ name: `${value.value}: "${original.label}" → "${value.label}"`, operation: 'relabel' });
    }
  });
  const kept = values.filter((value) => originalByValue.has(value.value)).map((value) => value.value);
  const originalOrder = originalValues.map((value) => value.value).filter((value) => kept.includes(value));
  if (kept.join('\n') !== originalOrder.join('\n')) {
    changes.push({ name: 'Value order', operation: 'reorder' });
  }
  return changes;
}
