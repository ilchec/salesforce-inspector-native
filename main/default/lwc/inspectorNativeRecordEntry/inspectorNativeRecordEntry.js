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
  buildAllFieldsColumnGroups,
  buildBulkDeleteMutation,
  buildChangePlan,
  buildColumnGroups,
  buildCurrentValuesQuery,
  buildDryRunCsv,
  buildDryRunReview,
  buildDryRunTable,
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
  groupRowErrors,
  isValidObjectApiName,
  resolveRecordTypeSelection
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
const UI_STATE_COLUMN_PICKER = 'columnPicker';
const UI_STATE_SAVE_OPTIONS = 'saveOptions';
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
const SUCCESS_STATUS_LABEL_BY_OPERATION = { create: 'Created', update: 'Updated', delete: 'Deleted', unchanged: 'Unchanged' };
// Records whose current values are read per dry-run request.
const DRY_RUN_RECORDS_PER_QUERY = 200;
// Change lines drawn in the dry run; the CSV download has all of them.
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

  /** Optional record type applied to every row in this batch. @type {string} */
  @api recordTypeId;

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
  @api showAllFields = false;

  /**
   * Skips the layout picker and shows only fields the object itself requires
   * (e.g. ?c__requiredFieldsOnly=true). Takes priority over layoutDeveloperName but not
   * recordTypeId or showAllFields. @type {boolean}
   */
  @api requiredFieldsOnly = false;

  /**
   * Skips the layout picker and uses the default layout (recordTypeId null). Takes priority over
   * layoutDeveloperName but not recordTypeId, showAllFields or requiredFieldsOnly. @type {boolean}
   */
  @api useDefaultLayout = false;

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
  // The dry run shown before a save (_dryRun: { entries, summary }) or a delete (_deleteDryRun),
  // and what it was computed from, so toggling "clear blank cells" doesn't re-read the org.
  _dryRun;
  _dryRunInputs;
  _dryRunError = '';
  _clearBlankCells = false;
  _showFineRows = false;
  _deleteDryRun;
  _resultsAreDelete = false;
  _validationErrors = [];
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
  _hiddenColumnApiNames = new Set();
  _viewMode = VIEW_MODE_FIELD;
  _isEditMode = false;
  _pageIndex = 0;
  _selectedClientIds = new Set();

  connectedCallback() {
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

  // visible* getters hide columns from view only; validation and save read _flatColumns.
  get columnGroups() {
    return filterVisibleColumnGroups(this._columnGroups, this._hiddenColumnApiNames);
  }

  get visibleFlatColumns() {
    return flattenColumnGroups(this.columnGroups);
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
    this._validationErrors = [];
    // Selection is only used in Edit mode, so it is cleared too.
    this._selectedClientIds = new Set();
  }

  // Query mode adds a row-selection column for bulk delete.
  get columnCountWithAction() {
    return this.visibleFlatColumns.length + (this.queryMode ? 2 : 1);
  }

  get hasNoRows() {
    return this._rows.length === 0;
  }

  get ignoreLayoutRequired() {
    return this._ignoreLayoutRequired;
  }

  handleIgnoreLayoutRequiredChange(event) {
    this._ignoreLayoutRequired = event.target.checked;
    this._validationErrors = [];
  }

  get isColumnPickerState() {
    return this._uiState === UI_STATE_COLUMN_PICKER;
  }

  // Required columns can't be hidden: their input would disappear but the requirement wouldn't,
  // and reportValidity() only checks rendered fields.
  get columnVisibilityOptions() {
    return this._flatColumns
      .filter((column) => !this.effectiveRequired(column))
      .map((column) => ({ label: column.label, value: column.apiName }));
  }

  get visibleColumnApiNames() {
    return this.columnVisibilityOptions.map((option) => option.value).filter((apiName) => !this._hiddenColumnApiNames.has(apiName));
  }

  get hasHiddenColumns() {
    return this._hiddenColumnApiNames.size > 0;
  }

  handleOpenColumnPicker() {
    this._uiState = UI_STATE_COLUMN_PICKER;
  }

  handleColumnPickerDone() {
    this._uiState = UI_STATE_GRID;
  }

  // Only hideable (non-required) columns can be added to _hiddenColumnApiNames.
  handleColumnVisibilityChange(event) {
    const visible = new Set(event.detail.value);
    const hideableApiNames = this.columnVisibilityOptions.map((option) => option.value);
    this._hiddenColumnApiNames = new Set(hideableApiNames.filter((apiName) => !visible.has(apiName)));
  }

  handleShowAllColumns() {
    this._hiddenColumnApiNames = new Set();
  }

  get pageCount() {
    return Math.max(1, Math.ceil(this._rows.length / PAGE_SIZE));
  }

  get currentPageIndex() {
    return Math.min(this._pageIndex, this.pageCount - 1);
  }

  get showPager() {
    return this._rows.length > PAGE_SIZE;
  }

  get pageSummary() {
    const start = this.currentPageIndex * PAGE_SIZE;
    const end = Math.min(start + PAGE_SIZE, this._rows.length);
    return `Rows ${(start + 1).toLocaleString()}-${end.toLocaleString()} of ${this._rows.length.toLocaleString()}`;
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
    const visibleApiNames = new Set(this.visibleFlatColumns.map((column) => column.apiName));
    const start = this.currentPageIndex * PAGE_SIZE;
    return this._rows.slice(start, start + PAGE_SIZE).map((row) => ({
      clientId: row.clientId,
      errorRowKey: `${row.clientId}-error`,
      errorMessage: row.errorMessage,
      selected: this._selectedClientIds.has(row.clientId),
      cells: this._flatColumns
        .filter((column) => visibleApiNames.has(column.apiName))
        .map((column) => ({
          ...column,
          required: this.effectiveRequired(column),
          editable: this.effectiveEditable(column),
          notEditable: !this.effectiveEditable(column),
          value: row.values[column.apiName] ?? null,
          rawValue: String(row.values[column.apiName] ?? '')
        }))
    }));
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

  get isSaveOptionsState() {
    return this._uiState === UI_STATE_SAVE_OPTIONS;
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

  get saveButtonLabel() {
    return this.touchedRowCount ? `Save (${this.touchedRowCount})` : 'Save';
  }

  get isSaveDisabled() {
    return this.isSaving || this.isDeleting || this.touchedRowCount === 0;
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
    return count ? `Save ${count} Record${count === 1 ? '' : 's'}` : 'Save';
  }

  get validationErrors() {
    return this._validationErrors;
  }

  get saveModeOptions() {
    return [
      {
        value: SAVE_MODE_SOFT,
        label: 'Partial success',
        description: 'Save the rows that pass. Any row that fails stays in the grid with its error so you can fix and retry it.',
        iconName: 'utility:success',
        cardClass: this.saveModeCardClass(SAVE_MODE_SOFT)
      },
      {
        value: SAVE_MODE_ALL_OR_NOTHING,
        label: 'All or nothing',
        description: 'Validate everything first. If a row still fails to save, stop immediately and report exactly what was already committed.',
        iconName: 'utility:lock',
        cardClass: this.saveModeCardClass(SAVE_MODE_ALL_OR_NOTHING)
      }
    ];
  }

  saveModeCardClass(value) {
    return `save-mode-card${this._saveMode === value ? ' save-mode-card_selected' : ''}`;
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

  get dryRunSummaryItems() {
    const summary = this._dryRun?.summary;
    if (!summary) return [];
    const plural = (n, one, many) => `${n.toLocaleString()} ${n === 1 ? one : many}`;
    const items = [];
    if (summary.creates) items.push({ key: 'create', text: `${plural(summary.creates, 'new record', 'new records')} will be created`, className: '' });
    if (summary.updates) {
      items.push({ key: 'update', text: `${plural(summary.updates, 'record', 'records')} will be updated, ${plural(summary.changedFields, 'field', 'fields')} in all`, className: '' });
    }
    if (!summary.creates && !summary.updates) items.push({ key: 'nothing', text: 'Nothing will be saved.', className: '' });
    if (summary.unchanged) {
      items.push({ key: 'unchanged', text: `${plural(summary.unchanged, 'row already matches its record', 'rows already match their records')} and won't be saved`, className: '' });
    }
    if (summary.skipped) {
      items.push({ key: 'skipped', text: `${plural(summary.skipped, "row can't", "rows can't")} be saved (see below)`, className: 'slds-text-color_error' });
    }
    return items;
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

  // The review list: rows needing attention (problems first, always shown) and rows that look fine
  // (collapsed until "Show"). Each is capped for display; the CSV download has everything.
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

  // One table for the review: rows needing attention first, then (when shown) rows that look fine.
  get reviewTable() {
    const { attention, fine } = this.dryRunReview;
    const shownAttention = attention.slice(0, DRY_RUN_DISPLAY_LINES);
    const shownFine = this._showFineRows ? fine.slice(0, DRY_RUN_DISPLAY_LINES) : [];
    const table = buildDryRunTable({ entries: [...shownAttention, ...shownFine], columns: this._flatColumns });
    const rows = table.rows.map((row) => this.formatReviewRow(row));
    return { columns: table.columns, attentionRows: rows.slice(0, shownAttention.length), fineRows: rows.slice(shownAttention.length) };
  }

  get hasReviewRows() {
    return this.hasAttentionEntries || this.hasFineEntries;
  }

  get reviewColspan() {
    return 4 + this.reviewTable.columns.length;
  }

  get hasAttentionEntries() {
    return this.dryRunReview.attention.length > 0;
  }

  get attentionHeading() {
    const n = this.dryRunReview.attention.length;
    return `Needs attention: ${n.toLocaleString()} row${n === 1 ? '' : 's'}`;
  }

  get hasFineEntries() {
    return this.dryRunReview.fine.length > 0;
  }

  get fineHeading() {
    const n = this.dryRunReview.fine.length;
    return `Looks fine: ${n.toLocaleString()} row${n === 1 ? '' : 's'}`;
  }

  get showFineRows() {
    return this._showFineRows;
  }

  get fineToggleLabel() {
    return this._showFineRows ? 'Hide' : 'Show';
  }

  get fineToggleIcon() {
    return this._showFineRows ? 'utility:chevrondown' : 'utility:chevronright';
  }

  handleToggleFineRows() {
    this._showFineRows = !this._showFineRows;
  }

  get dryRunTruncatedText() {
    const { attention, fine } = this.dryRunReview;
    const longest = Math.max(attention.length, this._showFineRows ? fine.length : 0);
    return longest > DRY_RUN_DISPLAY_LINES ? `Each list shows its first ${DRY_RUN_DISPLAY_LINES} rows. Download the dry run CSV for all of them.` : '';
  }

  formatReviewRow(row) {
    const actionLabel = { create: 'New', update: 'Update', unchanged: 'No changes', skipped: "Can't be saved" }[row.operation];
    const values = this._rows.find((r) => r.clientId === row.clientId)?.values;
    const recordLabel = row.recordName || (row.operation === 'create' ? this.getRecordDisplayName(values) : '') || row.recordId || '';
    return {
      key: row.clientId,
      rowNumber: row.rowNumber,
      actionLabel,
      recordLabel,
      issues: row.issues.map((text, index) => ({ key: index, text })),
      cells: row.cells.map((cell) => {
        let cellClass = 'dry-run-value';
        if (cell.problem) cellClass += ' dry-run-cell_problem';
        else if (!cell.written) cellClass += ' dry-run-cell_unwritten';
        let newText = '';
        if (cell.written) newText = cell.invalid ? `${cell.newValue} (not imported)` : cell.newValue ?? '(blank)';
        return { key: cell.apiName, hasOld: cell.oldValue !== null, oldValue: cell.oldValue, newText, cellClass };
      })
    };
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
  }

  toggleMatchField(apiName) {
    this._matchFieldApiNames = this._matchFieldApiNames.includes(apiName)
      ? this._matchFieldApiNames.filter((f) => f !== apiName)
      : [...this._matchFieldApiNames, apiName];
  }

  handleSaveModeCardClick(event) {
    this._saveMode = event.currentTarget.dataset.value;
  }

  handleApplyMapping() {
    const mappingDialog = this.template.querySelector('c-inspector-native-mapping');
    const mapping = mappingDialog.getMapping();
    const rowsToAdd = this._csvRows.slice(0, this.maxRows).map((csvRow) => this.buildRowFromCsv(csvRow, mapping));

    this._rows = rowsToAdd;
    this._uiState = UI_STATE_GRID;
    if (rowsToAdd.length < this._csvRows.length) {
      showToast(this, 'Row limit reached', `Only the first ${rowsToAdd.length} row(s) were imported`, 'warning');
    }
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
    this._validationErrors = [];
  }

  handleCancel() {
    this.dispatchEvent(new CustomEvent('cancel'));
  }

  collectFieldViewErrors() {
    const fieldElements = this.template.querySelectorAll('c-inspector-native-form-field');
    const errors = [];
    fieldElements.forEach((fieldEl) => {
      const clientId = Number(fieldEl.dataset.rowId);
      const row = this._rows.find((r) => r.clientId === clientId);
      if (!row?.touched) return;
      if (fieldEl.reportValidity()) return;
      const value = row.values[fieldEl.field.apiName];
      const isBlank = value === null || value === undefined || value === '';
      errors.push({
        rowNumber: this._rows.indexOf(row) + 1,
        clientId,
        apiName: fieldEl.field.apiName,
        label: fieldEl.field.label,
        message: fieldEl.getValidationMessage() || (isBlank ? 'Complete this field.' : 'Enter a valid value.')
      });
    });
    return groupRowErrors(errors);
  }

  // Table View has no inputs to validate natively, so this only checks required, visible, editable
  // columns left blank on touched rows.
  collectTableViewErrors() {
    const visibleApiNames = new Set(this.visibleFlatColumns.map((column) => column.apiName));
    const errors = [];
    this._rows.forEach((row, index) => {
      if (!row.touched) return;
      this._flatColumns
        .filter((column) => column.editable && visibleApiNames.has(column.apiName) && this.effectiveRequired(column))
        .forEach((column) => {
          const value = row.values[column.apiName];
          if (value !== null && value !== undefined && value !== '') return;
          errors.push({ rowNumber: index + 1, clientId: row.clientId, apiName: column.apiName, label: column.label, message: 'Complete this field.' });
        });
    });
    return groupRowErrors(errors);
  }

  /**
   * Validates touched rows and lists the problems ("Row N: Label - message") in a red box above the
   * grid, scrolled into view.
   */
  reportValidity() {
    const errors = this.isTableView ? this.collectTableViewErrors() : this.collectFieldViewErrors();
    this._validationErrors = errors;
    if (errors.length) {
      // eslint-disable-next-line @lwc/lwc/no-async-operation
      Promise.resolve().then(() => this.template.querySelector('[data-id="validation-errors"]')?.focusBox());
    }
    return errors.length === 0;
  }

  handleSaveClick() {
    if (this.touchedRowCount === 0 || !this.reportValidity()) return;
    this._uiState = UI_STATE_SAVE_OPTIONS;
    this.loadDryRun();
  }

  /**
   * The dry run before a save: finds each row's record (by Id or match fields), reads the current
   * values of the fields the rows would change, and works out what each row would do
   * (buildChangePlan). Nothing is written. Save is disabled until it has loaded.
   */
  async loadDryRun() {
    if (this.isLoadingDryRun) return;
    this.isLoadingDryRun = true;
    this._dryRun = undefined;
    this._dryRunInputs = undefined;
    this._dryRunError = '';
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
      this._dryRunError = `The dry run couldn't check the existing records, so nothing can be saved yet: ${error?.body?.message ?? error?.message ?? 'Unknown error'}`;
    } finally {
      this.isLoadingDryRun = false;
    }
  }

  rebuildDryRun() {
    if (!this._dryRunInputs) return;
    const clientIds = new Set(this._dryRunInputs.clientIds);
    this._dryRun = buildChangePlan({
      rows: this._rows.filter((row) => clientIds.has(row.clientId)),
      columns: this._flatColumns,
      matchedIdByClientId: this._dryRunInputs.matchedIdByClientId,
      matchCountByClientId: this._dryRunInputs.matchCountByClientId,
      currentValuesById: this._dryRunInputs.currentValuesById,
      clearBlanks: this._clearBlankCells,
      nameFieldApiName: this.nameFieldApiName
    });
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

  handleBackFromSaveOptions() {
    this._uiState = UI_STATE_GRID;
    this._showFineRows = false;
    this._dryRun = undefined;
    this._dryRunInputs = undefined;
    this._dryRunError = '';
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
      this._dryRun = undefined;
      this._dryRunInputs = undefined;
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
