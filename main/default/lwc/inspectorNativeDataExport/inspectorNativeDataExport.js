import describeFields from '@salesforce/apex/InspectorNativeSoqlRunner.describeFields';
import runQuery from '@salesforce/apex/InspectorNativeSoqlRunner.runQuery';
import getQueryableObjects from '@salesforce/apex/InspectorNativeObjectPicker.getQueryableObjects';
import { buildRowsCsv } from 'c/inspectorNativeCsvUtils';
import { showToast } from 'c/inspectorNativeSharedUtils';
import {
  addToHistory,
  aggregateOptionsForField,
  applyDisplayLimit,
  applySuggestion,
  buildKeysetPageQuery,
  buildSoqlFromModel,
  buildSuggestions,
  BUILDER_OPERATORS,
  canPageById,
  getCompletionContext,
  getQueryLimit,
  isAggregateQuery,
  orderColumns,
  parseSoql
} from 'c/inspectorNativeSoqlUtils';
import { LightningElement, wire } from 'lwc';

const DISPLAY_ROWS = 10000;
const EXPORT_PAGE_SIZE = 2000;
const EXPORT_ROW_CAP = 50000;
const MAX_SUGGESTIONS = 60;
const HISTORY_KEY = 'inspectorNative.soqlHistory';
const NULL_OPERATORS = new Set(['IS NULL', 'IS NOT NULL']);

let conditionSequence = 0;

function errorMessage(error) {
  return error?.body?.message ?? error?.message ?? 'Unknown error';
}

/**
 * Data Export tab: query and export records, two ways.
 *
 * - SOQL Query: a SOQL editor with suggestions as you type, like Salesforce Inspector's - objects
 *   after FROM, fields of the FROM object (following relationships, e.g. Account.Owner.Name),
 *   functions and keywords per clause, and picklist values, date literals and booleans after a
 *   comparison operator. Tab or Enter accepts, Ctrl+Space shows, Ctrl/Cmd+Enter runs. Recent
 *   queries are kept in the browser.
 * - Query Builder: point and click - object, fields with an optional function each (COUNT,
 *   COUNT_DISTINCT, SUM, AVG, MIN, MAX or Group by), filters, sort and limit, with a live SOQL
 *   preview that can be opened in the editor.
 *
 * Both run through InspectorNativeSoqlRunner (user mode). Record results open in the same editable
 * grid Create Records uses (inspectorNativeRecordEntry in query mode): up to 10,000 rows, loaded by
 * Id in pages of 2,000 and shown 100 per page; aggregate results show as a read-only table;
 * COUNT() shows the number. "Export all rows" pages through the whole result by Id (up to 50,000
 * rows) and downloads a CSV.
 * Parsing, suggestions and SOQL generation live in inspectorNativeSoqlUtils.
 * @alias InspectorNativeDataExport
 * @extends LightningElement
 * @hideconstructor
 */
export default class InspectorNativeDataExport extends LightningElement {
  activeTab = 'soql';
  errorText;
  isRunning = false;
  isExporting = false;
  exportStatus;
  loadStatus;

  // SOQL editor
  queryText = '';
  suggestions = [];
  highlightedIndex = 0;
  suggestionsOpen = false;
  suggestionHint;
  history = [];

  // Query Builder
  builderObject;
  fieldSearch = '';
  selectedFields = [];
  countRecords = false;
  conditions = [];
  conditionLogic = 'AND';
  orderField = '';
  orderDirection = 'ASC';
  orderNulls = '';
  builderLimit = '';

  // Results
  resultMode; // records | aggregate | count | empty
  resultObjectApiName;
  resultColumns = [];
  resultRecords = [];
  resultTotal;
  resultHasMore = false;
  lastQuery;
  showGrid = false;

  _objects = [];
  _describeCache = new Map();
  _pendingDescribes = new Set();
  _failedDescribes = new Set();
  _navigatedSuggestions = false;

  connectedCallback() {
    try {
      this.history = JSON.parse(window.localStorage.getItem(HISTORY_KEY) || '[]');
    } catch {
      this.history = [];
    }
  }

  // The editor is a native <textarea> (suggestions need its caret position), so its text is set
  // here, e.g. after "Edit as SOQL", picking a recent query, or switching back to the tab.
  renderedCallback() {
    const editor = this.editor;
    if (editor && editor.value !== this.queryText) editor.value = this.queryText;
  }

  @wire(getQueryableObjects)
  wiredObjects({ data, error }) {
    if (data) {
      this._objects = data;
    } else if (error) {
      this.errorText = `Could not load the object list: ${errorMessage(error)}`;
    }
  }

  // -------------------------------------------------------------------------------------------
  // Describes (shared by the editor's suggestions and the builder)
  // -------------------------------------------------------------------------------------------

  ensureDescribed(objectApiName) {
    const key = String(objectApiName || '').toLowerCase();
    if (!key || this._describeCache.has(key) || this._pendingDescribes.has(key) || this._failedDescribes.has(key)) return;
    this._pendingDescribes.add(key);
    describeFields({ objectApiName })
      .then((fields) => {
        this._describeCache.set(key, fields);
        this._describeCache = new Map(this._describeCache);
        if (this.suggestionsOpen) this.refreshSuggestions();
      })
      .catch(() => {
        this._failedDescribes.add(key);
        if (this.suggestionsOpen) this.refreshSuggestions();
      })
      .finally(() => {
        this._pendingDescribes.delete(key);
      });
  }

  fieldsOf(objectApiName) {
    return this._describeCache.get(String(objectApiName || '').toLowerCase());
  }

  // -------------------------------------------------------------------------------------------
  // SOQL editor
  // -------------------------------------------------------------------------------------------

  get editor() {
    return this.template.querySelector('textarea.soql-editor');
  }

  get historyOptions() {
    return this.history.map((query) => ({ label: query.length > 110 ? `${query.slice(0, 110)}…` : query, value: query }));
  }

  get hasHistory() {
    return this.history.length > 0;
  }

  get isRunDisabled() {
    return this.isRunning || !this.queryText.trim();
  }

  get showSuggestionList() {
    return this.suggestionsOpen && this.suggestions.length > 0;
  }

  get suggestionItems() {
    return this.suggestions.map((item, index) => ({
      ...item,
      key: `${item.kind}:${item.value}:${index}`,
      index,
      domId: `suggestion-${index}`,
      className: `suggestion suggestion_${item.kind}${index === this.highlightedIndex ? ' suggestion_active' : ''}`,
      ariaSelected: index === this.highlightedIndex ? 'true' : 'false'
    }));
  }

  get activeDescendant() {
    return this.showSuggestionList ? `suggestion-${this.highlightedIndex}` : undefined;
  }

  refreshSuggestions() {
    const editor = this.editor;
    if (!editor) return;
    const context = getCompletionContext(editor.value, editor.selectionStart);
    if (context.objectApiName) this.ensureDescribed(context.objectApiName);
    const { items, missing } = buildSuggestions(context, { objects: this._objects, describeCache: this._describeCache });
    if (missing) this.ensureDescribed(missing);
    this._context = context;
    this.suggestions = items.slice(0, MAX_SUGGESTIONS);
    this.highlightedIndex = 0;
    this._navigatedSuggestions = false;
    const loading = missing && !this._failedDescribes.has(missing.toLowerCase());
    this.suggestionHint = loading ? `Loading fields of ${missing}…` : undefined;
  }

  handleEditorInput(event) {
    this.queryText = event.target.value;
    this.suggestionsOpen = true;
    this.refreshSuggestions();
  }

  handleEditorClick() {
    this.suggestionsOpen = true;
    this.refreshSuggestions();
  }

  handleEditorKeyUp(event) {
    if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) this.refreshSuggestions();
  }

  handleEditorBlur() {
    // Delay so a click on a suggestion lands first.
    // eslint-disable-next-line @lwc/lwc/no-async-operation
    setTimeout(() => {
      this.suggestionsOpen = false;
    }, 150);
  }

  handleEditorKeyDown(event) {
    if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
      event.preventDefault();
      this.handleRunSoql();
      return;
    }
    if (event.ctrlKey && event.key === ' ') {
      event.preventDefault();
      this.suggestionsOpen = true;
      this.refreshSuggestions();
      return;
    }
    if (!this.showSuggestionList) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const step = event.key === 'ArrowDown' ? 1 : -1;
      this.highlightedIndex = (this.highlightedIndex + step + this.suggestions.length) % this.suggestions.length;
      this._navigatedSuggestions = true;
      this.template.querySelector(`[data-index="${this.highlightedIndex}"]`)?.scrollIntoView?.({ block: 'nearest' });
    } else if (event.key === 'Tab' || (event.key === 'Enter' && this._navigatedSuggestions)) {
      event.preventDefault();
      this.acceptSuggestion(this.suggestions[this.highlightedIndex]);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      this.suggestionsOpen = false;
    }
  }

  handleSuggestionMouseDown(event) {
    event.preventDefault();
    this.acceptSuggestion(this.suggestions[Number(event.currentTarget.dataset.index)]);
  }

  acceptSuggestion(item) {
    const editor = this.editor;
    if (!item || !editor || !this._context) return;
    const { text, cursor } = applySuggestion(editor.value, this._context, item);
    editor.value = text;
    this.queryText = text;
    editor.focus();
    editor.setSelectionRange(cursor, cursor);
    this.suggestionsOpen = true;
    this.refreshSuggestions();
  }

  handleHistorySelect(event) {
    this.queryText = event.detail.value;
  }

  handleClearHistory() {
    this.history = [];
    window.localStorage.removeItem(HISTORY_KEY);
  }

  handleRunSoql() {
    if (this.isRunDisabled) return;
    this.suggestionsOpen = false;
    this.history = addToHistory(this.history, this.queryText);
    try {
      window.localStorage.setItem(HISTORY_KEY, JSON.stringify(this.history));
    } catch {
      // Storage full or blocked - history is a convenience only.
    }
    this.runAndShow(this.queryText.trim());
  }

  // -------------------------------------------------------------------------------------------
  // Query Builder
  // -------------------------------------------------------------------------------------------

  get objectOptions() {
    return this._objects.map((object) => ({ label: `${object.label} (${object.apiName})`, value: object.apiName }));
  }

  get builderFieldList() {
    return this.fieldsOf(this.builderObject);
  }

  get isBuilderLoading() {
    return Boolean(this.builderObject) && !this.builderFieldList && !this._failedDescribes.has(this.builderObject.toLowerCase());
  }

  get hasBuilderFields() {
    return Boolean(this.builderFieldList);
  }

  get builderFieldsByName() {
    return new Map((this.builderFieldList || []).map((field) => [field.name.toLowerCase(), field]));
  }

  get availableFieldItems() {
    const search = this.fieldSearch.trim().toLowerCase();
    const selected = new Set(this.selectedFields.map((field) => field.name));
    return (this.builderFieldList || [])
      .filter((field) => !search || field.name.toLowerCase().includes(search) || field.label.toLowerCase().includes(search))
      .sort((a, b) => a.label.localeCompare(b.label))
      .map((field) => ({
        ...field,
        isSelected: selected.has(field.name),
        typeText: field.type.toLowerCase(),
        title: `${field.label} (${field.name}) - ${field.type.toLowerCase()}`
      }));
  }

  get selectedFieldRows() {
    const byName = this.builderFieldsByName;
    return this.selectedFields.map((selection) => {
      const field = byName.get(selection.name.toLowerCase());
      return {
        ...selection,
        label: field?.label ?? selection.name,
        aggregateOptions: aggregateOptionsForField(field),
        aggregateValue: selection.aggregate || ''
      };
    });
  }

  get hasSelectedFields() {
    return this.selectedFields.length > 0;
  }

  get selectedFieldCountText() {
    return `${this.selectedFields.length} selected`;
  }

  get filterFieldOptions() {
    return (this.builderFieldList || [])
      .filter((field) => field.filterable)
      .sort((a, b) => a.label.localeCompare(b.label))
      .map((field) => ({ label: `${field.label} (${field.name})`, value: field.name }));
  }

  get sortFieldOptions() {
    const options = (this.builderFieldList || [])
      .filter((field) => field.sortable)
      .sort((a, b) => a.label.localeCompare(b.label))
      .map((field) => ({ label: `${field.label} (${field.name})`, value: field.name }));
    // Aggregate aliases can be sorted on too.
    this.selectedFields
      .filter((field) => field.aggregate && field.aggregate !== 'GROUP')
      .forEach((field) => {
        const expression = `${field.aggregate}(${field.name})`;
        options.unshift({ label: expression, value: expression });
      });
    return [{ label: '— none —', value: '' }, ...options];
  }

  get operatorOptions() {
    return BUILDER_OPERATORS;
  }

  get conditionRows() {
    return this.conditions.map((condition) => ({ ...condition, needsValue: !NULL_OPERATORS.has(condition.operator) }));
  }

  get hasConditions() {
    return this.conditions.length > 0;
  }

  get hasManyConditions() {
    return this.conditions.length > 1;
  }

  get logicOptions() {
    return [
      { label: 'All (AND)', value: 'AND' },
      { label: 'Any (OR)', value: 'OR' }
    ];
  }

  get directionOptions() {
    return [
      { label: 'Ascending', value: 'ASC' },
      { label: 'Descending', value: 'DESC' }
    ];
  }

  get nullsOptions() {
    return [
      { label: 'Default', value: '' },
      { label: 'Nulls first', value: 'FIRST' },
      { label: 'Nulls last', value: 'LAST' }
    ];
  }

  get builtQuery() {
    return buildSoqlFromModel(
      {
        objectApiName: this.builderObject,
        fields: this.selectedFields,
        countRecords: this.countRecords,
        conditions: this.conditions,
        conditionLogic: this.conditionLogic,
        orderBy: { field: this.orderField, direction: this.orderDirection, nulls: this.orderNulls },
        limit: this.builderLimit
      },
      this.builderFieldsByName
    );
  }

  get builtSoql() {
    return this.builtQuery.soql;
  }

  get builderNotes() {
    return this.builtQuery.notes.map((note, index) => ({ key: index, text: note }));
  }

  get isBuilderRunDisabled() {
    return this.isRunning || !this.builtSoql;
  }

  handleObjectChange(event) {
    this.builderObject = event.detail.value;
    this.selectedFields = [];
    this.conditions = [];
    this.orderField = '';
    this.fieldSearch = '';
    this.ensureDescribed(this.builderObject);
  }

  handleFieldSearch(event) {
    this.fieldSearch = event.target.value;
  }

  handleFieldToggle(event) {
    const name = event.currentTarget.dataset.name;
    if (this.selectedFields.some((field) => field.name === name)) {
      this.selectedFields = this.selectedFields.filter((field) => field.name !== name);
    } else {
      this.selectedFields = [...this.selectedFields, { name, aggregate: '' }];
    }
  }

  handleSelectAllShown() {
    const selected = new Set(this.selectedFields.map((field) => field.name));
    const added = this.availableFieldItems.filter((field) => !selected.has(field.name)).map((field) => ({ name: field.name, aggregate: '' }));
    this.selectedFields = [...this.selectedFields, ...added];
  }

  handleClearFields() {
    this.selectedFields = [];
  }

  handleAggregateChange(event) {
    const name = event.target.dataset.name;
    this.selectedFields = this.selectedFields.map((field) => (field.name === name ? { ...field, aggregate: event.detail.value } : field));
  }

  handleRemoveField(event) {
    const name = event.currentTarget.dataset.name;
    this.selectedFields = this.selectedFields.filter((field) => field.name !== name);
  }

  handleMoveField(event) {
    const index = Number(event.currentTarget.dataset.index);
    const target = index + (event.currentTarget.dataset.direction === 'up' ? -1 : 1);
    if (target < 0 || target >= this.selectedFields.length) return;
    const fields = [...this.selectedFields];
    [fields[index], fields[target]] = [fields[target], fields[index]];
    this.selectedFields = fields;
  }

  handleCountRecordsChange(event) {
    this.countRecords = event.target.checked;
  }

  handleAddCondition() {
    conditionSequence += 1;
    this.conditions = [...this.conditions, { id: `c${conditionSequence}`, field: '', operator: '=', value: '' }];
  }

  handleConditionChange(event) {
    const { id, prop } = event.target.dataset;
    const value = event.detail?.value ?? event.target.value;
    this.conditions = this.conditions.map((condition) => (condition.id === id ? { ...condition, [prop]: value } : condition));
  }

  handleRemoveCondition(event) {
    const id = event.currentTarget.dataset.id;
    this.conditions = this.conditions.filter((condition) => condition.id !== id);
  }

  handleLogicChange(event) {
    this.conditionLogic = event.detail.value;
  }

  handleOrderChange(event) {
    this[event.target.dataset.prop] = event.detail.value;
  }

  handleBuilderLimitChange(event) {
    this.builderLimit = event.target.value;
  }

  handleRunBuilder() {
    if (this.isBuilderRunDisabled) return;
    this.runAndShow(this.builtSoql);
  }

  handleEditAsSoql() {
    this.queryText = this.builtSoql;
    this.activeTab = 'soql';
  }

  handleTabActive(event) {
    this.activeTab = event.target.value;
  }

  // -------------------------------------------------------------------------------------------
  // Running and results
  // -------------------------------------------------------------------------------------------

  async runAndShow(soql) {
    this.isRunning = true;
    this.errorText = undefined;
    this.showGrid = false; // a fresh grid per run
    this.resultMode = undefined;
    try {
      this.lastQuery = soql;
      const select = parseSoql(soql).select || '';
      let records;
      let columns;
      let objectApiName;
      let isAggregate = false;
      if (canPageById(soql)) {
        // Plain record query: load up to DISPLAY_ROWS rows, paging by Id like the export does.
        ({ columns, records, objectApiName, mayHaveMore: this.resultHasMore } = await this.fetchRecords(soql, DISPLAY_ROWS));
      } else {
        const { soql: displaySoql, isCapped } = applyDisplayLimit(soql, DISPLAY_ROWS);
        const result = await runQuery({ soql: displaySoql });
        if (result.isCountOnly) {
          this.resultMode = 'count';
          this.resultTotal = result.totalSize;
          return;
        }
        records = result.records ?? [];
        isAggregate = result.isAggregate;
        objectApiName = result.objectApiName;
        columns = orderColumns(result.fieldApiNames ?? [], select, isAggregate);
        this.resultHasMore = isCapped && records.length > DISPLAY_ROWS;
        if (this.resultHasMore) records = records.slice(0, DISPLAY_ROWS);
      }
      if (!records.length) {
        this.resultMode = 'empty';
        return;
      }
      this.resultColumns = columns;
      this.resultRecords = records;
      this.resultTotal = records.length;
      if (isAggregate) {
        this.resultMode = 'aggregate';
      } else {
        this.resultMode = 'records';
        this.resultObjectApiName = objectApiName;
        this.showGrid = true;
      }
    } catch (error) {
      this.errorText = errorMessage(error);
    } finally {
      this.isRunning = false;
      this.loadStatus = undefined;
    }
  }

  get hasResults() {
    return Boolean(this.resultMode);
  }

  get isRecordResult() {
    return this.resultMode === 'records' && this.showGrid;
  }

  get isAggregateResult() {
    return this.resultMode === 'aggregate';
  }

  get isCountResult() {
    return this.resultMode === 'count';
  }

  get isEmptyResult() {
    return this.resultMode === 'empty';
  }

  get canExport() {
    return this.resultMode === 'records' || this.resultMode === 'aggregate';
  }

  get resultSummary() {
    if (this.resultMode === 'records') {
      return this.resultHasMore
        ? `Showing the first ${DISPLAY_ROWS.toLocaleString()} rows - there may be more. "Export all rows" downloads everything (up to ${EXPORT_ROW_CAP.toLocaleString()}).`
        : `${this.resultTotal.toLocaleString()} row(s).`;
    }
    if (this.resultMode === 'aggregate') return `${this.resultTotal} group(s).`;
    return '';
  }

  get formattedCount() {
    return Number(this.resultTotal ?? 0).toLocaleString();
  }

  get aggregateColumns() {
    return this.resultColumns.map((name) => ({ label: name, fieldName: name, type: 'text', wrapText: true }));
  }

  get aggregateRows() {
    return this.resultRecords.map((record, index) => {
      const row = { _key: String(index) };
      this.resultColumns.forEach((name) => {
        row[name] = record[name] === null || record[name] === undefined ? '' : String(record[name]);
      });
      return row;
    });
  }

  get exportButtonLabel() {
    return this.isExporting ? 'Exporting…' : this.resultMode === 'records' ? 'Export all rows (CSV)' : 'Export CSV';
  }

  handleGridReset() {
    this.showGrid = false;
    this.resultMode = undefined;
  }

  async handleExportAll() {
    if (this.isExporting || !this.lastQuery) return;
    this.isExporting = true;
    this.exportStatus = undefined;
    try {
      let columns = this.resultColumns;
      let records = this.resultRecords;
      let truncated = false;
      if (this.resultMode === 'records' && this.resultHasMore) {
        ({ columns, records, truncated } = await this.fetchAllRecords(this.lastQuery));
      }
      const csv = buildRowsCsv(
        columns.map((apiName) => ({ apiName })),
        records.map((record) => ({ values: record }))
      );
      const object = parseSoql(this.lastQuery).objectApiName || 'query';
      this.downloadCsv(csv, `${object}_export.csv`);
      showToast(
        this,
        truncated ? 'Export capped' : 'Export ready',
        truncated
          ? `Exported the first ${records.length.toLocaleString()} rows (the limit for one export). Add a filter to export the rest.`
          : `Exported ${records.length.toLocaleString()} row(s).`,
        truncated ? 'warning' : 'success'
      );
    } catch (error) {
      this.errorText = `Export failed: ${errorMessage(error)}`;
    } finally {
      this.isExporting = false;
      this.exportStatus = undefined;
    }
  }

  async fetchAllRecords(soql) {
    const { columns, records, mayHaveMore } = await this.fetchRecords(soql, EXPORT_ROW_CAP, 'exportStatus');
    return { columns, records, truncated: mayHaveMore };
  }

  /**
   * Loads up to `cap` rows of a record query: page by Id when the query allows it, otherwise one
   * request. mayHaveMore is true when the cap was reached and the user's own LIMIT (if any) is higher.
   */
  async fetchRecords(soql, cap, statusProperty = 'loadStatus') {
    const select = parseSoql(soql).select || '';
    const userLimit = getQueryLimit(soql);
    const target = Math.min(userLimit ?? Number.MAX_SAFE_INTEGER, cap);
    const records = [];
    const keys = new Set();
    let objectApiName;

    if (canPageById(soql) && !isAggregateQuery(soql)) {
      let lastId = null;
      while (records.length < target) {
        const pageSize = Math.min(EXPORT_PAGE_SIZE, target - records.length);
        // eslint-disable-next-line no-await-in-loop
        const page = await runQuery({ soql: buildKeysetPageQuery(soql, lastId, pageSize) });
        const rows = page.records ?? [];
        objectApiName = objectApiName ?? page.objectApiName;
        rows.forEach((row) => records.push(row));
        (page.fieldApiNames ?? []).forEach((key) => keys.add(key));
        this[statusProperty] = `Fetched ${records.length.toLocaleString()} rows…`;
        if (rows.length < pageSize) break;
        lastId = rows[rows.length - 1].Id;
      }
    } else {
      // Sorted or offset queries can't be paged by Id; fetch them in one go.
      const { soql: capped } = applyDisplayLimit(soql, target);
      const result = await runQuery({ soql: capped });
      objectApiName = result.objectApiName;
      (result.records ?? []).slice(0, target).forEach((row) => records.push(row));
      (result.fieldApiNames ?? []).forEach((key) => keys.add(key));
    }
    const mayHaveMore = records.length >= cap && (userLimit === undefined || userLimit > cap);
    return { columns: orderColumns([...keys], select, false), records, objectApiName, mayHaveMore };
  }

  downloadCsv(csv, fileName) {
    const link = this.template.querySelector('[data-id="download-link"]');
    link.href = `data:text/csv;charset=utf-8,${encodeURIComponent(csv)}`;
    link.download = fileName;
    link.click();
  }
}
