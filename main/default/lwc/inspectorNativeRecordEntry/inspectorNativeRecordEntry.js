import CURRENT_USER_ID from '@salesforce/user/Id';
import {
  buildCsvTemplate,
  buildResultsCsv,
  buildRowsCsv,
  coerceCsvValue,
  mapCsvRowToValues,
  parseClipboardData,
  parseCsv
} from 'c/inspectorNativeCsvUtils';
import {
  applyRequiredFieldCheck,
  buildAllFieldsColumnGroups,
  buildBulkDeleteMutation,
  buildChangePlan,
  buildColumnGroups,
  buildCurrentValuesQuery,
  buildDryRunCsv,
  buildDryRunReview,
  buildGridAnnotations,
  buildMatchQuery,
  buildRecordTypeQuery,
  buildRequiredFieldsColumnGroups,
  buildUpsertMutation,
  extractCurrentValues,
  extractDeleteResults,
  extractMatchDetails,
  extractRecordTypes,
  extractSaveResults,
  filterVisibleColumnGroups,
  flattenColumnGroups,
  isValidObjectApiName,
  resolveRecordTypeSelection,
  selectUsedColumnApiNames
} from 'c/inspectorNativeRecordEntryUtils';
import { InspectorNativeQueryBridge } from 'c/inspectorNativeQueryBridge';
import {
  buildFieldModelForEdit,
  buildRelationshipFieldModel,
  getCreateContext,
  getInitialFormValues,
  navigateToRecord,
  showToast
} from 'c/inspectorNativeSharedUtils';
import { logChange } from 'c/inspectorNativeAuditLogUtils';
import { executeMutation, graphql } from 'lightning/graphql';
import { NavigationMixin } from 'lightning/navigation';
import { getObjectInfo, getPicklistValuesByRecordType } from 'lightning/uiObjectInfoApi';
import { getRecordCreateDefaults } from 'lightning/uiRecordApi';
import { api, LightningElement, wire } from 'lwc';

const DEFAULT_INITIAL_ROW_COUNT = 1;
const DEFAULT_MAX_ROWS = 10000;
// Rows rendered at once; the rest are reached with the pager below the grid.
const PAGE_SIZE = 100;
const DEFAULT_BATCH_SIZE = 50;
const UI_STATE_GRID = 'grid';
const UI_STATE_MAPPING = 'mapping';
const UI_STATE_PASTE = 'paste';
const UI_STATE_MATCH_FIELDS = 'matchFields';
const UI_STATE_RESULTS = 'results';
const UI_STATE_RECORD_TYPE_PICKER = 'recordTypePicker';
const UI_STATE_DELETE_REVIEW = 'deleteReview';
const SAVE_MODE_SOFT = 'soft';
const SAVE_MODE_ALL_OR_NOTHING = 'allOrNothing';
const NON_MATCHABLE_FIELD_TYPES = new Set(['textarea', 'multipicklist']);
const DEFAULT_LAYOUT_OPTION_VALUE = '__DEFAULT_LAYOUT__';
const ALL_FIELDS_OPTION_VALUE = '__ALL_FIELDS__';
const REQUIRED_ONLY_OPTION_VALUE = '__REQUIRED_ONLY__';
const CSV_PREVIEW_ROW_COUNT = 3;
const VIEW_MODE_FIELD = 'field';
const VIEW_MODE_TABLE = 'table';
// "Hide unused fields" shows only the fields the rows use; "View all fields" shows the layout.
const COLUMN_VIEW_ALL = 'all';
const COLUMN_VIEW_USED = 'used';
const OPERATION_LABEL = { create: 'New', update: 'Update', unchanged: 'No changes', skipped: "Can't be saved" };
const SUCCESS_STATUS_LABEL_BY_OPERATION = { create: 'Created', update: 'Updated', delete: 'Deleted', unchanged: 'Unchanged' };
// Records whose current values are read per dry-run request.
const DRY_RUN_RECORDS_PER_QUERY = 200;
// Delete dry run lines drawn; the CSV download has all of them.
const DRY_RUN_DISPLAY_LINES = 200;

/**
 * Grid for creating many records of one object at once (or upserting, when match fields are
 * chosen), and, in query mode, for viewing, editing and deleting queried records. Fields, grouping,
 * required-ness and editability come from the object's create-mode layout and field-level
 * security. All reads and writes use UI API GraphQL; no Apex.
 *
 * The caller sets objectApiName (and optionally recordTypeId, showAllFields or requiredFieldsOnly
 * to skip the layout picker) and listens for the done and cancel events.
 * @alias InspectorNativeRecordEntry
 * @extends LightningElement
 * @hideconstructor
 */
export default class InspectorNativeRecordEntry extends NavigationMixin(LightningElement) {
  /** API name of the object to create records for. @type {string} */
  @api objectApiName;

  /**
   * Optional record type applied to every row in this batch. Changing it (or showAllFields,
   * requiredFieldsOnly, useDefaultLayout) after load switches the layout and keeps the rows.
   * @type {string}
   */
  @api
  get recordTypeId() {
    return this._recordTypeIdProp;
  }
  set recordTypeId(value) {
    this._recordTypeIdProp = value;
    this.scheduleLayoutChange();
  }

  /**
   * Optional record type DeveloperName, used to pick a layout when the object has several active
   * record types and recordTypeId isn't set (e.g. ?c__layoutDeveloperName=...). Without a match,
   * the layout picker is shown. @type {string}
   */
  @api layoutDeveloperName;

  /**
   * Skips the layout picker and shows every createable field (e.g. ?c__showAllFields=true). Takes
   * priority over layoutDeveloperName but not recordTypeId. @type {boolean}
   */
  @api
  get showAllFields() {
    return this._showAllFieldsProp;
  }
  set showAllFields(value) {
    this._showAllFieldsProp = value;
    this.scheduleLayoutChange();
  }

  /**
   * Skips the layout picker and shows only fields the object itself requires
   * (e.g. ?c__requiredFieldsOnly=true). Takes priority over layoutDeveloperName but not
   * recordTypeId or showAllFields. @type {boolean}
   */
  @api
  get requiredFieldsOnly() {
    return this._requiredFieldsOnlyProp;
  }
  set requiredFieldsOnly(value) {
    this._requiredFieldsOnlyProp = value;
    this.scheduleLayoutChange();
  }

  /**
   * Skips the layout picker and uses the default layout (recordTypeId null). Takes priority over
   * layoutDeveloperName but not recordTypeId, showAllFields or requiredFieldsOnly. @type {boolean}
   */
  @api
  get useDefaultLayout() {
    return this._useDefaultLayoutProp;
  }
  set useDefaultLayout(value) {
    this._useDefaultLayoutProp = value;
    this.scheduleLayoutChange();
  }

  /**
   * Query mode: the grid is seeded with queried records (queryRecords) and columns come from
   * queryFieldApiNames - no layout or record type picker. Only edited rows are saved, as updates by
   * their Id. Used by the Data Export & Query tab. @type {boolean}
   */
  @api queryMode = false;

  /** Field API names to build columns from in query mode, in display order. @type {string[]} */
  @api queryFieldApiNames = [];

  /** Existing records (flat {apiName: value} maps, including Id) to seed the grid with in query
   *  mode. @type {Array} */
  @api queryRecords = [];

  /** Number of blank rows shown at start. @type {number} @default 1 */
  @api initialRowCount = DEFAULT_INITIAL_ROW_COUNT;

  /** Maximum number of rows in the grid. @type {number} @default 10000 */
  @api maxRows = DEFAULT_MAX_ROWS;

  /** Rows per GraphQL request when saving. @type {number} @default 50 */
  @api batchSize = DEFAULT_BATCH_SIZE;

  isSaving = false;
  isDeleting = false;
  isLoadingDryRun = false;
  errorMessage = '';

  _recordTypeIdProp;
  _showAllFieldsProp = false;
  _requiredFieldsOnlyProp = false;
  _useDefaultLayoutProp = false;
  _layoutChangeScheduled = false;
  _layoutContext;
  _columnGroups = [];
  _flatColumns = [];
  _picklistData;
  _defaultValues = {};
  _rows = [];
  _nextClientId = 1;
  _uiState = UI_STATE_GRID;
  _csvHeaders = [];
  _csvRows = [];
  _saveMode = SAVE_MODE_SOFT;
  _matchFieldApiNames = [];
  // The check shown in the grid before a save (_dryRun: { entries, summary }, _annotations per
  // row) or before a delete (_deleteDryRun), and what it was computed from, so toggling "clear
  // blank cells" doesn't re-read the org. _checkStale: rows changed since the check.
  _dryRun;
  _dryRunInputs;
  _dryRunError = '';
  _annotations = new Map();
  _checkStale = false;
  _clearBlankCells = false;
  _showAttentionOnly = false;
  _deleteDryRun;
  _resultsAreDelete = false;
  _saveResults = [];
  _allOrNothingIncomplete = false;
  _queryBridge = new InspectorNativeQueryBridge();
  _pendingQuery;
  _availableRecordTypes = [];
  _resolvedRecordTypeId;
  _recordTypeResolved = false;
  _showAllFields = false;
  _showRequiredOnly = false;
  _ignoreLayoutRequired = false;
  _columnView = COLUMN_VIEW_ALL;
  _addedColumnApiNames = new Set();
  _isAddFieldOpen = false;
  _viewMode = VIEW_MODE_FIELD;
  _isEditMode = false;
  _pageIndex = 0;
  _selectedClientIds = new Set();

  _connected = false;

  connectedCallback() {
    this._connected = true;
    // objectApiName goes unescaped into every GraphQL query, so anything that isn't a plain API
    // name is rejected first.
    if (!isValidObjectApiName(this.objectApiName)) {
      this.setError({ message: `"${this.objectApiName}" isn't a valid object API name.` });
      return;
    }
    // Query mode has no layout to resolve; wiredQueryModeObjectInfo takes over.
    if (this.queryMode) return;
    this.resolveRecordType();
  }

  disconnectedCallback() {
    this._connected = false;
  }

  // The layout inputs can change together (e.g. recordTypeId cleared and showAllFields set), so the
  // switch waits a microtask and applies them at once.
  scheduleLayoutChange() {
    if (!this._connected || this.queryMode || !this._recordTypeResolved || this._layoutChangeScheduled) return;
    this._layoutChangeScheduled = true;
    // eslint-disable-next-line @lwc/lwc/no-async-operation
    Promise.resolve().then(() => {
      this._layoutChangeScheduled = false;
      this.applyLayoutChange();
    });
  }

  // Rows are kept; their values for fields the new layout doesn't have stay but aren't shown.
  applyLayoutChange() {
    const selection = resolveRecordTypeSelection({
      recordTypeId: this.recordTypeId,
      showAllFields: this.showAllFields,
      requiredFieldsOnly: this.requiredFieldsOnly,
      useDefaultLayout: this.useDefaultLayout,
      layoutDeveloperName: this.layoutDeveloperName,
      availableRecordTypes: this._availableRecordTypes
    });
    if (selection.mode === 'picker') return;
    this._showAllFields = selection.mode === 'allFields';
    this._showRequiredOnly = selection.mode === 'requiredOnly';
    const recordTypeChanged = (selection.recordTypeId || null) !== (this._resolvedRecordTypeId || null);
    this._resolvedRecordTypeId = selection.recordTypeId;
    // A new record type re-fires the create-defaults wire, which rebuilds the columns; otherwise
    // only the column mode changed.
    if (!recordTypeChanged) this.rebuildColumns();
    this.markCheckStale();
  }

  // Holds the create-defaults wire until resolveRecordType() has chosen a recordTypeId, so it
  // doesn't fetch (and briefly show) the default record type's layout first.
  get wireObjectApiName() {
    return this._recordTypeResolved ? this.objectApiName : undefined;
  }

  get wireRecordTypeId() {
    return this._resolvedRecordTypeId || undefined;
  }

  @wire(getRecordCreateDefaults, { objectApiName: '$wireObjectApiName', recordTypeId: '$wireRecordTypeId' })
  wiredCreateDefaults({ data, error }) {
    if (data) {
      this._layoutContext = getCreateContext(data, this.objectApiName);
      this._defaultValues = getInitialFormValues(this._layoutContext.record);
      if (CURRENT_USER_ID && this._layoutContext.objectInfo.fields.OwnerId) {
        this._defaultValues = { ...this._defaultValues, OwnerId: CURRENT_USER_ID };
      }
      this.rebuildColumns();
      this.seedInitialRows();
    } else if (error) {
      this.setError(error);
    }
  }

  @wire(getPicklistValuesByRecordType, { objectApiName: '$objectApiName', recordTypeId: '$resolvedRecordTypeId' })
  wiredPicklists({ data }) {
    if (data) {
      this._picklistData = data;
      if (this.queryMode) {
        if (this._layoutContext?.objectInfo) this.rebuildQueryColumns(this._layoutContext.objectInfo);
      } else {
        this.rebuildColumns();
      }
    }
  }

  // Query mode loads only the object's describe (getObjectInfo); no create layout is involved.
  get queryModeObjectApiName() {
    return this.queryMode ? this.objectApiName : undefined;
  }

  @wire(getObjectInfo, { objectApiName: '$queryModeObjectApiName' })
  wiredQueryModeObjectInfo({ data, error }) {
    if (data) {
      // Same shape as getCreateContext(), so the rest of the component doesn't branch on mode.
      // recordTypeId is the default record type so the picklist-values wire fires and picklist
      // columns get their options.
      this._layoutContext = {
        record: null,
        objectApiName: this.objectApiName,
        recordTypeId: data.defaultRecordTypeId,
        objectInfo: data,
        layout: null
      };
      this.rebuildQueryColumns(data);
      this.seedRowsFromQueryRecords();
    } else if (error) {
      this.setError(error);
    }
  }

  // A field with "." is a parent-relationship field (e.g. "Account.Name") that isn't in this
  // object's objectInfo, so it gets a read-only column of its own.
  rebuildQueryColumns(objectInfo) {
    const columns = this.queryFieldApiNames
      .map((apiName) =>
        apiName.includes('.') ? buildRelationshipFieldModel(apiName) : buildFieldModelForEdit(apiName, objectInfo, {}, this._picklistData)
      )
      .filter(Boolean);
    this._columnGroups = columns.length ? [{ id: 'group-query', heading: 'Queried Fields', columnCount: columns.length, columns }] : [];
    this._flatColumns = columns;
  }

  seedRowsFromQueryRecords() {
    if (this._rows.length > 0) return;
    this._rows = this.queryRecords.map((record) => this.createRowFromQueryRecord(record));
  }

  createRowFromQueryRecord(record) {
    const clientId = this._nextClientId;
    this._nextClientId += 1;
    // Unedited rows aren't saved. existingRecordId makes an edited row an update by Id.
    // originalValues is what handleExitEditMode() reverts to when edits are discarded.
    return {
      clientId,
      values: { ...record },
      originalValues: { ...record },
      touched: false,
      errorMessage: '',
      existingRecordId: record.Id,
      suppliedFields: new Set(),
      importedBlankFields: new Set()
    };
  }

  // See inspectorNativeQueryBridge. Used for the record type lookup, the per-batch match lookup and
  // the match preview, one at a time.
  get pendingGraphqlQuery() {
    return this._pendingQuery;
  }

  @wire(graphql, { query: '$pendingGraphqlQuery' })
  wiredPendingQuery(result) {
    this._queryBridge.handleResult(result);
  }

  runGraphqlQuery(query) {
    const promise = this._queryBridge.beginRequest();
    this._pendingQuery = query;
    return promise;
  }

  // Shows the layout picker unless recordTypeId, showAllFields, requiredFieldsOnly or a matching
  // layoutDeveloperName decides it; the order is in resolveRecordTypeSelection.
  async resolveRecordType() {
    const query = buildRecordTypeQuery(this.objectApiName);
    let recordTypes = [];
    try {
      const data = await this.runGraphqlQuery(query);
      recordTypes = extractRecordTypes({ data });
    } catch (error) {
      // Not fatal: the picker still offers Default Layout, All Fields and Required Only.
      recordTypes = [];
    }
    this._availableRecordTypes = recordTypes;

    const selection = resolveRecordTypeSelection({
      recordTypeId: this.recordTypeId,
      showAllFields: this.showAllFields,
      requiredFieldsOnly: this.requiredFieldsOnly,
      useDefaultLayout: this.useDefaultLayout,
      layoutDeveloperName: this.layoutDeveloperName,
      availableRecordTypes: recordTypes
    });

    if (selection.mode === 'picker') {
      this._uiState = UI_STATE_RECORD_TYPE_PICKER;
      return;
    }
    if (selection.mode === 'allFields') this._showAllFields = true;
    if (selection.mode === 'requiredOnly') this._showRequiredOnly = true;
    this.finishRecordTypeResolution(selection.recordTypeId);
  }

  finishRecordTypeResolution(recordTypeId) {
    this._resolvedRecordTypeId = recordTypeId;
    this._recordTypeResolved = true;
  }

  enableAllFieldsMode() {
    this._showAllFields = true;
    this.finishRecordTypeResolution(null);
  }

  enableRequiredOnlyMode() {
    this._showRequiredOnly = true;
    this.finishRecordTypeResolution(null);
  }

  // "Default Layout" is recordTypeId null: the layout the org resolves for the user without a
  // record type. Layouts can only be reached through a record type, not by name.
  get recordTypeOptions() {
    return [
      { label: 'Default Layout', value: DEFAULT_LAYOUT_OPTION_VALUE },
      ...this._availableRecordTypes.map((rt) => ({ label: rt.label, value: rt.id })),
      { label: 'All Fields (ignore layout)', value: ALL_FIELDS_OPTION_VALUE },
      { label: 'Required Only (ignore layout)', value: REQUIRED_ONLY_OPTION_VALUE }
    ];
  }

  get isRecordTypePickerState() {
    return this._uiState === UI_STATE_RECORD_TYPE_PICKER;
  }

  handleRecordTypeSelect(event) {
    const value = event.detail.value;
    if (value === ALL_FIELDS_OPTION_VALUE) {
      this.enableAllFieldsMode();
    } else if (value === REQUIRED_ONLY_OPTION_VALUE) {
      this.enableRequiredOnlyMode();
    } else if (value === DEFAULT_LAYOUT_OPTION_VALUE) {
      this.finishRecordTypeResolution(null);
    } else {
      this.finishRecordTypeResolution(value);
    }
    this._uiState = UI_STATE_GRID;
  }

  get resolvedRecordTypeId() {
    return this.recordTypeId || this._layoutContext?.recordTypeId;
  }

  rebuildColumns() {
    if (!this._layoutContext?.objectInfo) return;
    if (this._showAllFields) {
      this._columnGroups = buildAllFieldsColumnGroups(this._layoutContext.objectInfo, this._picklistData);
    } else if (this._showRequiredOnly) {
      this._columnGroups = buildRequiredFieldsColumnGroups(this._layoutContext.objectInfo, this._picklistData);
    } else {
      if (!this._layoutContext?.layout) return;
      this._columnGroups = buildColumnGroups(
        this._layoutContext.layout,
        this._layoutContext.objectInfo,
        this._picklistData
      );
    }
    this._flatColumns = flattenColumnGroups(this._columnGroups);
    // A layout switch can drop match fields the new layout doesn't have.
    const apiNames = new Set(this._flatColumns.map((column) => column.apiName));
    if (this._matchFieldApiNames.some((apiName) => !apiNames.has(apiName))) {
      this._matchFieldApiNames = this._matchFieldApiNames.filter((apiName) => apiNames.has(apiName));
    }
  }

  seedInitialRows() {
    if (this._rows.length > 0) return;
    const count = Math.min(this.initialRowCount, this.maxRows);
    for (let i = 0; i < count; i += 1) {
      this._rows = [...this._rows, this.createRow()];
    }
  }

  createRow() {
    const clientId = this._nextClientId;
    this._nextClientId += 1;
    // suppliedFields: fields the user set (mapped columns, edited cells); an update writes only
    // these. importedBlankFields: mapped columns whose cell was blank, which don't clear a field
    // unless "clear blank cells" is chosen in the dry run.
    return { clientId, values: { ...this._defaultValues }, touched: false, errorMessage: '', suppliedFields: new Set(), importedBlankFields: new Set() };
  }

  setError(error) {
    this.errorMessage = error?.body?.message ?? error?.message ?? 'Unknown error loading the form';
  }

  get modalLabel() {
    const objectLabel = this._layoutContext?.objectInfo?.label || this.objectApiName;
    return this.queryMode ? `${objectLabel} Query Results` : `Add or Update ${objectLabel} Records`;
  }

  // An error ends loading, so a failed wire shows the error instead of an endless spinner.
  get isLoading() {
    return !this._layoutContext && !this.hasError && !this.isRecordTypePickerState;
  }

  get hasError() {
    return Boolean(this.errorMessage);
  }

  // visible* getters hide columns from view only; the check and the save read _flatColumns.
  get columnGroups() {
    return filterVisibleColumnGroups(this._columnGroups, this.hiddenColumnApiNames);
  }

  get visibleFlatColumns() {
    return flattenColumnGroups(this.columnGroups);
  }

  // Query mode always shows the queried fields.
  get hiddenColumnApiNames() {
    if (this.queryMode || this._columnView === COLUMN_VIEW_ALL) return new Set();
    const used = selectUsedColumnApiNames({
      columns: this._flatColumns,
      rows: this._rows,
      addedApiNames: this._addedColumnApiNames,
      matchFieldApiNames: this._matchFieldApiNames,
      annotations: this._annotations,
      isRequired: (column) => this.effectiveRequired(column)
    });
    if (used.size === 0) return new Set();
    return new Set(this._flatColumns.map((column) => column.apiName).filter((apiName) => !used.has(apiName)));
  }

  get showColumnViewControls() {
    return !this.queryMode;
  }

  get isShowingUsedColumns() {
    return this._columnView === COLUMN_VIEW_USED;
  }

  get columnViewToggleLabel() {
    return this.isShowingUsedColumns ? 'View All Fields' : 'Hide Unused Fields';
  }

  get columnViewToggleIcon() {
    return this.isShowingUsedColumns ? 'utility:preview' : 'utility:hide';
  }

  handleToggleColumnView() {
    this._columnView = this.isShowingUsedColumns ? COLUMN_VIEW_ALL : COLUMN_VIEW_USED;
    this._isAddFieldOpen = false;
  }

  // "Add Field" lists the fields hidden by "Hide unused fields".
  get addFieldOptions() {
    const hidden = this.hiddenColumnApiNames;
    return this._flatColumns.filter((column) => hidden.has(column.apiName)).map((column) => ({ label: column.label, value: column.apiName }));
  }

  get isAddFieldDisabled() {
    return this.addFieldOptions.length === 0;
  }

  get isAddFieldOpen() {
    return this._isAddFieldOpen;
  }

  handleOpenAddField() {
    this._isAddFieldOpen = !this._isAddFieldOpen;
  }

  handleAddFieldSelect(event) {
    this._addedColumnApiNames = new Set(this._addedColumnApiNames).add(event.detail.value);
    this._isAddFieldOpen = false;
  }

  get hiddenColumnCount() {
    return this.hiddenColumnApiNames.size;
  }

  get hiddenColumnsText() {
    const n = this.hiddenColumnCount;
    return n ? `${n} unused field${n === 1 ? ' is' : 's are'} hidden.` : '';
  }

  get flatColumns() {
    return this._flatColumns.map((column) => ({ ...column, required: this.effectiveRequired(column) }));
  }

  // With ignoreLayoutRequired, only fields the object itself requires block saving.
  effectiveRequired(column) {
    return this._ignoreLayoutRequired ? column.apiRequired : column.required;
  }

  // In view mode (query mode before Edit) every field is read-only.
  effectiveEditable(column) {
    return column.editable && !this.isViewOnly;
  }

  // Query mode starts read-only; create mode has nothing to view.
  get isViewOnly() {
    return this.queryMode && !this._isEditMode;
  }

  get isNotQueryMode() {
    return !this.queryMode;
  }

  get editModeToggleLabel() {
    return this._isEditMode ? 'View Only' : 'Edit';
  }

  handleToggleEditMode() {
    if (this._isEditMode) {
      this.exitEditMode();
    } else {
      this._isEditMode = true;
    }
  }

  // Discards unsaved edits: rows revert to originalValues, and rows added with Add Row (no
  // originalValues) are dropped.
  exitEditMode() {
    this._rows = this._rows
      .filter((row) => row.originalValues)
      .map((row) => ({
        ...row,
        values: { ...row.originalValues },
        touched: false,
        errorMessage: '',
        suppliedFields: new Set(),
        importedBlankFields: new Set()
      }));
    this._isEditMode = false;
    this.clearCheck();
    // Selection is only used in Edit mode, so it is cleared too.
    this._selectedClientIds = new Set();
  }

  // The remove and Row columns, plus the row-selection column in query mode.
  get columnCountWithAction() {
    return this.visibleFlatColumns.length + (this.queryMode ? 3 : 2);
  }

  get hasNoRows() {
    return this._rows.length === 0;
  }

  get ignoreLayoutRequired() {
    return this._ignoreLayoutRequired;
  }

  handleIgnoreLayoutRequiredChange(event) {
    this._ignoreLayoutRequired = event.target.checked;
    this.rebuildDryRun();
  }

  // The rows the grid lists: all of them, or only those the check flagged.
  get listedRows() {
    if (!this._showAttentionOnly) return this._rows;
    return this._rows.filter((row) => this._annotations.get(row.clientId)?.needsAttention);
  }

  get pageCount() {
    return Math.max(1, Math.ceil(this.listedRows.length / PAGE_SIZE));
  }

  get currentPageIndex() {
    return Math.min(this._pageIndex, this.pageCount - 1);
  }

  get showPager() {
    return this.listedRows.length > PAGE_SIZE;
  }

  get pageSummary() {
    const total = this.listedRows.length;
    const start = this.currentPageIndex * PAGE_SIZE;
    const end = Math.min(start + PAGE_SIZE, total);
    return `Rows ${(start + 1).toLocaleString()}-${end.toLocaleString()} of ${total.toLocaleString()}`;
  }

  get isFirstPage() {
    return this.currentPageIndex === 0;
  }

  get isLastPage() {
    return this.currentPageIndex >= this.pageCount - 1;
  }

  handlePreviousPage() {
    this._pageIndex = Math.max(0, this.currentPageIndex - 1);
  }

  handleNextPage() {
    this._pageIndex = Math.min(this.pageCount - 1, this.currentPageIndex + 1);
  }

  // Object access from the UI API: without Edit or Delete on the object, the buttons are disabled
  // with an explanation (accessNotice).
  get objectLabel() {
    // "User records", not the plural label: User's labelPlural is "People".
    return `${this._layoutContext?.objectInfo?.label || this.objectApiName} records`;
  }

  get canEditRecords() {
    return this._layoutContext?.objectInfo?.updateable !== false;
  }

  get canDeleteRecords() {
    return this._layoutContext?.objectInfo?.deletable !== false;
  }

  get isEditToggleDisabled() {
    return !this._isEditMode && !this.canEditRecords && !this.canDeleteRecords;
  }

  get accessNotice() {
    if (!this.queryMode || !this._layoutContext?.objectInfo) return '';
    const missing = [];
    if (!this.canEditRecords) missing.push('edit');
    if (!this.canDeleteRecords) missing.push('delete');
    return missing.length ? `You don't have permission to ${missing.join(' or ')} ${this.objectLabel}. Ask your Salesforce admin if you need to.` : '';
  }

  get rows() {
    const visibleColumns = this.visibleFlatColumns;
    const rowNumberByClientId = this.rowNumberByClientId();
    const start = this.currentPageIndex * PAGE_SIZE;
    return this.listedRows.slice(start, start + PAGE_SIZE).map((row) => {
      const annotation = this._annotations.get(row.clientId);
      return {
        clientId: row.clientId,
        rowNumber: rowNumberByClientId.get(row.clientId),
        errorRowKey: `${row.clientId}-error`,
        errorMessage: row.errorMessage,
        selected: this._selectedClientIds.has(row.clientId),
        status: this.formatRowStatus(annotation),
        rowClass: annotation?.needsAttention ? 'grid-row_attention' : '',
        cells: visibleColumns.map((column) => {
          const cellNote = annotation?.cells.get(column.apiName);
          return {
            ...column,
            // A field you can't edit (Id, CreatedDate, anything in view mode) isn't "required" of you.
            required: this.effectiveRequired(column) && this.effectiveEditable(column),
            editable: this.effectiveEditable(column),
            notEditable: !this.effectiveEditable(column),
            value: row.values[column.apiName] ?? null,
            rawValue: String(row.values[column.apiName] ?? ''),
            cellClass: `${this.cellColumnClass}${cellNote?.problem ? ' grid-cell_problem' : ''}`,
            hasProblem: Boolean(cellNote?.problem),
            problemText: cellNote?.messages.join(' ') ?? '',
            hasOldValue: Boolean(cellNote?.changed && cellNote.oldValue !== null),
            oldValue: cellNote?.oldValue ?? ''
          };
        })
      };
    });
  }

  // The row's status cell: what saving it would do, and the row-level issues behind the i icon.
  formatRowStatus(annotation) {
    if (!annotation) return { label: '', hasIssues: false, issueText: '', className: 'grid-status' };
    const label = OPERATION_LABEL[annotation.operation] ?? '';
    const record = annotation.operation === 'update' || annotation.operation === 'unchanged' ? annotation.recordName || annotation.recordId : '';
    const issueText = [...annotation.rowIssues, ...(record ? [`Matched record: ${record}`] : [])].join(' ');
    const flagged = annotation.rowIssues.length > 0 || annotation.operation === 'skipped';
    return {
      label,
      hasIssues: annotation.rowIssues.length > 0,
      hasInfo: !annotation.rowIssues.length && Boolean(record),
      issueText,
      className: `grid-status${flagged ? ' grid-status_problem' : ''}`
    };
  }

  // Table View (raw text cells) and Field View (typed inputs) render the same rows and columns.
  get isFieldView() {
    return this._viewMode === VIEW_MODE_FIELD;
  }

  get isTableView() {
    return this._viewMode === VIEW_MODE_TABLE;
  }

  get fieldViewButtonVariant() {
    return this.isFieldView ? 'brand' : 'neutral';
  }

  get tableViewButtonVariant() {
    return this.isTableView ? 'brand' : 'neutral';
  }

  get cellColumnClass() {
    return this.isTableView ? 'raw-cell-col' : 'field-col';
  }

  handleViewModeChange(event) {
    this._viewMode = event.currentTarget.dataset.value;
  }

  get isAddRowDisabled() {
    return this.isViewOnly || this._rows.length >= this.maxRows;
  }

  get isRemoveRowDisabled() {
    return this.isViewOnly;
  }

  // Bulk delete (query mode): only in Edit mode, and not while a save or delete is running.
  get selectedRowCount() {
    return this._selectedClientIds.size;
  }

  get isAllRowsSelected() {
    return this._rows.length > 0 && this._rows.every((row) => this._selectedClientIds.has(row.clientId));
  }

  get isRowSelectionDisabled() {
    return this.isViewOnly || this.isSaving || this.isDeleting;
  }

  get deleteSelectedButtonLabel() {
    return this.selectedRowCount ? `Delete Selected (${this.selectedRowCount})` : 'Delete Selected';
  }

  get isDeleteSelectedDisabled() {
    return this.isRowSelectionDisabled || this.selectedRowCount === 0 || !this.canDeleteRecords;
  }

  get isDeleteReviewState() {
    return this._uiState === UI_STATE_DELETE_REVIEW;
  }

  handleSelectAllToggle(event) {
    this._selectedClientIds = event.target.checked ? new Set(this._rows.map((row) => row.clientId)) : new Set();
  }

  handleRowSelectToggle(event) {
    const clientId = Number(event.currentTarget.dataset.rowId);
    const next = new Set(this._selectedClientIds);
    if (event.target.checked) {
      next.add(clientId);
    } else {
      next.delete(clientId);
    }
    this._selectedClientIds = next;
  }

  get isMappingState() {
    return this._uiState === UI_STATE_MAPPING;
  }

  get isPasteState() {
    return this._uiState === UI_STATE_PASTE;
  }

  get isResultsState() {
    return this._uiState === UI_STATE_RESULTS;
  }

  get isMatchFieldsState() {
    return this._uiState === UI_STATE_MATCH_FIELDS;
  }

  get csvHeadersForMapping() {
    return this._csvHeaders;
  }

  // The first parsed rows, shown next to the column mapping.
  get csvPreviewRows() {
    return this._csvRows.slice(0, CSV_PREVIEW_ROW_COUNT).map((row, rowIndex) => ({
      key: `preview-${rowIndex}`,
      cells: this._csvHeaders.map((header, cellIndex) => ({ key: header, value: row[cellIndex] ?? '' }))
    }));
  }

  get touchedRowCount() {
    return this._rows.filter((row) => row.touched).length;
  }

  // The check is current when it has loaded and no row changed since.
  get isCheckCurrent() {
    return Boolean(this._dryRun) && !this._checkStale;
  }

  // One button: "Check N Rows" runs the check, which is shown in the grid; once it's current the
  // same button saves what the check showed.
  get saveButtonLabel() {
    if (this.isLoadingDryRun) return 'Checking...';
    if (this.isCheckCurrent) return this.confirmSaveButtonLabel;
    const n = this.touchedRowCount;
    return n ? `Check ${n.toLocaleString()} Row${n === 1 ? '' : 's'}` : 'Check Rows';
  }

  get saveButtonIcon() {
    return this.isCheckCurrent ? 'utility:save' : 'utility:preview';
  }

  get isSaveDisabled() {
    if (this.isSaving || this.isDeleting || this.isLoadingDryRun || this.touchedRowCount === 0) return true;
    return this.isCheckCurrent && this.isConfirmSaveDisabled;
  }

  // Save is possible only once the dry run has loaded, and only when it found something to write.
  // All or nothing also refuses rows the dry run skipped.
  get isConfirmSaveDisabled() {
    const summary = this._dryRun?.summary;
    if (this.isSaving || this.isLoadingDryRun || !summary) return true;
    if (this._saveMode === SAVE_MODE_ALL_OR_NOTHING && summary.skipped > 0) return true;
    return summary.creates + summary.updates === 0;
  }

  get confirmSaveButtonLabel() {
    const summary = this._dryRun?.summary;
    const count = summary ? summary.creates + summary.updates : 0;
    return count ? `Save ${count.toLocaleString()} Record${count === 1 ? '' : 's'}` : 'Nothing to Save';
  }

  get saveModeOptions() {
    return [
      { value: SAVE_MODE_SOFT, label: 'Save the other rows' },
      { value: SAVE_MODE_ALL_OR_NOTHING, label: 'Stop saving (all or nothing)' }
    ];
  }

  handleSaveModeChange(event) {
    this._saveMode = event.detail.value;
  }

  get saveMode() {
    return this._saveMode;
  }

  get matchFieldApiNames() {
    return this._matchFieldApiNames;
  }

  get matchFieldOptions() {
    return this._flatColumns
      .filter((column) => !NON_MATCHABLE_FIELD_TYPES.has(column.type))
      .map((column) => ({ label: column.label, value: column.apiName }));
  }

  get hasMatchFields() {
    return this._matchFieldApiNames.length > 0;
  }

  get matchFieldSummary() {
    const labelByApiName = new Map(this._flatColumns.map((column) => [column.apiName, column.label]));
    return this._matchFieldApiNames.map((apiName) => labelByApiName.get(apiName) ?? apiName).join(', ');
  }

  // The dry run, as shown on the save screen.
  get dryRun() {
    return this._dryRun;
  }

  get dryRunError() {
    return this._dryRunError;
  }

  get clearBlankCells() {
    return this._clearBlankCells;
  }

  // The check's summary above the grid.
  get dryRunSummaryItems() {
    const summary = this._dryRun?.summary;
    if (!summary) return [];
    const plural = (n, one, many) => `${n.toLocaleString()} ${n === 1 ? one : many}`;
    const items = [];
    if (summary.creates) items.push({ key: 'create', text: `${plural(summary.creates, 'new record', 'new records')}`, className: '' });
    if (summary.updates) {
      items.push({ key: 'update', text: `${plural(summary.updates, 'update', 'updates')} (${plural(summary.changedFields, 'field', 'fields')})`, className: '' });
    }
    if (summary.unchanged) items.push({ key: 'unchanged', text: `${plural(summary.unchanged, 'row', 'rows')} without changes`, className: 'slds-text-color_weak' });
    if (summary.skipped) items.push({ key: 'skipped', text: `${plural(summary.skipped, "row can't", "rows can't")} be saved`, className: 'slds-text-color_error' });
    if (!summary.creates && !summary.updates) items.push({ key: 'nothing', text: 'Nothing to save', className: 'slds-text-color_weak' });
    return items;
  }

  get hasCheck() {
    return Boolean(this._dryRun);
  }

  get attentionRowCount() {
    return [...this._annotations.values()].filter((annotation) => annotation.needsAttention).length;
  }

  get attentionText() {
    const n = this.attentionRowCount;
    return n ? `${n.toLocaleString()} row${n === 1 ? ' needs' : 's need'} attention: red cells have an ⓘ icon with the details.` : '';
  }

  get showAttentionOnly() {
    return this._showAttentionOnly;
  }

  handleShowAttentionOnlyChange(event) {
    this._showAttentionOnly = event.target.checked;
    this._pageIndex = 0;
  }

  get isCheckStale() {
    return Boolean(this._dryRun) && this._checkStale;
  }

  get hasClearedFields() {
    return (this._dryRun?.summary.clearedFields ?? 0) > 0;
  }

  get clearedFieldsText() {
    const n = this._dryRun?.summary.clearedFields ?? 0;
    return `${n.toLocaleString()} field${n === 1 ? '' : 's'} with a value will be cleared. Check them below.`;
  }

  get showClearBlankCellsOption() {
    return Boolean(this._dryRun?.summary.hasImportedBlanks);
  }

  get showAllOrNothingSkippedNote() {
    return this._saveMode === SAVE_MODE_ALL_OR_NOTHING && (this._dryRun?.summary.skipped ?? 0) > 0;
  }

  rowNumberByClientId() {
    return new Map(this._rows.map((row, index) => [row.clientId, index + 1]));
  }

  // The review list (rows needing attention first, then the rest), for the dry run CSV.
  get dryRunReview() {
    if (!this._dryRun) return { attention: [], fine: [] };
    const clientIds = new Set(this._dryRun.entries.map((entry) => entry.clientId));
    return buildDryRunReview({
      plan: this._dryRun,
      rows: this._rows.filter((row) => clientIds.has(row.clientId)),
      columns: this._flatColumns,
      rowNumberByClientId: this.rowNumberByClientId(),
      nameFieldApiName: this.nameFieldApiName
    });
  }

  // The dry run CSV: rows needing attention first, one line per field written (or one line for a
  // row that writes nothing), with the row's issues.
  buildDryRunLines() {
    if (!this._dryRun) return [];
    const { attention, fine } = this.dryRunReview;
    const operationLabel = { create: 'create', update: 'update', unchanged: 'no changes', skipped: "can't be saved" };
    return [...attention, ...fine].flatMap((entry) => {
      const values = this._rows.find((row) => row.clientId === entry.clientId)?.values;
      const base = {
        row: entry.rowNumber,
        operation: operationLabel[entry.operation],
        recordId: entry.recordId ?? '',
        recordName: entry.recordName || (entry.operation === 'create' ? this.getRecordDisplayName(values) : ''),
        note: entry.issues.join(' ')
      };
      if (!entry.fields.length) return [{ ...base, field: '', currentValue: '', newValue: '' }];
      return entry.fields.map((field) => ({
        ...base,
        field: field.label,
        currentValue: entry.operation === 'update' ? field.currentValue ?? '' : '',
        newValue: field.newValue ?? ''
      }));
    });
  }

  handleClearBlankCellsChange(event) {
    this._clearBlankCells = event.target.checked;
    this.rebuildDryRun();
  }

  handleDownloadDryRun() {
    this.downloadCsv(buildDryRunCsv(this.buildDryRunLines()), `${this.objectApiName}_dry_run.csv`);
  }

  // The field that names a record in the dry run: Name when the object has it.
  get nameFieldApiName() {
    const objectInfo = this._layoutContext?.objectInfo;
    if (!objectInfo) return null;
    if (objectInfo.fields?.Name) return 'Name';
    return (objectInfo.nameFields ?? []).find((apiName) => objectInfo.fields?.[apiName]) ?? null;
  }

  get saveResults() {
    return [...this._saveResults].sort((a, b) => a.rowNumber - b.rowNumber).map((result) => ({
      ...result,
      statusLabel: this.resultStatusLabel(result),
      statusClass: this.resultStatusClass(result)
    }));
  }

  // The results screen shows either a save or a delete; _saveResults is reset before each.
  get resultsHeading() {
    return this._resultsAreDelete ? 'Delete results' : 'Save results';
  }

  get allOrNothingIncomplete() {
    return this._allOrNothingIncomplete;
  }

  resultStatusLabel(result) {
    if (result.operation === 'skipped') return 'Skipped';
    return result.success ? SUCCESS_STATUS_LABEL_BY_OPERATION[result.operation] : 'Failed';
  }

  resultStatusClass(result) {
    if (result.operation === 'unchanged') return 'slds-text-color_weak';
    if (result.operation === 'skipped') return 'slds-text-color_error';
    return result.success ? 'slds-text-color_success' : 'slds-text-color_error';
  }

  get createdBeforeStopCount() {
    return this._saveResults.filter((result) => result.success && result.operation !== 'unchanged').length;
  }

  handleAddRow() {
    if (this.isAddRowDisabled) return;
    this._rows = [...this._rows, this.createRow()];
    this._pageIndex = this.pageCount - 1;
  }

  handleRemoveRow(event) {
    const clientId = Number(event.currentTarget.dataset.rowId);
    this._rows = this._rows.filter((row) => row.clientId !== clientId);
    this.markCheckStale();
  }

  handleDownloadTemplate() {
    const csv = buildCsvTemplate(this._flatColumns);
    this.downloadCsv(csv, `${this.objectApiName}_import_template.csv`);
  }

  // Query mode's Export CSV: the grid as it is now, including unsaved edits.
  handleExportCurrentRows() {
    const csv = buildRowsCsv(this._flatColumns, this._rows);
    this.downloadCsv(csv, `${this.objectApiName}_query_results.csv`);
  }

  handleExportResults() {
    const resultRows = this._saveResults.map((result) => ({
      values: result.values,
      status: result.success ? 'Success' : 'Failed',
      name: result.recordName,
      detail: result.detail
    }));
    const csv = buildResultsCsv(this._flatColumns, resultRows);
    this.downloadCsv(csv, `${this.objectApiName}_upsert_results.csv`);
  }

  downloadCsv(csv, fileName) {
    const link = this.template.querySelector('[data-id="download-link"]');
    link.href = `data:text/csv;charset=utf-8,${encodeURIComponent(csv)}`;
    link.download = fileName;
    link.click();
  }

  handleImportCsvClick() {
    this.template.querySelector('[data-id="csv-file-input"]').click();
  }

  handleCsvFileChange(event) {
    const file = event.target.files?.[0];
    event.target.value = null;
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => this.handleCsvLoaded(reader.result);
    reader.readAsText(file);
  }

  handleCsvLoaded(text) {
    const { headers, rows } = parseCsv(text);
    if (!headers.length || !rows.length) {
      showToast(this, 'Nothing to import', 'The CSV file has no data rows', 'warning');
      return;
    }
    this._csvHeaders = headers;
    this._csvRows = rows;
    this._uiState = UI_STATE_MAPPING;
  }

  handleMappingBack() {
    this._uiState = UI_STATE_GRID;
  }

  // Paste from Excel: tab-separated text, then the same mapping screen as CSV import.
  handleOpenPaste() {
    this._uiState = UI_STATE_PASTE;
  }

  handlePasteBack() {
    this._uiState = UI_STATE_GRID;
  }

  handlePasteContinue() {
    const text = this.template.querySelector('[data-id="paste-textarea"]')?.value;
    if (!text?.trim()) {
      showToast(this, 'Nothing to import', 'Paste some data first', 'warning');
      return;
    }
    const { headers, rows } = parseClipboardData(text);
    if (!headers.length || !rows.length) {
      showToast(this, 'Nothing to import', 'That doesn’t look like tab-separated data with a header row', 'warning');
      return;
    }
    this._csvHeaders = headers;
    this._csvRows = rows;
    this._uiState = UI_STATE_MAPPING;
  }

  handleOpenMatchFields() {
    this._uiState = UI_STATE_MATCH_FIELDS;
  }

  handleMatchFieldsDone() {
    this._uiState = UI_STATE_GRID;
  }

  handleMappingMatchFieldToggle(event) {
    this.toggleMatchField(event.detail.apiName);
  }

  handleMatchFieldChange(event) {
    this._matchFieldApiNames = event.detail.value;
    this.markCheckStale();
  }

  toggleMatchField(apiName) {
    this._matchFieldApiNames = this._matchFieldApiNames.includes(apiName)
      ? this._matchFieldApiNames.filter((f) => f !== apiName)
      : [...this._matchFieldApiNames, apiName];
    this.markCheckStale();
  }

  handleApplyMapping() {
    const mappingDialog = this.template.querySelector('c-inspector-native-mapping');
    const mapping = mappingDialog.getMapping();
    const rowsToAdd = this._csvRows.slice(0, this.maxRows).map((csvRow) => this.buildRowFromCsv(csvRow, mapping));

    this._rows = rowsToAdd;
    this._uiState = UI_STATE_GRID;
    this._pageIndex = 0;
    // An import shows only the imported fields; "View All Fields" brings the rest back.
    this._columnView = COLUMN_VIEW_USED;
    this._addedColumnApiNames = new Set();
    if (rowsToAdd.length < this._csvRows.length) {
      showToast(this, 'Row limit reached', `Only the first ${rowsToAdd.length} row(s) were imported`, 'warning');
    }
    // The check runs straight away, so problems show in the preview.
    this.clearCheck();
    this.loadDryRun();
  }

  buildRowFromCsv(csvRow, mapping) {
    const row = this.createRow();
    const importedValues = mapCsvRowToValues(csvRow, this._csvHeaders, mapping, this._flatColumns);
    const values = { ...row.values, ...importedValues };
    if (CURRENT_USER_ID && this._layoutContext.objectInfo.fields.OwnerId && !values.OwnerId) {
      values.OwnerId = CURRENT_USER_ID;
    }
    const importedApiNames = Object.keys(importedValues);
    const importedBlankFields = new Set(importedApiNames.filter((apiName) => importedValues[apiName] === null));
    // A cell with text that didn't convert (e.g. "abc" in a number column) arrives as null; the dry
    // run lists it as a problem instead of treating it as a deliberate blank.
    const headerIndex = new Map(this._csvHeaders.map((header, index) => [header, index]));
    const invalidImportValues = {};
    [...importedBlankFields].forEach((apiName) => {
      const raw = String(csvRow[headerIndex.get(mapping[apiName])] ?? '').trim();
      if (raw) invalidImportValues[apiName] = raw;
    });
    return { ...row, touched: true, values, suppliedFields: new Set(importedApiNames), importedBlankFields, invalidImportValues };
  }

  handleFieldChange(event) {
    const clientId = Number(event.currentTarget.dataset.rowId);
    const { apiName, value } = event.detail;
    this.applyFieldValue(clientId, apiName, value);
  }

  // Table View cells go through coerceCsvValue, like CSV and pasted values.
  handleRawCellChange(event) {
    const clientId = Number(event.currentTarget.dataset.rowId);
    const apiName = event.currentTarget.dataset.apiName;
    const column = this._flatColumns.find((c) => c.apiName === apiName);
    const value = coerceCsvValue(column, event.target.value);
    this.applyFieldValue(clientId, apiName, value);
  }

  applyFieldValue(clientId, apiName, value) {
    this._rows = this._rows.map((row) => {
      if (row.clientId !== clientId) return row;
      const suppliedFields = new Set(row.suppliedFields).add(apiName);
      const importedBlankFields = new Set(row.importedBlankFields);
      importedBlankFields.delete(apiName);
      const invalidImportValues = { ...row.invalidImportValues };
      delete invalidImportValues[apiName];
      return { ...row, touched: true, errorMessage: '', values: { ...row.values, [apiName]: value }, suppliedFields, importedBlankFields, invalidImportValues };
    });
    // The edited cell's note no longer applies; the rest of the check is out of date until it runs
    // again.
    const annotation = this._annotations.get(clientId);
    if (annotation?.cells.has(apiName)) {
      const cells = new Map(annotation.cells);
      cells.delete(apiName);
      const annotations = new Map(this._annotations);
      annotations.set(clientId, { ...annotation, cells, needsAttention: annotation.rowIssues.length > 0 || [...cells.values()].some((cell) => cell.problem) });
      this._annotations = annotations;
    }
    this.markCheckStale();
  }

  markCheckStale() {
    if (this._dryRun) this._checkStale = true;
  }

  clearCheck() {
    this._dryRun = undefined;
    this._dryRunInputs = undefined;
    this._dryRunError = '';
    this._annotations = new Map();
    this._checkStale = false;
    this._showAttentionOnly = false;
  }

  handleCancel() {
    this.dispatchEvent(new CustomEvent('cancel'));
  }

  handleSaveClick() {
    if (this.isSaveDisabled) return;
    if (this.isCheckCurrent) {
      this.handleConfirmSave();
    } else {
      this.loadDryRun();
    }
  }

  /**
   * The dry run before a save: finds each row's record (by Id or match fields), reads the current
   * values of the fields the rows would change, and works out what each row would do
   * (buildChangePlan). Nothing is written. Save is disabled until it has loaded.
   */
  async loadDryRun() {
    if (this.isLoadingDryRun) return;
    this.isLoadingDryRun = true;
    this.clearCheck();
    try {
      const rows = this._rows.filter((row) => row.touched);
      const matchedIdByClientId = new Map();
      const matchCountByClientId = new Map();
      for (let i = 0; i < rows.length; i += this.batchSize) {
        // eslint-disable-next-line no-await-in-loop
        const details = await this.resolveMatchDetails(rows.slice(i, i + this.batchSize));
        details.matchedIdByClientId.forEach((id, clientId) => matchedIdByClientId.set(clientId, id));
        details.matchCountByClientId.forEach((n, clientId) => matchCountByClientId.set(clientId, n));
      }
      const recordIds = [...new Set(matchedIdByClientId.values())];
      const currentValuesById = await this.readCurrentValues(recordIds, this.dryRunFieldApiNames(rows, matchedIdByClientId));
      this._dryRunInputs = { clientIds: rows.map((row) => row.clientId), matchedIdByClientId, matchCountByClientId, currentValuesById };
      this.rebuildDryRun();
    } catch (error) {
      this._dryRunError = `The check couldn't read the existing records, so nothing can be saved yet: ${error?.body?.message ?? error?.message ?? 'Unknown error'}`;
    } finally {
      this.isLoadingDryRun = false;
    }
  }

  // Recomputes the plan from the records already read: after the check, and when "clear blank
  // cells" or "ignore layout-required fields" changes.
  rebuildDryRun() {
    if (!this._dryRunInputs) return;
    const clientIds = new Set(this._dryRunInputs.clientIds);
    const rows = this._rows.filter((row) => clientIds.has(row.clientId));
    const plan = buildChangePlan({
      rows,
      columns: this._flatColumns,
      matchedIdByClientId: this._dryRunInputs.matchedIdByClientId,
      matchCountByClientId: this._dryRunInputs.matchCountByClientId,
      currentValuesById: this._dryRunInputs.currentValuesById,
      clearBlanks: this._clearBlankCells,
      nameFieldApiName: this.nameFieldApiName
    });
    const requiredColumns = this._flatColumns.filter((column) => column.editable && this.effectiveRequired(column));
    this._dryRun = applyRequiredFieldCheck(plan, rows, requiredColumns);
    this._annotations = buildGridAnnotations({ plan: this._dryRun, rows, columns: this._flatColumns, nameFieldApiName: this.nameFieldApiName });
  }

  // The fields to read for the dry run: every editable field a matched row supplies, plus the name.
  dryRunFieldApiNames(rows, matchedIdByClientId) {
    const editable = new Set(this._flatColumns.filter((column) => column.editable).map((column) => column.apiName));
    const apiNames = new Set();
    rows
      .filter((row) => matchedIdByClientId.has(row.clientId))
      .forEach((row) => (row.suppliedFields ?? editable).forEach((apiName) => editable.has(apiName) && apiNames.add(apiName)));
    if (this.nameFieldApiName) apiNames.add(this.nameFieldApiName);
    return [...apiNames];
  }

  // record Id -> { apiName: value }. Records that can't be read (deleted, no access) are absent.
  async readCurrentValues(recordIds, fieldApiNames) {
    const valuesById = new Map();
    for (let i = 0; i < recordIds.length; i += DRY_RUN_RECORDS_PER_QUERY) {
      const query = buildCurrentValuesQuery(this._layoutContext.objectApiName, fieldApiNames, recordIds.slice(i, i + DRY_RUN_RECORDS_PER_QUERY));
      // eslint-disable-next-line no-await-in-loop
      const data = await this.runGraphqlQuery(query);
      extractCurrentValues({ data }, this._layoutContext.objectApiName, fieldApiNames).forEach((values, id) => valuesById.set(id, values));
    }
    return valuesById;
  }

  // Writes exactly what the dry run showed: creates and the changed fields of updates. Unchanged
  // and skipped rows aren't sent; they're reported in the results.
  async handleConfirmSave() {
    if (this.isConfirmSaveDisabled) return;
    const entryByClientId = new Map(this._dryRun.entries.map((entry) => [entry.clientId, entry]));
    const plannedRows = this._rows.filter((row) => entryByClientId.has(row.clientId));
    const rowsToSave = plannedRows.filter((row) => ['create', 'update'].includes(entryByClientId.get(row.clientId).operation));

    const rowNumberByClientId = this.rowNumberByClientId();
    const valuesByClientId = new Map(plannedRows.map((row) => [row.clientId, row.values]));

    this.isSaving = true;
    this.errorMessage = '';
    this._allOrNothingIncomplete = false;
    this._resultsAreDelete = false;
    this._saveResults = [];
    try {
      const notSent = this._dryRun.entries
        .filter((entry) => entry.operation === 'unchanged' || entry.operation === 'skipped')
        .map((entry) =>
          entry.operation === 'unchanged'
            ? { clientId: entry.clientId, success: true, recordId: entry.recordId, operation: 'unchanged' }
            : { clientId: entry.clientId, success: false, errorMessage: entry.reason, operation: 'skipped' }
        );
      if (notSent.length) this.applyBatchResults(notSent, rowNumberByClientId, valuesByClientId);
      await this.saveRowsInBatches(rowsToSave, entryByClientId, rowNumberByClientId, valuesByClientId);
    } catch (error) {
      this.setError(error);
    } finally {
      this.isSaving = false;
      this.logSaveResults('Save records');
      this.clearCheck();
      // Results show whatever was attempted, including batches saved before an error.
      if (this._saveResults.length > 0) {
        this._uiState = UI_STATE_RESULTS;
      }
    }
  }

  async saveRowsInBatches(rowsToSave, entryByClientId, rowNumberByClientId, valuesByClientId) {
    for (let i = 0; i < rowsToSave.length; i += this.batchSize) {
      const batch = rowsToSave.slice(i, i + this.batchSize);
      const matchedIdByClientId = new Map();
      const fieldsByClientId = new Map();
      batch.forEach((row) => {
        const entry = entryByClientId.get(row.clientId);
        if (entry.operation === 'update') matchedIdByClientId.set(row.clientId, entry.recordId);
        fieldsByClientId.set(row.clientId, entry.fieldsToWrite);
      });
      const mutation = buildUpsertMutation(this._layoutContext.objectApiName, this._flatColumns, batch, matchedIdByClientId, fieldsByClientId);
      // eslint-disable-next-line no-await-in-loop
      const result = await executeMutation({ query: mutation });
      const batchResults = extractSaveResults(result, batch, matchedIdByClientId);
      // Applied per batch, so rows already saved stay out of the grid if a later batch fails
      // (and can't be created twice on retry).
      this.applyBatchResults(batchResults, rowNumberByClientId, valuesByClientId);
      if (this._saveMode === SAVE_MODE_ALL_OR_NOTHING && batchResults.some((r) => !r.success)) {
        // Rows are saved individually and can't be rolled back, so All or nothing stops at the
        // first failure and the report says what was already saved.
        this._allOrNothingIncomplete = true;
        break;
      }
    }
  }

  // A row's existingRecordId (query mode) wins over a match-field lookup; the lookup only runs for
  // rows without one.
  async resolveMatchDetails(batch) {
    const matchedIdByClientId = new Map(
      batch.filter((row) => row.existingRecordId).map((row) => [row.clientId, row.existingRecordId])
    );
    const matchCountByClientId = new Map();
    const rowsNeedingLookup = batch.filter((row) => !row.existingRecordId);
    if (this._matchFieldApiNames.length && rowsNeedingLookup.length) {
      const query = buildMatchQuery(this._layoutContext.objectApiName, this._matchFieldApiNames, this._flatColumns, rowsNeedingLookup);
      if (query) {
        const data = await this.runGraphqlQuery(query);
        const details = extractMatchDetails({ data }, this._layoutContext.objectApiName, this._matchFieldApiNames, rowsNeedingLookup);
        details.matchedIdByClientId.forEach((id, clientId) => matchedIdByClientId.set(clientId, id));
        details.matchCountByClientId.forEach((n, clientId) => matchCountByClientId.set(clientId, n));
      }
    }
    return { matchedIdByClientId, matchCountByClientId };
  }

  applyBatchResults(results, rowNumberByClientId, valuesByClientId) {
    const succeededClientIds = new Set(results.filter((r) => r.success).map((r) => r.clientId));
    const failedByClientId = new Map(results.filter((r) => !r.success).map((r) => [r.clientId, r.errorMessage]));

    this._rows = this._rows
      .filter((row) => !succeededClientIds.has(row.clientId))
      .map((row) => (failedByClientId.has(row.clientId) ? { ...row, errorMessage: failedByClientId.get(row.clientId) } : row));

    this._saveResults = [
      ...this._saveResults,
      ...results.map((result) => ({
        clientId: result.clientId,
        rowNumber: rowNumberByClientId.get(result.clientId),
        operation: result.operation,
        success: result.success,
        detail: result.success ? result.recordId : result.errorMessage,
        recordName: this.getRecordDisplayName(valuesByClientId.get(result.clientId)),
        values: valuesByClientId.get(result.clientId)
      }))
    ];
  }

  // The row's name from the object's name fields (objectInfo.nameFields), e.g. FirstName +
  // LastName on Contact. Blank when none were in the row.
  getRecordDisplayName(values) {
    const nameFields = this._layoutContext?.objectInfo?.nameFields ?? [];
    return nameFields
      .map((apiName) => values?.[apiName])
      .filter((value) => value !== null && value !== undefined && value !== '')
      .join(' ')
      .trim();
  }

  /**
   * The dry run before a delete: reads the selected records again and lists what will be deleted.
   * Records that no longer exist or can't be read are listed as skipped. Nothing is deleted until
   * "Delete" is clicked on that screen.
   */
  async handleDeleteSelectedClick() {
    if (this.isDeleteSelectedDisabled) return;
    const rows = this._rows.filter((row) => this._selectedClientIds.has(row.clientId) && row.existingRecordId);
    this._uiState = UI_STATE_DELETE_REVIEW;
    this._deleteDryRun = undefined;
    this._dryRunError = '';
    this.isLoadingDryRun = true;
    try {
      const nameField = this.nameFieldApiName;
      const currentValuesById = await this.readCurrentValues([...new Set(rows.map((row) => row.existingRecordId))], nameField ? [nameField] : []);
      this._deleteDryRun = rows.map((row) => {
        const current = currentValuesById.get(row.existingRecordId);
        return {
          clientId: row.clientId,
          recordId: row.existingRecordId,
          recordName: (current && nameField && current[nameField]) || this.getRecordDisplayName(row.values),
          willDelete: Boolean(current),
          reason: current ? '' : "Already deleted, or you can't see it any more."
        };
      });
    } catch (error) {
      this._dryRunError = `The dry run couldn't read the selected records, so nothing can be deleted yet: ${error?.body?.message ?? error?.message ?? 'Unknown error'}`;
    } finally {
      this.isLoadingDryRun = false;
    }
  }

  get deleteDryRunLines() {
    const rowNumberByClientId = this.rowNumberByClientId();
    // Records that can't be deleted are listed first.
    const ordered = [...(this._deleteDryRun ?? [])].sort((a, b) => Number(a.willDelete) - Number(b.willDelete));
    return ordered.slice(0, DRY_RUN_DISPLAY_LINES).map((entry) => ({
      ...entry,
      key: entry.clientId,
      row: rowNumberByClientId.get(entry.clientId),
      statusText: entry.willDelete ? 'Will be deleted' : `Skipped: ${entry.reason}`,
      statusClass: entry.willDelete ? '' : 'dry-run-row_problem'
    }));
  }

  get deleteDryRunCount() {
    return (this._deleteDryRun ?? []).filter((entry) => entry.willDelete).length;
  }

  get deleteDryRunSummary() {
    if (!this._deleteDryRun) return '';
    const n = this.deleteDryRunCount;
    const skipped = this._deleteDryRun.length - n;
    const text = `${n.toLocaleString()} record${n === 1 ? '' : 's'} will be deleted. This can't be undone from here; deleted records go to the Recycle Bin.`;
    return skipped ? `${text} ${skipped.toLocaleString()} selected record${skipped === 1 ? " is" : "s are"} skipped.` : text;
  }

  get deleteDryRunTruncatedText() {
    const total = this._deleteDryRun?.length ?? 0;
    return total > DRY_RUN_DISPLAY_LINES ? `Showing the first ${DRY_RUN_DISPLAY_LINES} of ${total.toLocaleString()} records. Download the dry run for all of them.` : '';
  }

  get confirmDeleteButtonLabel() {
    const n = this.deleteDryRunCount;
    return n ? `Delete ${n.toLocaleString()} Record${n === 1 ? '' : 's'}` : 'Delete';
  }

  get isConfirmDeleteDisabled() {
    return this.isDeleting || this.isLoadingDryRun || this.deleteDryRunCount === 0;
  }

  handleDownloadDeleteDryRun() {
    const rowNumberByClientId = this.rowNumberByClientId();
    const lines = (this._deleteDryRun ?? []).map((entry) => ({
      row: rowNumberByClientId.get(entry.clientId),
      operation: entry.willDelete ? 'delete' : 'skipped',
      recordId: entry.recordId,
      recordName: entry.recordName,
      note: entry.reason
    }));
    this.downloadCsv(buildDryRunCsv(lines), `${this.objectApiName}_delete_dry_run.csv`);
  }

  handleBackFromDeleteReview() {
    this._uiState = UI_STATE_GRID;
    this._deleteDryRun = undefined;
    this._dryRunError = '';
  }

  async handleConfirmDelete() {
    if (this.isConfirmDeleteDisabled) return;
    await this.deleteSelectedRows();
  }

  async deleteSelectedRows() {
    const entries = this._deleteDryRun ?? [];
    const willDeleteClientIds = new Set(entries.filter((entry) => entry.willDelete).map((entry) => entry.clientId));
    const rowsToDelete = this._rows.filter((row) => willDeleteClientIds.has(row.clientId));
    if (rowsToDelete.length === 0) return;

    const rowNumberByClientId = this.rowNumberByClientId();
    const valuesByClientId = new Map(this._rows.map((row) => [row.clientId, row.values]));

    this.isDeleting = true;
    this.errorMessage = '';
    this._allOrNothingIncomplete = false;
    this._resultsAreDelete = true;
    this._saveResults = entries
      .filter((entry) => !entry.willDelete)
      .map((entry) => ({
        clientId: entry.clientId,
        rowNumber: rowNumberByClientId.get(entry.clientId),
        operation: 'skipped',
        success: false,
        detail: entry.reason,
        recordName: entry.recordName,
        values: valuesByClientId.get(entry.clientId)
      }));
    try {
      for (let i = 0; i < rowsToDelete.length; i += this.batchSize) {
        const batch = rowsToDelete.slice(i, i + this.batchSize);
        const mutation = buildBulkDeleteMutation(this._layoutContext.objectApiName, batch);
        // eslint-disable-next-line no-await-in-loop
        const result = await executeMutation({ query: mutation });
        const batchResults = extractDeleteResults(result, batch);
        this.applyDeleteResults(batchResults, rowNumberByClientId, valuesByClientId);
      }
    } catch (error) {
      this.setError(error);
    } finally {
      this.isDeleting = false;
      this.logSaveResults('Delete records');
      this._deleteDryRun = undefined;
      this._uiState = this._saveResults.length > 0 ? UI_STATE_RESULTS : UI_STATE_GRID;
    }
  }

  applyDeleteResults(results, rowNumberByClientId, valuesByClientId) {
    const succeededClientIds = new Set(results.filter((r) => r.success).map((r) => r.clientId));

    this._rows = this._rows.filter((row) => !succeededClientIds.has(row.clientId));
    this._selectedClientIds = new Set([...this._selectedClientIds].filter((clientId) => !succeededClientIds.has(clientId)));

    this._saveResults = [
      ...this._saveResults,
      ...results.map((result) => ({
        clientId: result.clientId,
        rowNumber: rowNumberByClientId.get(result.clientId),
        operation: 'delete',
        success: result.success,
        detail: result.success ? result.recordId : result.errorMessage,
        recordName: this.getRecordDisplayName(valuesByClientId.get(result.clientId)),
        values: valuesByClientId.get(result.clientId)
      }))
    ];
  }

  // One change log entry per save or delete; rows left unchanged wrote nothing and are left out.
  logSaveResults(action) {
    const items = this._saveResults
      .filter((result) => result.operation !== 'unchanged')
      .map((result) => ({
        name: result.recordName || `Row ${result.rowNumber}`,
        recordId: result.success ? result.detail : null,
        operation: result.operation,
        success: result.success,
        message: result.success ? null : result.detail
      }));
    logChange({
      tool: this.queryMode ? 'Data Export & Query' : 'Create Records',
      action,
      target: this._layoutContext?.objectApiName,
      items
    });
  }

  handleBackToGrid() {
    this._uiState = UI_STATE_GRID;
  }

  handleViewRecord(event) {
    event.preventDefault();
    navigateToRecord(this, event.currentTarget.dataset.recordId, 'view');
  }

  handleDone() {
    const createdRecordIds = this._saveResults
      .filter((result) => result.success && result.operation === 'create')
      .map((result) => result.detail);
    const updatedRecordIds = this._saveResults
      .filter((result) => result.success && result.operation === 'update')
      .map((result) => result.detail);
    const deletedRecordIds = this._saveResults
      .filter((result) => result.success && result.operation === 'delete')
      .map((result) => result.detail);
    this.dispatchEvent(new CustomEvent('done', { detail: { createdRecordIds, updatedRecordIds, deletedRecordIds } }));
  }
}
