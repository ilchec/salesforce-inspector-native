import analyze from '@salesforce/apex/InspectorNativeDependencyAnalysis.analyze';
import listComponents from '@salesforce/apex/InspectorNativeDependencyAnalysis.listComponents';
import listObjectFields from '@salesforce/apex/InspectorNativeDependencyAnalysis.listObjectFields';
import getQueryableObjects from '@salesforce/apex/InspectorNativeObjectPicker.getQueryableObjects';
import {
  buildSections,
  buildSectionsCsv,
  fieldOptions,
  filterComponents,
  filterSections,
  METADATA_TYPES
} from 'c/inspectorNativeDependencyAnalysisUtils';
import { LightningElement } from 'lwc';

const WHOLE_OBJECT = '';
const OBJECT_TYPES = new Set(['Object', 'Field']);

function errorMessage(error, fallback) {
  return error?.body?.message || error?.message || fallback;
}

/**
 * Impact Analysis tab. Three inputs: the metadata type (always), the component's name (a search
 * list, loaded once the type is picked) and, for objects and fields, the field. "Where is it used"
 * lists what references the component; "What does it use" lists what it references. Results come
 * from InspectorNativeDependencyAnalysis (the Tooling API's MetadataComponentDependency), grouped
 * by type, each linking to the component in Setup, Flow Builder or App Builder.
 *
 * For a field the tab also lists what references its object without naming the field, so a Flow
 * that creates the object's records isn't missed when the field is made required.
 * @alias InspectorNativeDependencyAnalysis
 * @extends LightningElement
 * @hideconstructor
 */
export default class InspectorNativeDependencyAnalysis extends LightningElement {
  typeKey = 'Object';
  direction = 'usedBy';
  nameSearch = '';
  resultSearch = '';
  isLoadingNames = false;
  isLoadingFields = false;
  isAnalyzing = false;
  isNameListOpen = false;
  activeIndex = 0;
  errorText;

  _components = [];
  _componentsTruncated = false;
  _componentCache = new Map();
  _selected; // { name, ids }
  _fields = [];
  _fieldApiName = WHOLE_OBJECT;
  _result;
  _analysedLabel;
  _analysedContext;

  connectedCallback() {
    this.loadNames();
  }

  get typeOptions() {
    return METADATA_TYPES;
  }

  get directionOptions() {
    return [
      { label: 'Where is it used?', value: 'usedBy' },
      { label: 'What does it use?', value: 'uses' }
    ];
  }

  get isObjectType() {
    return OBJECT_TYPES.has(this.typeKey);
  }

  get nameLabel() {
    return this.isObjectType ? 'Object' : 'Name';
  }

  get namePlaceholder() {
    return this.isLoadingNames ? 'Loading...' : `Search ${this._components.length.toLocaleString()} names...`;
  }

  async loadNames() {
    const key = this.isObjectType ? 'Object' : this.typeKey;
    if (this._componentCache.has(key)) {
      ({ components: this._components, isTruncated: this._componentsTruncated } = this._componentCache.get(key));
      return;
    }
    this.isLoadingNames = true;
    this._components = [];
    try {
      let entry;
      if (key === 'Object') {
        const objects = await getQueryableObjects();
        entry = { components: objects.map((option) => ({ name: option.apiName, label: `${option.label} (${option.apiName})`, ids: [] })), isTruncated: false };
      } else {
        const list = await listComponents({ typeKey: key });
        entry = { components: list.components, isTruncated: list.isTruncated };
      }
      this._componentCache.set(key, entry);
      if (key === (this.isObjectType ? 'Object' : this.typeKey)) {
        this._components = entry.components;
        this._componentsTruncated = entry.isTruncated;
      }
    } catch (error) {
      this.errorText = errorMessage(error, 'Could not load the names for this type.');
    } finally {
      this.isLoadingNames = false;
    }
  }

  get nameMatches() {
    const { matches, total } = filterComponents(this._components, this.nameSearch);
    return {
      items: matches.map((component, index) => ({
        ...component,
        display: component.label || component.name,
        isActive: index === this.activeIndex ? 'true' : 'false',
        optionClass: `slds-listbox__item slds-listbox__option slds-listbox__option_plain name-option${index === this.activeIndex ? ' slds-has-focus' : ''}`
      })),
      more: total > matches.length ? `${(total - matches.length).toLocaleString()} more - keep typing to narrow down` : ''
    };
  }

  get showNameList() {
    return this.isNameListOpen && !this.isLoadingNames && this.nameMatches.items.length > 0;
  }

  get showNoNameMatches() {
    return this.isNameListOpen && !this.isLoadingNames && this.nameSearch && this.nameMatches.items.length === 0;
  }

  get componentsTruncatedText() {
    return this._componentsTruncated ? 'Only the first 2,000 names are listed; search to find others.' : '';
  }

  get selectedName() {
    return this._selected?.name;
  }

  get showFieldPicker() {
    return this.isObjectType && Boolean(this._selected);
  }

  get fieldPickerOptions() {
    const fields = fieldOptions(this._fields);
    return this.typeKey === 'Field' ? fields : [{ label: 'Whole object (the object and all its custom fields)', value: WHOLE_OBJECT }, ...fields];
  }

  get fieldApiName() {
    return this._fieldApiName;
  }

  get fieldPlaceholder() {
    return this.isLoadingFields ? 'Loading fields...' : 'Pick a field...';
  }

  get fieldPickerLabel() {
    return this.typeKey === 'Field' ? 'Field' : 'Field (optional)';
  }

  get isAnalyzeDisabled() {
    return this.isAnalyzing || !this._selected || (this.typeKey === 'Field' && !this._fieldApiName);
  }

  handleTypeChange(event) {
    const wasObjectType = this.isObjectType;
    this.typeKey = event.detail.value;
    this._result = undefined;
    this.errorText = undefined;
    if (this.typeKey === 'Field' && this._fieldApiName === WHOLE_OBJECT) {
      this._fieldApiName = undefined;
    } else if (this.typeKey === 'Object' && !this._fieldApiName) {
      this._fieldApiName = WHOLE_OBJECT;
    }
    // Object and Field share the object list and the chosen object.
    if (!(wasObjectType && this.isObjectType)) {
      this.clearSelection();
      this.loadNames();
    }
  }

  handleDirectionChange(event) {
    this.direction = event.detail.value;
    this._result = undefined;
  }

  handleNameSearch(event) {
    this.nameSearch = event.target.value;
    this.isNameListOpen = true;
    this.activeIndex = 0;
  }

  // Arrow keys move through the matches, Enter picks the highlighted one, Escape closes the list.
  handleNameKeyDown(event) {
    const count = this.nameMatches.items.length;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      this.isNameListOpen = true;
      if (count) this.activeIndex = (this.activeIndex + (event.key === 'ArrowDown' ? 1 : count - 1)) % count;
    } else if (event.key === 'Enter' && count) {
      event.preventDefault();
      this.pickComponent(this.nameMatches.items[Math.min(this.activeIndex, count - 1)].name);
    } else if (event.key === 'Escape') {
      this.isNameListOpen = false;
    }
  }

  handleNameFocus() {
    this.isNameListOpen = true;
  }

  handleNameBlur() {
    // Lets a click on a list entry land before the list closes.
    // eslint-disable-next-line @lwc/lwc/no-async-operation
    setTimeout(() => {
      this.isNameListOpen = false;
    }, 200);
  }

  handleNamePick(event) {
    this.pickComponent(event.currentTarget.dataset.name);
  }

  pickComponent(name) {
    this.activeIndex = 0;
    this._selected = this._components.find((component) => component.name === name);
    this.nameSearch = '';
    this.isNameListOpen = false;
    this._result = undefined;
    if (this.isObjectType) {
      this._fieldApiName = this.typeKey === 'Field' ? undefined : WHOLE_OBJECT;
      this.loadFields();
    }
  }

  handleClearSelection() {
    this.clearSelection();
  }

  clearSelection() {
    this._selected = undefined;
    this._fields = [];
    this._fieldApiName = this.typeKey === 'Field' ? undefined : WHOLE_OBJECT;
    this._result = undefined;
  }

  async loadFields() {
    this.isLoadingFields = true;
    try {
      this._fields = await listObjectFields({ objectApiName: this._selected.name });
    } catch (error) {
      this._fields = [];
      this.errorText = errorMessage(error, 'Could not load the fields of this object.');
    } finally {
      this.isLoadingFields = false;
    }
  }

  handleFieldChange(event) {
    this._fieldApiName = event.detail.value;
    this._result = undefined;
  }

  async handleAnalyzeClick() {
    if (this.isAnalyzeDisabled) return;
    this.isAnalyzing = true;
    this.errorText = undefined;
    this._result = undefined;
    const typeKey = this.isObjectType ? (this._fieldApiName ? 'Field' : 'Object') : this.typeKey;
    const objectApiName = this.isObjectType ? this._selected.name : undefined;
    try {
      this._result = await analyze({
        typeKey,
        componentIdsJson: JSON.stringify(this._selected.ids ?? []),
        objectApiName,
        fieldApiName: typeKey === 'Field' ? this._fieldApiName : null,
        direction: this.direction
      });
      this._analysedLabel = typeKey === 'Field' ? `${objectApiName}.${this._fieldApiName}` : this._selected.name;
      this._analysedContext = { typeKey, direction: this.direction, subjectLabel: this._analysedLabel, objectApiName };
    } catch (error) {
      this.errorText = errorMessage(error, 'Unknown error analysing dependencies');
    } finally {
      this.isAnalyzing = false;
    }
  }

  get hasResult() {
    return Boolean(this._result);
  }

  get allSections() {
    return this._result ? buildSections(this._result.dependencies, this._analysedContext) : [];
  }

  get sections() {
    return filterSections(this.allSections, this.resultSearch).map((section) => ({
      ...section,
      isEmpty: section.count === 0,
      heading: `${section.title} (${section.count})`,
      groups: section.groups.map((group) => ({
        ...group,
        key: `${section.key}-${group.type}`,
        heading: `${group.label} (${group.count})`,
        items: group.items.map((item) => ({ ...item, showVia: this.showVia && Boolean(item.viaText) }))
      }))
    }));
  }

  get notes() {
    return this._result?.notes ?? [];
  }

  get isTruncated() {
    return this._result?.isTruncated;
  }

  get showVia() {
    return this._analysedContext?.typeKey === 'Object' && this._analysedContext?.direction === 'usedBy';
  }

  handleResultSearch(event) {
    this.resultSearch = event.target.value;
  }

  handleExport() {
    const link = this.template.querySelector('[data-id="download-link"]');
    link.href = `data:text/csv;charset=utf-8,${encodeURIComponent(buildSectionsCsv(this.sections))}`;
    link.download = `impact_${(this._analysedLabel || 'analysis').replace(/[^\w.-]+/g, '_')}.csv`;
    link.click();
  }
}
