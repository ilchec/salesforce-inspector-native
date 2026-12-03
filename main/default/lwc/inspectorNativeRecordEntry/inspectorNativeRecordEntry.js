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
  buildColumnGroups,
  buildMatchQuery,
  buildRecordTypeQuery,
  buildRequiredFieldsColumnGroups,
  buildUpsertMutation,
  extractDeleteResults,
  extractMatchedIds,
  extractRecordTypes,
  extractSaveResults,
  filterVisibleColumnGroups,
  flattenColumnGroups,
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
import LightningConfirm from 'lightning/confirm';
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
const SAVE_MODE_SOFT = 'soft';
const SAVE_MODE_ALL_OR_NOTHING = 'allOrNothing';
const NON_MATCHABLE_FIELD_TYPES = new Set(['textarea', 'multipicklist']);
const DEFAULT_LAYOUT_OPTION_VALUE = '__DEFAULT_LAYOUT__';
const ALL_FIELDS_OPTION_VALUE = '__ALL_FIELDS__';
const REQUIRED_ONLY_OPTION_VALUE = '__REQUIRED_ONLY__';
const CSV_PREVIEW_ROW_COUNT = 3;
const VIEW_MODE_FIELD = 'field';
const VIEW_MODE_TABLE = 'table';
const SUCCESS_STATUS_LABEL_BY_OPERATION = { create: 'Created', update: 'Updated', delete: 'Deleted' };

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
  isLoadingMatchPreview = false;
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
  _matchPreview;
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
      existingRecordId: record.Id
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
    return { clientId, values: { ...this._defaultValues }, touched: false, errorMessage: '' };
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
      .map((row) => ({ ...row, values: { ...row.originalValues }, touched: false, errorMessage: '' }));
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

  // Save waits for the match preview: both use the query bridge's single slot.
  get isConfirmSaveDisabled() {
    return this.isSaving || this.isLoadingMatchPreview;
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

  get matchPreview() {
    return this._matchPreview;
  }

  get saveResults() {
    return this._saveResults.map((result) => ({
      ...result,
      statusLabel: result.success ? SUCCESS_STATUS_LABEL_BY_OPERATION[result.operation] : 'Failed',
      statusClass: result.success ? 'slds-text-color_success' : 'slds-text-color_error'
    }));
  }

  // The results screen shows either a save or a delete; _saveResults is reset before each.
  get resultsHeading() {
    return this._saveResults.length && this._saveResults.every((result) => result.operation === 'delete') ? 'Delete results' : 'Save results';
  }

  get allOrNothingIncomplete() {
    return this._allOrNothingIncomplete;
  }

  get createdBeforeStopCount() {
    return this._saveResults.filter((result) => result.success).length;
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
    return { ...row, touched: true, values };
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
      return { ...row, touched: true, errorMessage: '', values: { ...row.values, [apiName]: value } };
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
      const rowNumber = this._rows.indexOf(row) + 1;
      errors.push({
        key: `${clientId}-${fieldEl.field.apiName}`,
        message: `Row ${rowNumber}: ${fieldEl.field.label} — ${fieldEl.getValidationMessage() || 'Enter a valid value.'}`
      });
    });
    return errors;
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
          errors.push({
            key: `${row.clientId}-${column.apiName}`,
            message: `Row ${index + 1}: ${column.label} — Complete this field.`
          });
        });
    });
    return errors;
  }

  /**
   * Validates touched rows and builds a "Row N: Label - message" summary shown next to Save, plus
   * a sticky toast with the same text.
   */
  reportValidity() {
    const errors = this.isTableView ? this.collectTableViewErrors() : this.collectFieldViewErrors();
    this._validationErrors = errors;
    if (errors.length) {
      showToast(
        this,
        'Fix the highlighted fields before saving',
        errors.map((err) => err.message).join('\n'),
        'error',
        'sticky'
      );
    }
    return errors.length === 0;
  }

  handleSaveClick() {
    if (this.touchedRowCount === 0 || !this.reportValidity()) return;
    this._uiState = UI_STATE_SAVE_OPTIONS;
    this._matchPreview = undefined;
    if (this._matchFieldApiNames.length) {
      this.loadMatchPreview();
    }
  }

  // Resolves matches for every touched row so Save Options can show "N will create, M will
  // update". If it fails, saving still works. A second call while one runs does nothing: both would
  // need the query bridge's single slot.
  async loadMatchPreview() {
    if (this.isLoadingMatchPreview) return;
    this.isLoadingMatchPreview = true;
    try {
      const touchedRows = this._rows.filter((row) => row.touched);
      let willUpdate = 0;
      for (let i = 0; i < touchedRows.length; i += this.batchSize) {
        const batch = touchedRows.slice(i, i + this.batchSize);
        // eslint-disable-next-line no-await-in-loop
        const matchedIdByClientId = await this.resolveMatches(batch);
        willUpdate += matchedIdByClientId.size;
      }
      this._matchPreview = { willCreate: touchedRows.length - willUpdate, willUpdate };
    } catch (error) {
      this._matchPreview = undefined;
    } finally {
      this.isLoadingMatchPreview = false;
    }
  }

  handleBackFromSaveOptions() {
    this._uiState = UI_STATE_GRID;
  }

  async handleConfirmSave() {
    const rowsToSave = this._rows.filter((row) => row.touched);
    if (rowsToSave.length === 0) return;

    const rowNumberByClientId = new Map(this._rows.map((row, index) => [row.clientId, index + 1]));
    const valuesByClientId = new Map(rowsToSave.map((row) => [row.clientId, row.values]));

    this.isSaving = true;
    this.errorMessage = '';
    this._allOrNothingIncomplete = false;
    this._saveResults = [];
    try {
      await this.saveRowsInBatches(rowsToSave, rowNumberByClientId, valuesByClientId);
    } catch (error) {
      this.setError(error);
    } finally {
      this.isSaving = false;
      // Results show whatever was attempted, including batches saved before an error.
      if (this._saveResults.length > 0) {
        this._uiState = UI_STATE_RESULTS;
      }
    }
  }

  async saveRowsInBatches(rowsToSave, rowNumberByClientId, valuesByClientId) {
    for (let i = 0; i < rowsToSave.length; i += this.batchSize) {
      const batch = rowsToSave.slice(i, i + this.batchSize);
      // eslint-disable-next-line no-await-in-loop
      const matchedIdByClientId = await this.resolveMatches(batch);
      const mutation = buildUpsertMutation(this._layoutContext.objectApiName, this._flatColumns, batch, matchedIdByClientId);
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
  async resolveMatches(batch) {
    const matchedIdByClientId = new Map(
      batch.filter((row) => row.existingRecordId).map((row) => [row.clientId, row.existingRecordId])
    );
    const rowsNeedingLookup = batch.filter((row) => !row.existingRecordId);
    if (this._matchFieldApiNames.length && rowsNeedingLookup.length) {
      const query = buildMatchQuery(this._layoutContext.objectApiName, this._matchFieldApiNames, this._flatColumns, rowsNeedingLookup);
      if (query) {
        const data = await this.runGraphqlQuery(query);
        const lookedUpIds = extractMatchedIds({ data }, this._layoutContext.objectApiName, this._matchFieldApiNames, rowsNeedingLookup);
        lookedUpIds.forEach((id, clientId) => matchedIdByClientId.set(clientId, id));
      }
    }
    return matchedIdByClientId;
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

  // Deletes the selected records after a confirmation dialog.
  async handleDeleteSelectedClick() {
    if (this.isDeleteSelectedDisabled) return;
    const count = this.selectedRowCount;
    const confirmed = await LightningConfirm.open({
      label: 'Delete Records',
      message: `Delete ${count} record${count === 1 ? '' : 's'}? This can't be undone.`,
      variant: 'headerless'
    });
    if (!confirmed) return;
    await this.deleteSelectedRows();
  }

  async deleteSelectedRows() {
    const rowsToDelete = this._rows.filter((row) => this._selectedClientIds.has(row.clientId) && row.existingRecordId);
    if (rowsToDelete.length === 0) return;

    const rowNumberByClientId = new Map(this._rows.map((row, index) => [row.clientId, index + 1]));
    const valuesByClientId = new Map(rowsToDelete.map((row) => [row.clientId, row.values]));

    this.isDeleting = true;
    this.errorMessage = '';
    this._allOrNothingIncomplete = false;
    this._saveResults = [];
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
      if (this._saveResults.length > 0) {
        this._uiState = UI_STATE_RESULTS;
      }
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
