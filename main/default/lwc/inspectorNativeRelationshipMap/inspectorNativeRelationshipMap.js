import getQueryableObjects from '@salesforce/apex/InspectorNativeObjectPicker.getQueryableObjects';
import { buildChildRelationships, buildParentRelationships, limitRows } from 'c/inspectorNativeRelationshipMapUtils';
import { getObjectInfo } from 'lightning/uiObjectInfoApi';
import { LightningElement, wire } from 'lwc';

const INITIAL_ROWS_SHOWN = 25;
const ROWS_SHOWN_INCREMENT = 25;

/**
 * Relationship Map tab: an object in the middle, what it looks up to (its reference fields) on one
 * side and what looks up to it (its child relationships) on the other. Clicking an object
 * re-centers the map on it.
 *
 * Each column scrolls on its own and shows 25 rows, with Show More adding 25 at a time.
 * @alias InspectorNativeRelationshipMap
 * @extends LightningElement
 * @hideconstructor
 */
export default class InspectorNativeRelationshipMap extends LightningElement {
  isLoadingObjects = true;
  errorText;

  _objectOptions = [];
  _selectedObjectApiName;
  _objectInfo;
  _parentShowCount = INITIAL_ROWS_SHOWN;
  _childShowCount = INITIAL_ROWS_SHOWN;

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
      this.errorText = error?.body?.message ?? error?.message ?? 'Unknown error loading object relationships';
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

  get parentLimited() {
    return this._objectInfo ? limitRows(buildParentRelationships(this._objectInfo), this._parentShowCount) : { visible: [], hiddenCount: 0 };
  }

  get parentRows() {
    return this.parentLimited.visible;
  }

  get parentHiddenCount() {
    return this.parentLimited.hiddenCount;
  }

  get hasHiddenParents() {
    return this.parentHiddenCount > 0;
  }

  get hasNoParents() {
    return this.hasSchemaLoaded && this.parentRows.length === 0;
  }

  get childLimited() {
    return this._objectInfo ? limitRows(buildChildRelationships(this._objectInfo), this._childShowCount) : { visible: [], hiddenCount: 0 };
  }

  get childRows() {
    return this.childLimited.visible;
  }

  get childHiddenCount() {
    return this.childLimited.hiddenCount;
  }

  get hasHiddenChildren() {
    return this.childHiddenCount > 0;
  }

  get hasNoChildren() {
    return this.hasSchemaLoaded && this.childRows.length === 0;
  }

  handleObjectSelect(event) {
    this.selectObject(event.detail.value);
  }

  handleShowMoreParents() {
    this._parentShowCount += ROWS_SHOWN_INCREMENT;
  }

  handleShowMoreChildren() {
    this._childShowCount += ROWS_SHOWN_INCREMENT;
  }

  // The target may not be in the object picker's list (e.g. __History objects are excluded there);
  // the map still re-centers, the picker just shows no selection.
  handleNodeClick(event) {
    this.selectObject(event.currentTarget.dataset.object);
  }

  selectObject(objectApiName) {
    if (!objectApiName || objectApiName === this._selectedObjectApiName) {
      return;
    }
    this._selectedObjectApiName = objectApiName;
    this._objectInfo = undefined;
    this._parentShowCount = INITIAL_ROWS_SHOWN;
    this._childShowCount = INITIAL_ROWS_SHOWN;
    this.errorText = undefined;
  }
}
