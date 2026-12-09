/**
 * Pure functions behind the FLS Matrix tab: merging saved access with unsaved edits into the grid,
 * and the checkbox toggle rules.
 */

export function buildGrantKey(fieldApiName, permissionSetId) {
  return `${fieldApiName}::${permissionSetId}`;
}

/** { fieldApiName::permissionSetId -> { readAccess, editAccess } } from the server's existingGrants list. */
export function buildGrantStateMap(existingGrants) {
  const map = new Map();
  (existingGrants || []).forEach((grant) => {
    map.set(buildGrantKey(grant.fieldApiName, grant.permissionSetId), {
      readAccess: Boolean(grant.readAccess),
      editAccess: Boolean(grant.editAccess)
    });
  });
  return map;
}

/**
 * One row per field, one cell per permission set. A cell shows the unsaved edit
 * (dirtyStateByKey) if any, else the saved access (grantStateByKey), else no access.
 */
export function buildMatrixRows(fields, permissionSets, grantStateByKey, dirtyStateByKey) {
  return (fields || []).map((field) => ({
    fieldApiName: field.apiName,
    fieldLabel: field.label,
    cells: (permissionSets || []).map((permissionSet) => {
      const key = buildGrantKey(field.apiName, permissionSet.id);
      const state = dirtyStateByKey.get(key) ?? grantStateByKey.get(key) ?? { readAccess: false, editAccess: false };
      return {
        key,
        fieldApiName: field.apiName,
        permissionSetId: permissionSet.id,
        readAccess: state.readAccess,
        editAccess: state.editAccess,
        isDirty: dirtyStateByKey.has(key)
      };
    })
  }));
}

/**
 * Applies one Read/Edit click: checking Edit checks Read; unchecking Read unchecks Edit (the server
 * enforces the same).
 */
export function toggleCellState(state, field) {
  if (field === 'edit') {
    const editAccess = !state.editAccess;
    return { readAccess: editAccess ? true : state.readAccess, editAccess };
  }
  const readAccess = !state.readAccess;
  return { readAccess, editAccess: readAccess ? state.editAccess : false };
}

/** Flattens the dirty-state map back into the List<InspectorNativeFlsGrant>-shaped payload saveFieldPermissions expects. */
export function buildDirtyGrantList(dirtyStateByKey) {
  const grants = [];
  dirtyStateByKey.forEach((state, key) => {
    const [fieldApiName, permissionSetId] = key.split('::');
    grants.push({ fieldApiName, permissionSetId, readAccess: state.readAccess, editAccess: state.editAccess });
  });
  return grants;
}

/**
 * Object-level access (ObjectPermissions) for one permission set: six checkboxes in the header row.
 */
export function defaultObjectPermissionState() {
  return {
    readAccess: false,
    createAccess: false,
    editAccess: false,
    deleteAccess: false,
    viewAllAccess: false,
    modifyAllAccess: false
  };
}

/** { permissionSetId -> objectPermissionState } from the server's existingObjectPermissions list. */
export function buildObjectPermissionStateMap(existingObjectPermissions) {
  const map = new Map();
  (existingObjectPermissions || []).forEach((permission) => {
    map.set(permission.permissionSetId, {
      readAccess: Boolean(permission.readAccess),
      createAccess: Boolean(permission.createAccess),
      editAccess: Boolean(permission.editAccess),
      deleteAccess: Boolean(permission.deleteAccess),
      viewAllAccess: Boolean(permission.viewAllAccess),
      modifyAllAccess: Boolean(permission.modifyAllAccess)
    });
  });
  return map;
}

/**
 * Applies one object-permission click with Setup's dependencies: Edit needs Read; Delete needs
 * Read and Edit; View All needs Read; Modify All needs Read, Edit and Delete. Unchecking a
 * permission unchecks the ones that depend on it. Create is independent. The server re-applies the
 * same rules.
 */
export function toggleObjectPermissionState(state, field) {
  const next = { ...state };
  if (field === 'read') {
    next.readAccess = !state.readAccess;
    if (!next.readAccess) {
      next.editAccess = false;
      next.deleteAccess = false;
      next.viewAllAccess = false;
      next.modifyAllAccess = false;
    }
  } else if (field === 'create') {
    next.createAccess = !state.createAccess;
  } else if (field === 'edit') {
    next.editAccess = !state.editAccess;
    if (next.editAccess) {
      next.readAccess = true;
    } else {
      next.deleteAccess = false;
      next.modifyAllAccess = false;
    }
  } else if (field === 'delete') {
    next.deleteAccess = !state.deleteAccess;
    if (next.deleteAccess) {
      next.readAccess = true;
      next.editAccess = true;
    } else {
      next.modifyAllAccess = false;
    }
  } else if (field === 'viewAll') {
    next.viewAllAccess = !state.viewAllAccess;
    if (next.viewAllAccess) {
      next.readAccess = true;
    }
  } else if (field === 'modifyAll') {
    next.modifyAllAccess = !state.modifyAllAccess;
    if (next.modifyAllAccess) {
      next.readAccess = true;
      next.editAccess = true;
      next.deleteAccess = true;
    }
  }
  return next;
}

/** Whether two object-permission states represent the same access, field-by-field. */
export function isSameObjectPermissionState(a, b) {
  return (
    a.readAccess === b.readAccess &&
    a.createAccess === b.createAccess &&
    a.editAccess === b.editAccess &&
    a.deleteAccess === b.deleteAccess &&
    a.viewAllAccess === b.viewAllAccess &&
    a.modifyAllAccess === b.modifyAllAccess
  );
}

/** Flattens the object-permission dirty-state map into the List<InspectorNativeObjectPermissionGrant>-shaped payload saveFieldPermissions expects. */
export function buildDirtyObjectPermissionGrantList(dirtyByPermissionSetId) {
  const grants = [];
  dirtyByPermissionSetId.forEach((state, permissionSetId) => {
    grants.push({ permissionSetId, ...state });
  });
  return grants;
}

const OBJECT_PERMISSION_FIELDS = [
  ['readAccess', 'Read'],
  ['createAccess', 'Create'],
  ['editAccess', 'Edit'],
  ['deleteAccess', 'Delete'],
  ['viewAllAccess', 'View All'],
  ['modifyAllAccess', 'Modify All']
];

/** Columns of the FLS dry run table (inspectorNativeChangeReview). */
export const FLS_DRY_RUN_COLUMNS = [
  { key: 'permissionSet', label: 'Permission set' },
  { key: 'target', label: 'Field' },
  ...OBJECT_PERMISSION_FIELDS.map(([key, label]) => ({ key, label }))
];

const yesNo = (value) => (value ? 'Yes' : 'No');

/**
 * What saving the matrix would change, as rows for the dry run table: one per changed field access
 * (field and permission set), one per changed object access, and one per object Read the save adds
 * on its own (ensureObjectReadForFieldGrants: a permission set gaining field access needs Read on
 * the object). Problems: access being removed, View All or Modify All being granted, and field
 * access granted while the same save removes object Read.
 * @returns {{ rows: Array, summary: { fieldChanges, objectChanges, addedObjectReads, removals } }}
 */
export function buildFlsDryRun({ objectLabel, fields, permissionSets, existingGrants, existingObjectPermissions, dirtyGrants, dirtyObjectPermissions }) {
  const labelByFieldApiName = new Map((fields ?? []).map((field) => [field.apiName, field.label]));
  const labelByPermissionSetId = new Map((permissionSets ?? []).map((permissionSet) => [permissionSet.id, permissionSet.label]));
  const grantStateByKey = buildGrantStateMap(existingGrants);
  const objectStateById = buildObjectPermissionStateMap(existingObjectPermissions);
  const objectTarget = `${objectLabel} (object access)`;
  const rows = [];
  let removals = 0;

  const objectRow = (permissionSetId, before, after, issues) => {
    const cells = OBJECT_PERMISSION_FIELDS.map(([key]) => {
      const removed = before[key] && !after[key];
      const broadGrant = (key === 'viewAllAccess' || key === 'modifyAllAccess') && after[key] && !before[key];
      if (removed) removals += 1;
      return before[key] === after[key]
        ? { key, value: yesNo(after[key]) }
        : { key, oldValue: yesNo(before[key]), newValue: yesNo(after[key]), problem: removed || broadGrant };
    });
    return {
      key: `object-${permissionSetId}`,
      sortKey: `${labelByPermissionSetId.get(permissionSetId) ?? permissionSetId}\u0000`,
      issues,
      cells: [
        { key: 'permissionSet', value: labelByPermissionSetId.get(permissionSetId) ?? permissionSetId },
        { key: 'target', value: objectTarget },
        ...cells
      ]
    };
  };

  // Object Read after the save, per permission set, before the automatic grants.
  const objectReadAfter = (permissionSetId) =>
    (dirtyObjectPermissions.get(permissionSetId) ?? objectStateById.get(permissionSetId) ?? defaultObjectPermissionState()).readAccess;

  dirtyObjectPermissions.forEach((after, permissionSetId) => {
    const before = objectStateById.get(permissionSetId) ?? defaultObjectPermissionState();
    const issues = [];
    const removed = OBJECT_PERMISSION_FIELDS.filter(([key]) => before[key] && !after[key]).map(([, label]) => label);
    if (removed.length) issues.push(`Removes ${removed.join(', ')} on ${objectLabel}.`);
    if ((after.viewAllAccess && !before.viewAllAccess) || (after.modifyAllAccess && !before.modifyAllAccess)) {
      issues.push(`Grants ${after.modifyAllAccess && !before.modifyAllAccess ? 'Modify All' : 'View All'}: every ${objectLabel} record, regardless of sharing.`);
    }
    rows.push(objectRow(permissionSetId, before, after, issues));
  });

  const gainingFieldAccess = new Set();
  dirtyGrants.forEach((after, key) => {
    const [fieldApiName, permissionSetId] = key.split('::');
    const before = grantStateByKey.get(key) ?? { readAccess: false, editAccess: false };
    const fieldLabel = labelByFieldApiName.get(fieldApiName) ?? fieldApiName;
    const issues = [];
    const gains = (after.readAccess && !before.readAccess) || (after.editAccess && !before.editAccess);
    if (after.readAccess || after.editAccess) gainingFieldAccess.add(permissionSetId);
    const readRemoved = before.readAccess && !after.readAccess;
    const editRemoved = before.editAccess && !after.editAccess;
    if (readRemoved) issues.push(`Removes access to ${fieldLabel}.`);
    else if (editRemoved) issues.push(`Makes ${fieldLabel} read-only.`);
    const conflictsWithObjectRead = gains && dirtyObjectPermissions.has(permissionSetId) && !objectReadAfter(permissionSetId);
    if (conflictsWithObjectRead) issues.push(`Grants field access while this save removes Read on ${objectLabel}, so the field can't be used.`);
    if (readRemoved) removals += 1;
    if (editRemoved) removals += 1;
    const cell = (cellKey, removedFlag) =>
      before[cellKey] === after[cellKey]
        ? { key: cellKey, value: yesNo(after[cellKey]) }
        : { key: cellKey, oldValue: yesNo(before[cellKey]), newValue: yesNo(after[cellKey]), problem: removedFlag || conflictsWithObjectRead };
    rows.push({
      key: `field-${key}`,
      sortKey: `${labelByPermissionSetId.get(permissionSetId) ?? permissionSetId}\u0001${fieldLabel}`,
      issues,
      cells: [
        { key: 'permissionSet', value: labelByPermissionSetId.get(permissionSetId) ?? permissionSetId },
        { key: 'target', value: fieldLabel },
        // In column order (FLS_DRY_RUN_COLUMNS): the review table places cells by position.
        cell('readAccess', readRemoved),
        { key: 'createAccess' },
        cell('editAccess', editRemoved),
        { key: 'deleteAccess' },
        { key: 'viewAllAccess' },
        { key: 'modifyAllAccess' }
      ]
    });
  });

  // The automatic object Read, for permission sets gaining field access without it.
  let addedObjectReads = 0;
  gainingFieldAccess.forEach((permissionSetId) => {
    if (dirtyObjectPermissions.has(permissionSetId)) return;
    const before = objectStateById.get(permissionSetId) ?? defaultObjectPermissionState();
    if (before.readAccess) return;
    addedObjectReads += 1;
    rows.push(
      objectRow(permissionSetId, before, { ...before, readAccess: true }, [
        `Added automatically: field access needs Read on ${objectLabel}, so this permission set can also see ${objectLabel} records it has access to.`
      ])
    );
  });

  rows.sort((a, b) => a.sortKey.localeCompare(b.sortKey));
  return {
    rows: rows.map(({ sortKey, ...row }) => row),
    summary: { fieldChanges: dirtyGrants.size, objectChanges: dirtyObjectPermissions.size, addedObjectReads, removals }
  };
}
