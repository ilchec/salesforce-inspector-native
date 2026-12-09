import getPicklistValues from '@salesforce/apex/InspectorNativePicklistManager.getPicklistValues';
import savePicklistValues from '@salesforce/apex/InspectorNativePicklistManager.savePicklistValues';
import getQueryableObjects from '@salesforce/apex/InspectorNativeObjectPicker.getQueryableObjects';
import { logChange } from 'c/inspectorNativeAuditLogUtils';
import { appendNewValue, describePicklistChanges, filterPicklistFields, isDuplicatePicklistValue, moveValue, toggleValueActive, updateValueLabel } from 'c/inspectorNativePicklistManagerUtils';
import { showToast } from 'c/inspectorNativeSharedUtils';
import { getObjectInfo } from 'lightning/uiObjectInfoApi';
import { LightningElement, wire } from 'lwc';

/**
 * Picklist Manager tab: pick an object and one of its custom picklist fields, then add, activate or
 * deactivate, reorder (Move Up/Down) and rename values in one table, saved with
 * InspectorNativePicklistManager (Metadata API). Save sends the complete value list in its current
 * order. Fields on a Global Value Set aren't supported.
 *
 * Rename changes a value's label only; the API value can't be edited, so existing records keep
 * their value. Values can't be deleted here; deactivate them instead.
 *
 * getPicklistValues and savePicklistValues are called imperatively, so values are always current.
 * @alias InspectorNativePicklistManager
 * @extends LightningElement
 * @hideconstructor
 */
export default class InspectorNativePicklistManager extends LightningElement {
  isLoadingObjects = true;
  isLoadingValues = false;
  isSaving = false;
  errorText;
  newValueInput = '';

  _objectOptions = [];
  _selectedObjectApiName;
  _objectInfo;
  _selectedFieldApiName;
  _customFieldId;
  _values = [];
  _originalValuesJson;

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

  get fieldOptions() {
    if (!this._objectInfo) {
      return [];
    }
    return filterPicklistFields(this._objectInfo).map((field) => ({ label: field.label, value: field.apiName }));
  }

  get hasNoPicklistFields() {
    return Boolean(this._objectInfo) && this.fieldOptions.length === 0;
  }

  get selectedFieldApiName() {
    return this._selectedFieldApiName;
  }

  get hasSelectedField() {
    return Boolean(this._selectedFieldApiName);
  }

  get hasValuesLoaded() {
    return Boolean(this._customFieldId);
  }

  get values() {
    const lastIndex = this._values.length - 1;
    return this._values.map((value, index) => ({
      ...value,
      rowIndex: index,
      isMoveUpDisabled: this.isSaving || index === 0,
      isMoveDownDisabled: this.isSaving || index === lastIndex
    }));
  }

  get hasNoValues() {
    return this.hasValuesLoaded && this._values.length === 0;
  }

  get hasUnsavedChanges() {
    return this.hasValuesLoaded && JSON.stringify(this._values) !== this._originalValuesJson;
  }

  get isSaveDisabled() {
    return this.isSaving || !this.hasUnsavedChanges;
  }

  get isDiscardDisabled() {
    return this.isSaving || !this.hasUnsavedChanges;
  }

  get isAddValueDisabled() {
    return this.isSaving || !this.newValueInput || !this.newValueInput.trim();
  }

  handleObjectSelect(event) {
    this._selectedObjectApiName = event.detail.value;
    this._objectInfo = undefined;
    this.resetFieldSelection();
    this.errorText = undefined;
  }

  handleFieldSelect(event) {
    this._selectedFieldApiName = event.detail.value;
    this.loadValues();
  }

  resetFieldSelection() {
    this._selectedFieldApiName = undefined;
    this._customFieldId = undefined;
    this._values = [];
    this._originalValuesJson = undefined;
    this.newValueInput = '';
  }

  async loadValues() {
    this.isLoadingValues = true;
    this.errorText = undefined;
    this._customFieldId = undefined;
    this._values = [];
    try {
      const result = await getPicklistValues({ objectApiName: this._selectedObjectApiName, fieldApiName: this._selectedFieldApiName });
      this._customFieldId = result.customFieldId;
      this._values = result.values.map((value) => ({ ...value }));
      this._originalValuesJson = JSON.stringify(this._values);
    } catch (error) {
      this.errorText = error?.body?.message ?? error?.message ?? 'Unknown error loading picklist values';
    } finally {
      this.isLoadingValues = false;
    }
  }

  handleNewValueChange(event) {
    this.newValueInput = event.target.value;
  }

  handleAddValueClick() {
    const candidate = this.newValueInput.trim();
    if (!candidate) {
      return;
    }
    if (isDuplicatePicklistValue(this._values, candidate)) {
      showToast(this, 'Value already exists', `"${candidate}" is already in this field's value list.`, 'warning');
      return;
    }
    this._values = appendNewValue(this._values, candidate);
    this.newValueInput = '';
  }

  handleToggleActive(event) {
    const rowIndex = Number(event.currentTarget.dataset.rowIndex);
    this._values = toggleValueActive(this._values, rowIndex);
  }

  handleLabelChange(event) {
    const rowIndex = Number(event.currentTarget.dataset.rowIndex);
    this._values = updateValueLabel(this._values, rowIndex, event.target.value);
  }

  handleMoveUpClick(event) {
    const rowIndex = Number(event.currentTarget.dataset.rowIndex);
    this._values = moveValue(this._values, rowIndex, -1);
  }

  handleMoveDownClick(event) {
    const rowIndex = Number(event.currentTarget.dataset.rowIndex);
    this._values = moveValue(this._values, rowIndex, 1);
  }

  handleDiscardClick() {
    if (this.isDiscardDisabled) return;
    this._values = JSON.parse(this._originalValuesJson);
  }

  async handleSaveClick() {
    if (this.isSaveDisabled) return;
    this.isSaving = true;
    this.errorText = undefined;
    const changes = describePicklistChanges(JSON.parse(this._originalValuesJson), this._values);
    let saveError;
    try {
      const result = await savePicklistValues({ customFieldId: this._customFieldId, valuesJson: JSON.stringify(this._values) });
      if (result.success) {
        this._originalValuesJson = JSON.stringify(this._values);
        showToast(this, 'Success', 'Picklist values saved', 'success');
      } else {
        saveError = result.message ?? 'Unknown error';
        this.errorText = `Saving the picklist values failed: ${saveError}`;
      }
    } catch (error) {
      saveError = error?.body?.message ?? error?.message ?? 'Unknown error';
      this.errorText = `Saving the picklist values failed: ${saveError}`;
    } finally {
      this.isSaving = false;
      logChange({
        tool: 'Picklist Manager',
        action: 'Save picklist values',
        target: `${this._selectedObjectApiName}.${this._selectedFieldApiName}`,
        items: changes.map((change) => ({ ...change, success: !saveError, message: saveError }))
      });
    }
  }
}
