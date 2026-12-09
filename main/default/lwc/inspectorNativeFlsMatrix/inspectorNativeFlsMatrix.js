import ensureObjectReadForFieldGrants from '@salesforce/apex/InspectorNativeFlsMatrix.ensureObjectReadForFieldGrants';
import getFieldPermissionMatrix from '@salesforce/apex/InspectorNativeFlsMatrix.getFieldPermissionMatrix';
import saveFieldPermissions from '@salesforce/apex/InspectorNativeFlsMatrix.saveFieldPermissions';
import getQueryableObjects from '@salesforce/apex/InspectorNativeObjectPicker.getQueryableObjects';
import { refreshApex } from '@salesforce/apex';
import { logChange } from 'c/inspectorNativeAuditLogUtils';
import {
  buildDirtyGrantList,
  buildDirtyObjectPermissionGrantList,
  buildFlsDryRun,
  FLS_DRY_RUN_COLUMNS,
  buildGrantKey,
  buildGrantStateMap,
  buildMatrixRows,
  buildObjectPermissionStateMap,
  defaultObjectPermissionState,
  isSameObjectPermissionState,
  toggleCellState,
  toggleObjectPermissionState
} from 'c/inspectorNativeFlsMatrixUtils';
import { loadPrefs, savePrefs } from 'c/inspectorNativePrefsUtils';
import { showToast } from 'c/inspectorNativeSharedUtils';
import { LightningElement, wire } from 'lwc';

const PREFS_KEY = 'flsMatrix';
const DEFAULT_PREFS = { objectApiName: '', permissionSetIds: [] };

/**
 * FLS Matrix tab: every FLS-eligible field on an object against the chosen permission sets, with
 * Read/Edit checkboxes showing current access, saved in bulk with InspectorNativeFlsMatrix.
 * Unchecking revokes access on Save. A header row per permission set edits object-level access
 * (Read, Create, Edit, Delete, View All, Modify All).
 * @alias InspectorNativeFlsMatrix
 * @extends LightningElement
 * @hideconstructor
 */
export default class InspectorNativeFlsMatrix extends LightningElement {
  isLoadingObjects = true;
  isSaving = false;
  isReviewing = false;
  isLoadingReview = false;
  errorText;

  _objectOptions = [];
  _selectedObjectApiName;
  _matrixResult;
  _wiredMatrix;
  _dirtyStateByKey = new Map();
  _objectPermissionDirtyByPermissionSetId = new Map();
  // undefined until the matrix first loads for the selected object, then the remembered permission
  // sets (none the first time). Set once per object in wiredMatrix, so a refresh after Save keeps
  // the selection.
  _visiblePermissionSetIds;
  // The last chosen permission sets, carried to the next object and across visits.
  _rememberedPermissionSetIds = [];
  _isPermissionSetPickerOpen = false;
  permissionSetFilterTerm = '';

  connectedCallback() {
    const prefs = loadPrefs(PREFS_KEY, DEFAULT_PREFS);
    this._rememberedPermissionSetIds = prefs.permissionSetIds;
    if (prefs.objectApiName) {
      this._selectedObjectApiName = prefs.objectApiName;
    }
  }

  rememberPrefs() {
    if (this._visiblePermissionSetIds) {
      this._rememberedPermissionSetIds = [...this._visiblePermissionSetIds];
    }
    savePrefs(PREFS_KEY, {
      objectApiName: this._selectedObjectApiName ?? '',
      permissionSetIds: this._rememberedPermissionSetIds
    });
  }

  @wire(getQueryableObjects)
  wiredObjects({ data, error }) {
    this.isLoadingObjects = false;
    if (data) {
      this._objectOptions = data.map((option) => ({ label: option.label, value: option.apiName }));
    } else if (error) {
      this.errorText = error?.body?.message ?? error?.message ?? 'Unknown error loading the object list';
    }
  }

  get objectOptions() {
    return this._objectOptions;
  }

  get selectedObjectApiName() {
    return this._selectedObjectApiName;
  }

  get hasSelectedObject() {
    return Boolean(this._selectedObjectApiName);
  }

  @wire(getFieldPermissionMatrix, { objectApiName: '$selectedObjectApiName' })
  wiredMatrix(result) {
    this._wiredMatrix = result;
    const { data, error } = result;
    if (data) {
      this._matrixResult = data;
      if (!this._visiblePermissionSetIds) {
        // Only ids that still exist: a remembered permission set may have been deleted since.
        const existingIds = new Set((data.permissionSets ?? []).map((permissionSet) => permissionSet.id));
        this._visiblePermissionSetIds = new Set(this._rememberedPermissionSetIds.filter((id) => existingIds.has(id)));
      }
    } else if (error) {
      this._matrixResult = undefined;
      this.errorText = error?.body?.message ?? error?.message ?? 'Unknown error loading field permissions';
    }
  }

  get hasMatrixLoaded() {
    return Boolean(this._matrixResult);
  }

  get isLoadingMatrix() {
    return this.hasSelectedObject && !this.hasMatrixLoaded && !this.errorText;
  }

  get permissionSets() {
    return this._matrixResult?.permissionSets ?? [];
  }

  get hasNoPermissionSets() {
    return this.hasMatrixLoaded && this.permissionSets.length === 0;
  }

  // Filters which permission sets are browsable/selectable in the picker widget itself - purely a
  // display narrowing, never the matrix table's own columns (visiblePermissionSets reads from
  // _visiblePermissionSetIds directly, not from this filtered list), so typing here can never
  // accidentally hide an already-shown matrix column.
  get permissionSetPickerOptions() {
    const term = this.permissionSetFilterTerm.trim().toLowerCase();
    const matching = term ? this.permissionSets.filter((permissionSet) => permissionSet.label.toLowerCase().includes(term)) : this.permissionSets;
    return matching.map((permissionSet) => ({ label: permissionSet.label, value: permissionSet.id }));
  }

  get hasNoMatchingPermissionSetOptions() {
    return this.isPermissionSetPickerOpen && this.permissionSets.length > 0 && this.permissionSetPickerOptions.length === 0;
  }

  get selectedPermissionSetIds() {
    return this._visiblePermissionSetIds ? [...this._visiblePermissionSetIds] : [];
  }

  // Which permission sets actually render as matrix columns - the user-narrowed subset once the
  // picker's been used, or every assignable permission set before that (see _visiblePermissionSetIds).
  get visiblePermissionSets() {
    if (!this._visiblePermissionSetIds) {
      return this.permissionSets;
    }
    return this.permissionSets.filter((permissionSet) => this._visiblePermissionSetIds.has(permissionSet.id));
  }

  get hasNoVisiblePermissionSets() {
    return this.hasMatrixLoaded && this.permissionSets.length > 0 && this.visiblePermissionSets.length === 0;
  }

  get isPermissionSetPickerOpen() {
    return this._isPermissionSetPickerOpen;
  }

  get permissionSetPickerToggleLabel() {
    return this._isPermissionSetPickerOpen ? 'Hide Picker' : 'Select Permission Sets';
  }

  get matrixSummaryLabel() {
    const fieldCount = this._matrixResult?.fields?.length ?? 0;
    return `${fieldCount} field(s) x ${this.visiblePermissionSets.length} of ${this.permissionSets.length} permission set(s) shown`;
  }

  // Display-ready cellClass lives here (component layer), not in the pure buildMatrixRows utility
  // - same split as every other *Utils/*component pair in this app (e.g. saveResults in
  // inspectorNativeRecordEntry): the pure function stays test-covered and presentation-agnostic.
  get matrixRows() {
    if (!this._matrixResult) {
      return [];
    }
    const grantStateByKey = buildGrantStateMap(this._matrixResult.existingGrants);
    const rows = buildMatrixRows(this._matrixResult.fields, this.visiblePermissionSets, grantStateByKey, this._dirtyStateByKey);
    const labelById = new Map(this.visiblePermissionSets.map((permissionSet) => [permissionSet.id, permissionSet.label]));
    // Every checkbox reads "R" or "E" on screen; a screen reader needs the field and permission set too.
    return rows.map((row) => ({
      ...row,
      cells: row.cells.map((cell) => ({
        ...cell,
        cellClass: cell.isDirty ? 'matrix-cell matrix-cell_dirty' : 'matrix-cell',
        readLabel: `${row.fieldLabel}: Read, ${labelById.get(cell.permissionSetId)}`,
        editLabel: `${row.fieldLabel}: Edit, ${labelById.get(cell.permissionSetId)}`
      }))
    }));
  }

  // One cell per visible permission set column, for the object-level access header row - the same
  // dirty-overrides-server fallthrough as matrixRows, just keyed by permissionSetId alone since
  // object-level access has no field dimension.
  get objectPermissionHeaderCells() {
    if (!this._matrixResult) {
      return [];
    }
    const stateByPermissionSetId = buildObjectPermissionStateMap(this._matrixResult.existingObjectPermissions);
    return this.visiblePermissionSets.map((permissionSet) => {
      const isDirty = this._objectPermissionDirtyByPermissionSetId.has(permissionSet.id);
      const state =
        this._objectPermissionDirtyByPermissionSetId.get(permissionSet.id) ??
        stateByPermissionSetId.get(permissionSet.id) ??
        defaultObjectPermissionState();
      const label = (access) => `Object ${access}, ${permissionSet.label}`;
      return {
        permissionSetId: permissionSet.id,
        ...state,
        isDirty,
        cellClass: isDirty ? 'matrix-cell matrix-cell_dirty' : 'matrix-cell',
        labels: {
          read: label('Read'),
          create: label('Create'),
          edit: label('Edit'),
          delete: label('Delete'),
          viewAll: label('View All'),
          modifyAll: label('Modify All')
        }
      };
    });
  }

  get dirtyCount() {
    return this._dirtyStateByKey.size + this._objectPermissionDirtyByPermissionSetId.size;
  }

  get hasUnsavedChanges() {
    return this.dirtyCount > 0;
  }

  get saveButtonLabel() {
    return this.hasUnsavedChanges ? `Save Changes (${this.dirtyCount})` : 'Save Changes';
  }

  get isSaveDisabled() {
    return this.isSaving || !this.hasUnsavedChanges;
  }

  get isDiscardDisabled() {
    return this.isSaving || !this.hasUnsavedChanges;
  }

  handleObjectSelect(event) {
    this._selectedObjectApiName = event.detail.value;
    this._matrixResult = undefined;
    this.isReviewing = false;
    this._dirtyStateByKey = new Map();
    this._objectPermissionDirtyByPermissionSetId = new Map();
    this._visiblePermissionSetIds = undefined;
    this._isPermissionSetPickerOpen = false;
    this.permissionSetFilterTerm = '';
    this.errorText = undefined;
    this.rememberPrefs();
  }

  handleTogglePermissionSetPicker() {
    this._isPermissionSetPickerOpen = !this._isPermissionSetPickerOpen;
    this.permissionSetFilterTerm = '';
  }

  handlePermissionSetFilterChange(event) {
    this.permissionSetFilterTerm = event.target.value;
  }

  handlePermissionSetSelectionChange(event) {
    this._visiblePermissionSetIds = new Set(event.detail.value);
    this.rememberPrefs();
  }

  // Applies to the permission sets the filter currently shows (all of them when it's empty).
  handleSelectAllPermissionSets() {
    const filteredIds = this.permissionSetPickerOptions.map((option) => option.value);
    this._visiblePermissionSetIds = new Set([...(this._visiblePermissionSetIds ?? []), ...filteredIds]);
    this.rememberPrefs();
  }

  handleDeselectAllPermissionSets() {
    const filteredIds = new Set(this.permissionSetPickerOptions.map((option) => option.value));
    this._visiblePermissionSetIds = new Set([...(this._visiblePermissionSetIds ?? [])].filter((id) => !filteredIds.has(id)));
    this.rememberPrefs();
  }

  handleCellToggle(event) {
    const { fieldApiName, permissionSetId, field } = event.currentTarget.dataset;
    const key = buildGrantKey(fieldApiName, permissionSetId);
    const grantStateByKey = buildGrantStateMap(this._matrixResult.existingGrants);
    const original = grantStateByKey.get(key) ?? { readAccess: false, editAccess: false };
    const currentState = this._dirtyStateByKey.get(key) ?? original;
    const nextState = toggleCellState(currentState, field);

    const nextDirty = new Map(this._dirtyStateByKey);
    if (nextState.readAccess === original.readAccess && nextState.editAccess === original.editAccess) {
      // Back to the saved state: no longer a change to save.
      nextDirty.delete(key);
    } else {
      nextDirty.set(key, nextState);
    }
    this._dirtyStateByKey = nextDirty;
  }

  handleObjectPermissionToggle(event) {
    const { permissionSetId, field } = event.currentTarget.dataset;
    const stateByPermissionSetId = buildObjectPermissionStateMap(this._matrixResult.existingObjectPermissions);
    const original = stateByPermissionSetId.get(permissionSetId) ?? defaultObjectPermissionState();
    const currentState = this._objectPermissionDirtyByPermissionSetId.get(permissionSetId) ?? original;
    const nextState = toggleObjectPermissionState(currentState, field);

    const nextDirty = new Map(this._objectPermissionDirtyByPermissionSetId);
    if (isSameObjectPermissionState(nextState, original)) {
      nextDirty.delete(permissionSetId);
    } else {
      nextDirty.set(permissionSetId, nextState);
    }
    this._objectPermissionDirtyByPermissionSetId = nextDirty;
  }

  handleDiscardClick() {
    if (this.isDiscardDisabled) return;
    this._dirtyStateByKey = new Map();
    this._objectPermissionDirtyByPermissionSetId = new Map();
  }

  // Save shows a dry run first: the matrix is read again, edits that now match the saved state are
  // dropped, and what's left is listed (buildFlsDryRun) for the user to confirm.
  async handleSaveClick() {
    if (this.isSaveDisabled) return;
    this.isReviewing = true;
    this.isLoadingReview = true;
    this.errorText = undefined;
    try {
      await refreshApex(this._wiredMatrix);
      this.dropEditsMatchingSavedState();
    } catch (error) {
      this.errorText = `Reading the current permissions failed: ${error?.body?.message ?? error?.message ?? 'Unknown error'}`;
      this.isReviewing = false;
    } finally {
      this.isLoadingReview = false;
    }
  }

  dropEditsMatchingSavedState() {
    const grantStateByKey = buildGrantStateMap(this._matrixResult.existingGrants);
    const dirty = new Map(this._dirtyStateByKey);
    dirty.forEach((state, key) => {
      const saved = grantStateByKey.get(key) ?? { readAccess: false, editAccess: false };
      if (saved.readAccess === state.readAccess && saved.editAccess === state.editAccess) dirty.delete(key);
    });
    this._dirtyStateByKey = dirty;
    const objectStateById = buildObjectPermissionStateMap(this._matrixResult.existingObjectPermissions);
    const dirtyObject = new Map(this._objectPermissionDirtyByPermissionSetId);
    dirtyObject.forEach((state, permissionSetId) => {
      if (isSameObjectPermissionState(state, objectStateById.get(permissionSetId) ?? defaultObjectPermissionState())) dirtyObject.delete(permissionSetId);
    });
    this._objectPermissionDirtyByPermissionSetId = dirtyObject;
  }

  get selectedObjectLabel() {
    return this._objectOptions.find((option) => option.value === this._selectedObjectApiName)?.label ?? this._selectedObjectApiName;
  }

  get dryRun() {
    if (!this._matrixResult) return { rows: [], summary: { fieldChanges: 0, objectChanges: 0, addedObjectReads: 0, removals: 0 } };
    return buildFlsDryRun({
      objectLabel: this.selectedObjectLabel,
      fields: this._matrixResult.fields,
      permissionSets: this._matrixResult.permissionSets,
      existingGrants: this._matrixResult.existingGrants,
      existingObjectPermissions: this._matrixResult.existingObjectPermissions,
      dirtyGrants: this._dirtyStateByKey,
      dirtyObjectPermissions: this._objectPermissionDirtyByPermissionSetId
    });
  }

  get reviewColumns() {
    return FLS_DRY_RUN_COLUMNS;
  }

  get reviewRows() {
    return this.dryRun.rows;
  }

  get hasReviewRows() {
    return this.dryRun.rows.length > 0;
  }

  get reviewSummaryItems() {
    const { fieldChanges, objectChanges, addedObjectReads, removals } = this.dryRun.summary;
    const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
    const items = [];
    if (fieldChanges) items.push(`${plural(fieldChanges, 'field access change')}`);
    if (objectChanges) items.push(`${plural(objectChanges, 'object access change')}`);
    if (addedObjectReads) items.push(`${plural(addedObjectReads, 'object Read')} added automatically`);
    if (removals) items.push(`${plural(removals, 'permission')} removed`);
    return items.length ? items : ['Nothing to save: the permissions already match your edits.'];
  }

  get confirmSaveLabel() {
    const n = this.dirtyCount;
    return `Save ${n} Change${n === 1 ? '' : 's'}`;
  }

  get isConfirmSaveDisabled() {
    return this.isSaving || this.isLoadingReview || this.dirtyCount === 0;
  }

  handleBackFromReview() {
    this.isReviewing = false;
  }

  async handleConfirmSave() {
    if (this.isConfirmSaveDisabled) return;
    const grants = buildDirtyGrantList(this._dirtyStateByKey);
    const objectGrants = buildDirtyObjectPermissionGrantList(this._objectPermissionDirtyByPermissionSetId);
    const grantsJson = JSON.stringify(grants);
    const objectGrantsJson = JSON.stringify(objectGrants);
    this.isSaving = true;
    this.errorText = undefined;
    const objectApiName = this._selectedObjectApiName;
    const labelById = new Map(this.permissionSets.map((permissionSet) => [permissionSet.id, permissionSet.label]));
    const access = (read, edit) => (edit ? 'Read/Edit' : read ? 'Read' : 'No access');
    const changes = [
      ...objectGrants.map((grant) => ({
        name: `${labelById.get(grant.permissionSetId) ?? grant.permissionSetId}: ${objectApiName} object permissions`,
        operation: 'object access'
      })),
      ...grants.map((grant) => ({
        name: `${labelById.get(grant.permissionSetId) ?? grant.permissionSetId}: ${grant.fieldApiName} → ${access(grant.readAccess, grant.editAccess)}`,
        operation: 'field access'
      }))
    ];
    let saveError;
    try {
      // Two calls in sequence: the field grants need the object Read committed first (see
      // InspectorNativeFlsMatrix).
      await ensureObjectReadForFieldGrants({ objectApiName: this._selectedObjectApiName, grantsJson });
      await saveFieldPermissions({ objectApiName: this._selectedObjectApiName, grantsJson, objectGrantsJson });
      this._dirtyStateByKey = new Map();
      this._objectPermissionDirtyByPermissionSetId = new Map();
      await refreshApex(this._wiredMatrix);
      this.isReviewing = false;
      showToast(this, 'Success', 'Object and field permissions saved', 'success');
    } catch (error) {
      saveError = error?.body?.message ?? error?.message ?? 'Unknown error';
      this.errorText = `Saving the permissions failed: ${saveError}`;
    } finally {
      this.isSaving = false;
      // The save is all or nothing, so every change shares its result.
      logChange({
        tool: 'FLS Matrix',
        action: 'Save field permissions',
        target: objectApiName,
        items: changes.map((change) => ({ ...change, success: !saveError, message: saveError }))
      });
    }
  }
}
