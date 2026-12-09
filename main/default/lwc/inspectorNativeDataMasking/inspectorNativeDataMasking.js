import runQuery from '@salesforce/apex/InspectorNativeSoqlRunner.runQuery';
import getQueryableObjects from '@salesforce/apex/InspectorNativeObjectPicker.getQueryableObjects';
import {
  buildMaskingColumns,
  buildMaskingRows,
  buildMaskingSoql,
  buildMatchedIdMap,
  buildPreviewRows,
  filterableFieldOptions,
  filterMaskableFields,
  isContainsEligible
} from 'c/inspectorNativeDataMaskingUtils';
import { buildUpsertMutation, extractSaveResults } from 'c/inspectorNativeRecordEntryUtils';
import { showToast } from 'c/inspectorNativeSharedUtils';
import { logChange } from 'c/inspectorNativeAuditLogUtils';
import { executeMutation } from 'lightning/graphql';
import { getObjectInfo } from 'lightning/uiObjectInfoApi';
import { LightningElement, wire } from 'lwc';

const DEFAULT_MAX_ROWS = 200;
const HARD_MAX_ROWS = 10000;
// Records per GraphQL mutation when applying, and rows drawn in the preview/results tables.
const APPLY_BATCH_SIZE = 100;
const DISPLAY_ROWS = 100;
const DEFAULT_OPERATOR = 'equals';

/**
 * Data Masking tab: overwrites chosen fields on an object's records with generated fake values
 * (names, emails, phones, text), e.g. to scrub a sandbox before sharing it.
 *
 * Preview reads the records (InspectorNativeSoqlRunner.runQuery) and shows the replacement values;
 * only Apply writes, with buildUpsertMutation from inspectorNativeRecordEntryUtils. Up to 10,000
 * records per run, written in batches of 100; the tables show the first 100 rows.
 *
 * Optional filters on any field, ANDed together, narrow which records are read. Filter values are
 * typed by the user and escaped (escapeSoqlValue, escapeSoqlLikeValue in
 * inspectorNativeDataMaskingUtils).
 * @alias InspectorNativeDataMasking
 * @extends LightningElement
 * @hideconstructor
 */
export default class InspectorNativeDataMasking extends LightningElement {
  isLoadingObjects = true;
  isPreviewing = false;
  isApplying = false;
  applyStatus;
  errorText;
  maxRows = DEFAULT_MAX_ROWS;
  filterFieldApiName = '';
  filterOperator = DEFAULT_OPERATOR;
  filterValue = '';

  _objectOptions = [];
  _selectedObjectApiName;
  _objectInfo;
  _selectedFieldApiNames = [];
  _filters = [];
  _previewRows;
  _appliedResults;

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

  @wire(getObjectInfo, { objectApiName: '$selectedObjectApiName' })
  wiredObjectInfo({ data, error }) {
    if (data) {
      this._objectInfo = data;
    } else if (error) {
      this._objectInfo = undefined;
      this.errorText = error?.body?.message ?? error?.message ?? 'Unknown error loading object schema';
    }
  }

  get maskableFields() {
    return this._objectInfo ? filterMaskableFields(this._objectInfo) : [];
  }

  get fieldOptions() {
    return this.maskableFields.map((field) => ({ label: `${field.label} (${field.dataType})`, value: field.apiName }));
  }

  get hasNoMaskableFields() {
    return Boolean(this._objectInfo) && this.fieldOptions.length === 0;
  }

  get selectedFieldApiNames() {
    return this._selectedFieldApiNames;
  }

  get filterFieldOptions() {
    return this._objectInfo ? filterableFieldOptions(this._objectInfo).map((field) => ({ label: field.label, value: field.apiName })) : [];
  }

  // Every filterable field, keyed by apiName, purely so the currently-selected filter field's own
  // dataType can be looked up without re-filtering/re-sorting the whole list on every keystroke.
  get filterableFieldsByApiName() {
    const fields = this._objectInfo ? filterableFieldOptions(this._objectInfo) : [];
    return new Map(fields.map((field) => [field.apiName, field]));
  }

  get selectedFilterFieldDataType() {
    return this.filterableFieldsByApiName.get(this.filterFieldApiName)?.dataType;
  }

  get isFilterValueBooleanType() {
    return this.selectedFilterFieldDataType === 'Boolean';
  }

  get isFilterValueDateType() {
    return this.selectedFilterFieldDataType === 'Date';
  }

  get isFilterValueNumberType() {
    return ['Double', 'Int', 'Currency', 'Percent'].includes(this.selectedFilterFieldDataType);
  }

  get booleanValueOptions() {
    return [
      { label: 'True', value: 'true' },
      { label: 'False', value: 'false' }
    ];
  }

  get operatorOptions() {
    const options = [{ label: 'Equals', value: 'equals' }];
    if (isContainsEligible(this.selectedFilterFieldDataType)) {
      options.push({ label: 'Contains', value: 'contains' });
    }
    return options;
  }

  get isAddFilterDisabled() {
    return !this.filterFieldApiName || !String(this.filterValue ?? '').trim();
  }

  // Display-ready summary per active filter (component layer), not in the pure filter-building
  // utils - same split as every other *Utils/*component pair in this app.
  get filters() {
    return this._filters.map((filter, index) => ({
      ...filter,
      filterIndex: index,
      summary: `${this.filterableFieldsByApiName.get(filter.fieldApiName)?.label ?? filter.fieldApiName} ${filter.operator} "${filter.value}"`
    }));
  }

  get hasFilters() {
    return this._filters.length > 0;
  }

  handleFilterFieldChange(event) {
    this.filterFieldApiName = event.detail.value;
    this.filterOperator = DEFAULT_OPERATOR;
    this.filterValue = '';
  }

  handleFilterOperatorChange(event) {
    this.filterOperator = event.detail.value;
  }

  handleFilterValueChange(event) {
    this.filterValue = event.target.value;
  }

  handleFilterBooleanValueChange(event) {
    this.filterValue = event.detail.value;
  }

  handleAddFilterClick() {
    if (this.isAddFilterDisabled) return;
    this._filters = [
      ...this._filters,
      { fieldApiName: this.filterFieldApiName, dataType: this.selectedFilterFieldDataType, operator: this.filterOperator, value: this.filterValue }
    ];
    this.filterFieldApiName = '';
    this.filterOperator = DEFAULT_OPERATOR;
    this.filterValue = '';
    this._previewRows = undefined;
    this._appliedResults = undefined;
  }

  handleRemoveFilterClick(event) {
    const filterIndex = Number(event.currentTarget.dataset.filterIndex);
    this._filters = this._filters.filter((filter, index) => index !== filterIndex);
    this._previewRows = undefined;
    this._appliedResults = undefined;
  }

  get isPreviewDisabled() {
    return this.isPreviewing || !this.hasSelectedObject || this._selectedFieldApiNames.length === 0 || !this.maxRows || this.maxRows < 1;
  }

  get hasPreview() {
    return Boolean(this._previewRows);
  }

  get previewRowCount() {
    return this._previewRows?.length ?? 0;
  }

  get previewTruncatedText() {
    return this.previewRowCount > DISPLAY_ROWS ? `Showing the first ${DISPLAY_ROWS} of ${this.previewRowCount.toLocaleString()} records.` : '';
  }

  // Failed records first (all of them up to the display cap), then successes - with thousands of
  // records a full success list isn't useful.
  get appliedResultsToShow() {
    const results = this.appliedResults;
    const failures = results.filter((result) => !result.success);
    const successes = results.filter((result) => result.success);
    return [...failures, ...successes].slice(0, DISPLAY_ROWS);
  }

  get appliedTruncatedText() {
    return this.appliedResults.length > DISPLAY_ROWS ? `Showing ${DISPLAY_ROWS} of ${this.appliedResults.length.toLocaleString()} results, failures first.` : '';
  }

  get hasNoPreviewRows() {
    return this.hasPreview && this.previewRowCount === 0;
  }

  get isApplyDisabled() {
    return this.isApplying || !this.hasPreview || this.previewRowCount === 0;
  }

  get appliedResults() {
    return this._appliedResults ?? [];
  }

  get appliedSuccessCount() {
    return this.appliedResults.filter((result) => result.success).length;
  }

  get appliedFailureCount() {
    return this.appliedResults.length - this.appliedSuccessCount;
  }

  get hasAppliedResults() {
    return Boolean(this._appliedResults);
  }

  handleObjectSelect(event) {
    this._selectedObjectApiName = event.detail.value;
    this._objectInfo = undefined;
    this._selectedFieldApiNames = [];
    this._filters = [];
    this.filterFieldApiName = '';
    this.filterOperator = DEFAULT_OPERATOR;
    this.filterValue = '';
    this._previewRows = undefined;
    this._appliedResults = undefined;
    this.errorText = undefined;
  }

  handleFieldSelectionChange(event) {
    this._selectedFieldApiNames = event.detail.value;
    this._previewRows = undefined;
    this._appliedResults = undefined;
  }

  handleMaxRowsChange(event) {
    const parsed = parseInt(event.target.value, 10);
    this.maxRows = Number.isNaN(parsed) ? null : Math.min(parsed, HARD_MAX_ROWS);
  }

  async handlePreviewClick() {
    if (this.isPreviewDisabled) return;
    this.isPreviewing = true;
    this.errorText = undefined;
    this._previewRows = undefined;
    this._appliedResults = undefined;
    try {
      const fields = this.maskableFields.filter((field) => this._selectedFieldApiNames.includes(field.apiName));
      const soql = buildMaskingSoql(this._selectedObjectApiName, fields.map((field) => field.apiName), this.maxRows, this._filters);
      const result = await runQuery({ soql });
      this._previewRows = buildPreviewRows(result.records, fields);
    } catch (error) {
      this.errorText = error?.body?.message ?? error?.message ?? 'Unknown error previewing masked values';
    } finally {
      this.isPreviewing = false;
    }
  }

  // Display-ready rows (component layer), not in the pure buildPreviewRows utility - same split as
  // every other *Utils/*component pair in this app.
  get previewDisplayRows() {
    return (this._previewRows ?? []).slice(0, DISPLAY_ROWS).map((row) => ({ id: row.id, cells: row.cells }));
  }

  // Header labels for the preview table - a separate getter (not read off previewDisplayRows[0])
  // so the header still renders correctly even if a preview ever comes back with zero rows.
  get previewFieldHeaders() {
    return this.maskableFields.filter((field) => this._selectedFieldApiNames.includes(field.apiName));
  }

  async handleApplyClick() {
    if (this.isApplyDisabled) return;
    this.isApplying = true;
    this.errorText = undefined;
    const fields = this.maskableFields.filter((field) => this._selectedFieldApiNames.includes(field.apiName));
    const results = [];
    try {
      const columns = buildMaskingColumns(fields);
      const rows = buildMaskingRows(this._previewRows);
      const matchedIdByClientId = buildMatchedIdMap(this._previewRows);
      for (let i = 0; i < rows.length; i += APPLY_BATCH_SIZE) {
        const batch = rows.slice(i, i + APPLY_BATCH_SIZE);
        const mutation = buildUpsertMutation(this._selectedObjectApiName, columns, batch, matchedIdByClientId);
        // eslint-disable-next-line no-await-in-loop
        const result = await executeMutation({ query: mutation });
        results.push(...extractSaveResults(result, batch, matchedIdByClientId));
        this.applyStatus = `Masked ${results.length.toLocaleString()} of ${rows.length.toLocaleString()} records…`;
      }
      this._appliedResults = results;
      const failureCount = this._appliedResults.filter((r) => !r.success).length;
      if (failureCount === 0) {
        showToast(this, 'Success', `Masked ${this._appliedResults.length} record(s)`, 'success');
      } else {
        showToast(this, 'Masking finished with errors', `${failureCount} of ${this._appliedResults.length} record(s) failed - see details below.`, 'warning');
      }
      this._previewRows = undefined;
    } catch (error) {
      this.errorText = `Masking failed: ${error?.body?.message ?? error?.message ?? 'Unknown error'}`;
    } finally {
      this.isApplying = false;
      this.applyStatus = undefined;
      // Only record Ids and errors are logged, never the masked values.
      const fieldNames = fields.map((field) => field.apiName).join(', ');
      logChange({
        tool: 'Data Masking',
        action: 'Mask records',
        target: `${this._selectedObjectApiName}: ${fieldNames}`,
        items: results.map((result) => ({
          name: result.recordId ?? result.clientId,
          recordId: result.recordId,
          operation: 'mask',
          success: result.success,
          message: result.errorMessage
        }))
      });
    }
  }
}
