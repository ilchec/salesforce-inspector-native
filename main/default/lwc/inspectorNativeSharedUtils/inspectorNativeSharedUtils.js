import { NavigationMixin } from 'lightning/navigation';
import { ShowToastEvent } from 'lightning/platformShowToastEvent';

const DATA_TYPE_TO_INPUT_TYPE = {
  Boolean: 'checkbox',
  Date: 'date',
  DateTime: 'datetime-local',
  Email: 'email',
  EncryptedString: 'password',
  Phone: 'tel',
  // Salesforce stores URL fields as plain text ("example.com" is valid), but a type="url" input
  // rejects anything without a scheme, so URL fields use a text input.
  Url: 'text',
  Int: 'number',
  Double: 'number',
  Long: 'number',
  Currency: 'number',
  Percent: 'number',
  Picklist: 'picklist',
  MultiPicklist: 'multipicklist',
  Reference: 'reference',
  TextArea: 'textarea'
};

const NUMERIC_DATA_TYPES = new Set(['Int', 'Double', 'Long', 'Currency', 'Percent']);
const UNSUPPORTED_DATA_TYPES = new Set(['Address', 'Location', 'Base64']);

/**
 * Dispatches a toast event on the given component.
 * @param {LightningElement} component - The component instance
 * @param {string} title - Toast title
 * @param {string} message - Toast message
 * @param {string} variant - Toast variant (success, error, warning, info)
 * @param {string} [mode] - Toast mode (dismissible, pester, sticky). Defaults to dismissible.
 */
export function showToast(component, title, message, variant, mode) {
  component.dispatchEvent(new ShowToastEvent({ title, message, variant, mode }));
}

/**
 * Navigates to a record page using the NavigationMixin.
 * @param {LightningElement} component - The component instance (must extend NavigationMixin)
 * @param {string} recordId - The record Id to navigate to
 * @param {string} actionName - The navigation action ('view' or 'edit')
 */
export function navigateToRecord(component, recordId, actionName) {
  component[NavigationMixin.Navigate]({
    type: 'standard__recordPage',
    attributes: { recordId, actionName }
  });
}

function mapDataTypeToInputType(dataType) {
  return DATA_TYPE_TO_INPUT_TYPE[dataType] || 'text';
}

/**
 * Extracts the default record, object info, and layout for a new record,
 * from a getRecordCreateDefaults wire result.
 */
export function getCreateContext(data, objectApiName) {
  const record = data.record;
  const recordTypeId = record?.recordTypeId ?? null;
  const objectInfo = data.objectInfos[objectApiName];
  const layout = data.layout;
  return { record, objectApiName, recordTypeId, objectInfo, layout };
}

/**
 * Builds the initial form value map (apiName -> raw value) from a UI API record representation.
 */
export function getInitialFormValues(record) {
  const values = {};
  const fields = record?.fields || {};
  Object.keys(fields).forEach((apiName) => {
    values[apiName] = fields[apiName]?.value ?? null;
  });
  return values;
}

/**
 * Returns combobox-ready picklist options for a field. Dependent picklist filtering
 * (controlling field validFor bitmaps) is not applied; all active values are returned.
 */
function getPicklistOptions(apiName, picklistData) {
  const values = picklistData?.picklistFieldValues?.[apiName]?.values ?? [];
  return values.map((v) => ({ label: v.label, value: v.value }));
}

function getNumberStep(fieldInfo) {
  if (!NUMERIC_DATA_TYPES.has(fieldInfo.dataType) || fieldInfo.dataType === 'Int' || fieldInfo.dataType === 'Long') {
    return null;
  }
  const scale = fieldInfo.scale ?? 2;
  return scale > 0 ? (1 / 10 ** scale).toFixed(scale) : '1';
}

/**
 * The target object for a reference field's record picker. Polymorphic fields (OwnerId: User or
 * Group) list several targets in no guaranteed order, so User is preferred when present; otherwise
 * the first.
 */
function pickReferenceObjectApiName(referenceToInfos) {
  if (!referenceToInfos?.length) return null;
  const userInfo = referenceToInfos.find((info) => info.apiName === 'User');
  return (userInfo || referenceToInfos[0]).apiName;
}

/**
 * Whether the object itself requires a field, apart from any layout. With Person Accounts the UI
 * API marks Account.Name optional (a person account is named by FirstName/LastName instead), yet a
 * business account can't be saved without it: when none of the object's name fields is required,
 * a createable Name counts as required.
 */
function isApiRequired(apiName, fieldInfo, objectInfo) {
  if (fieldInfo.required) return true;
  if (apiName !== 'Name' || !fieldInfo.createable) return false;
  const nameFields = objectInfo.nameFields || [];
  return nameFields.includes('Name') && !nameFields.some((name) => objectInfo.fields?.[name]?.required);
}

function buildSingleFieldModel(apiName, label, required, editable, objectInfo, formValues, picklistData) {
  const fieldInfo = objectInfo.fields[apiName];
  if (!fieldInfo || UNSUPPORTED_DATA_TYPES.has(fieldInfo.dataType)) return null;

  const type = mapDataTypeToInputType(fieldInfo.dataType);
  const model = {
    apiName,
    label,
    required: Boolean(required),
    // The field's own API-level required-ness, independent of any layout override above - lets
    // callers offer an "ignore layout-required fields" mode that only still blocks on this.
    apiRequired: isApiRequired(apiName, fieldInfo, objectInfo),
    editable: Boolean(editable),
    dataType: fieldInfo.dataType,
    type,
    value: formValues[apiName] ?? null,
    step: getNumberStep(fieldInfo)
  };
  if (type === 'picklist' || type === 'multipicklist') {
    model.options = getPicklistOptions(apiName, picklistData);
  }
  if (type === 'reference') {
    model.referenceObjectApiName = pickReferenceObjectApiName(fieldInfo.referenceToInfos);
  }
  return model;
}

/**
 * A field's UI model from objectInfo alone (no layout), for the All Fields and Required Only modes.
 * required and editable come from the field's own required and createable flags.
 */
export function buildFieldModelFromFieldInfo(apiName, objectInfo, formValues, picklistData) {
  const fieldInfo = objectInfo.fields[apiName];
  if (!fieldInfo) return null;
  return buildSingleFieldModel(apiName, fieldInfo.label, fieldInfo.required, fieldInfo.createable, objectInfo, formValues, picklistData);
}

/**
 * Like buildFieldModelFromFieldInfo, for editing an existing record: editable comes from
 * updateable instead of createable.
 */
export function buildFieldModelForEdit(apiName, objectInfo, formValues, picklistData) {
  const fieldInfo = objectInfo.fields[apiName];
  if (!fieldInfo) return null;
  return buildSingleFieldModel(apiName, fieldInfo.label, fieldInfo.required, fieldInfo.updateable, objectInfo, formValues, picklistData);
}

/**
 * The field UI models (label, required, editable, type, options, ...) for one layout item,
 * respecting field-level security (inaccessible fields give no model) and create/update
 * editability. A compound item such as Name gives one model per underlying field.
 */
export function buildFieldModels(layoutItem, objectInfo, formValues, picklistData, isCreateMode) {
  const components = (layoutItem.layoutComponents || []).filter((c) => c.componentType === 'Field');
  if (components.length === 0) return [];

  const editable = isCreateMode ? layoutItem.editableForNew : layoutItem.editableForUpdate;

  if (components.length === 1) {
    const apiName = components[0].apiName;
    const label = layoutItem.label || objectInfo.fields[apiName]?.label;
    const model = buildSingleFieldModel(apiName, label, layoutItem.required, editable, objectInfo, formValues, picklistData);
    return model ? [model] : [];
  }

  return components
    .map((component) => {
      const fieldInfo = objectInfo.fields[component.apiName];
      return buildSingleFieldModel(
        component.apiName,
        fieldInfo?.label,
        fieldInfo?.required,
        editable,
        objectInfo,
        formValues,
        picklistData
      );
    })
    .filter(Boolean);
}

/**
 * A read-only column model for a parent-relationship field from SOQL (e.g. "Account.Name"), which
 * isn't in this object's objectInfo. Shown as plain text, labelled with the dotted API name.
 */
export function buildRelationshipFieldModel(apiName) {
  return {
    apiName,
    label: apiName,
    required: false,
    apiRequired: false,
    editable: false,
    dataType: 'String',
    type: 'text',
    value: null,
    step: null
  };
}

/**
 * Serializes a raw form value into a GraphQL literal for the given field data type.
 */
export function serializeGqlValue(dataType, value) {
  if (value === null || value === undefined || value === '') return 'null';
  if (dataType === 'Boolean') return String(Boolean(value));
  if (NUMERIC_DATA_TYPES.has(dataType)) {
    // A bare NaN literal is invalid GraphQL syntax and would fail the whole aliased batch
    // mutation, not just this row's alias - fall back to null instead of ever emitting it.
    const parsed = Number(value);
    return Number.isNaN(parsed) ? 'null' : String(parsed);
  }
  const escaped = String(value)
    .replaceAll('\\', String.raw`\\`)
    .replaceAll('"', String.raw`\"`);
  return `"${escaped}"`;
}
