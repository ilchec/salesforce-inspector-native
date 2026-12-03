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
