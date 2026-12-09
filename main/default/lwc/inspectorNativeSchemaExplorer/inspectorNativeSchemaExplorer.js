import getQueryableObjects from '@salesforce/apex/InspectorNativeObjectPicker.getQueryableObjects';
import { buildFieldRows, buildFieldSetupUrl, filterFieldRows } from 'c/inspectorNativeSchemaExplorerUtils';
import { NavigationMixin } from 'lightning/navigation';
import { loadPrefs, savePrefs } from 'c/inspectorNativePrefsUtils';
import { getObjectInfo } from 'lightning/uiObjectInfoApi';
import { LightningElement, wire } from 'lwc';

const PREFS_KEY = 'schemaExplorer';
// Columns the Columns menu can hide. Label/API name and Type/References are always shown.
const OPTIONAL_COLUMNS = [
  { name: 'required', label: 'Required' },
  { name: 'unique', label: 'Unique' },
  { name: 'externalId', label: 'External ID' },
  { name: 'createable', label: 'Createable' },
  { name: 'updateable', label: 'Updateable' }
];

/**
 * Schema Explorer tab: every field of an object - label, API name, type, required, unique,
 * external ID, createable, updateable, references - in one searchable table, from getObjectInfo.
 * Objects come from InspectorNativeObjectPicker.getQueryableObjects. Each row's pencil opens the
 * field's Setup page in a new tab.
 * @alias InspectorNativeSchemaExplorer
 * @extends LightningElement
 * @hideconstructor
 */
export default class InspectorNativeSchemaExplorer extends NavigationMixin(LightningElement) {
  isLoadingObjects = true;
  errorText;
  searchTerm = '';

  hiddenColumns = [];

  _objectOptions = [];
  _selectedObjectApiName;
  _objectInfo;

  // The last object and the hidden columns are remembered.
  connectedCallback() {
    const prefs = loadPrefs(PREFS_KEY, { objectApiName: '', hiddenColumns: [] });
    this.hiddenColumns = prefs.hiddenColumns;
    this._selectedObjectApiName = prefs.objectApiName || undefined;
  }

  rememberPrefs() {
    savePrefs(PREFS_KEY, { objectApiName: this._selectedObjectApiName || '', hiddenColumns: this.hiddenColumns });
  }

  get optionalColumns() {
    return OPTIONAL_COLUMNS.map((column) => ({ ...column, visible: !this.hiddenColumns.includes(column.name) }));
  }

  get show() {
    const show = {};
    OPTIONAL_COLUMNS.forEach((column) => {
      show[column.name] = !this.hiddenColumns.includes(column.name);
    });
    return show;
  }

  handleColumnToggle(event) {
    const name = event.detail.name;
    this.hiddenColumns = this.hiddenColumns.includes(name)
      ? this.hiddenColumns.filter((hidden) => hidden !== name)
      : [...this.hiddenColumns, name];
    this.rememberPrefs();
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

  @wire(getObjectInfo, { objectApiName: '$selectedObjectApiName' })
  wiredObjectInfo({ data, error }) {
    if (data) {
      this._objectInfo = data;
    } else if (error) {
      this._objectInfo = undefined;
      this.errorText = error?.body?.message ?? error?.message ?? 'Unknown error loading object schema';
    }
  }

  get hasSchemaLoaded() {
    return Boolean(this._objectInfo);
  }

  get isLoadingSchema() {
    return this.hasSelectedObject && !this.hasSchemaLoaded && !this.errorText;
  }

  get objectLabel() {
    return this._objectInfo?.label ?? this._selectedObjectApiName ?? '';
  }

  // Display-ready strings live here (mapped over the pure, test-covered row list), not in
  // inspectorNativeSchemaExplorerUtils itself - LWC templates can't evaluate a ternary inline, so
  // this is where "true/false" becomes the label actually shown in each cell.
  get fieldRows() {
    if (!this._objectInfo) {
      return [];
    }
    return filterFieldRows(buildFieldRows(this._objectInfo), this.searchTerm).map((row) => ({
      ...row,
      requiredText: row.required ? 'Required' : '',
      uniqueText: row.unique ? 'Unique' : '',
      externalIdText: row.externalId ? 'External ID' : '',
      createableText: row.createable ? 'Yes' : 'No',
      updateableText: row.updateable ? 'Yes' : 'No'
    }));
  }

  get fieldCountLabel() {
    const count = this.fieldRows.length;
    return `${count} field${count === 1 ? '' : 's'}`;
  }

  get hasNoMatchingFields() {
    return this.hasSchemaLoaded && this.fieldRows.length === 0;
  }

  handleObjectSelect(event) {
    this._selectedObjectApiName = event.detail.value;
    this._objectInfo = undefined;
    this.searchTerm = '';
    this.errorText = undefined;
    this.rememberPrefs();
  }

  handleSearchChange(event) {
    this.searchTerm = event.target.value;
  }

  // standard__webPage: there's no page reference type for a field's Setup page.
  handleEditFieldClick(event) {
    const fieldApiName = event.currentTarget.dataset.fieldApiName;
    this[NavigationMixin.Navigate]({
      type: 'standard__webPage',
      attributes: { url: buildFieldSetupUrl(this._selectedObjectApiName, fieldApiName) }
    });
  }
}
