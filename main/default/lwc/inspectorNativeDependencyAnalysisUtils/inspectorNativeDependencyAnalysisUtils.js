/**
 * Pure functions behind the Impact Analysis tab: the metadata types offered, links to each result
 * in Setup, and grouping the Dependency API rows into the sections the tab shows.
 */

/**
 * The types the Name picker offers. Object and Field use the object picker; the rest are listed by
 * InspectorNativeDependencyAnalysis.listComponents under the same key.
 */
export const METADATA_TYPES = [
  { value: 'Object', label: 'Object (and its fields)' },
  { value: 'Field', label: 'Field' },
  { value: 'ApexClass', label: 'Apex Class' },
  { value: 'ApexTrigger', label: 'Apex Trigger' },
  { value: 'Flow', label: 'Flow' },
  { value: 'LightningComponentBundle', label: 'Lightning Web Component' },
  { value: 'AuraDefinitionBundle', label: 'Aura Component' },
  { value: 'ApexPage', label: 'Visualforce Page' },
  { value: 'ApexComponent', label: 'Visualforce Component' },
  { value: 'CustomLabel', label: 'Custom Label' },
  { value: 'StaticResource', label: 'Static Resource' },
  { value: 'FlexiPage', label: 'Lightning Page' },
  { value: 'WebLink', label: 'Button or Link' },
  { value: 'FieldSet', label: 'Field Set' },
  { value: 'ValidationRule', label: 'Validation Rule' },
  { value: 'RecordType', label: 'Record Type' },
  { value: 'QuickAction', label: 'Quick Action' },
  { value: 'GlobalValueSet', label: 'Global Value Set' },
  { value: 'CustomTab', label: 'Custom Tab' },
  { value: 'CustomApplication', label: 'Lightning App' },
  { value: 'EmailTemplate', label: 'Email Template' },
  { value: 'PermissionSet', label: 'Permission Set' },
  { value: 'PermissionSetGroup', label: 'Permission Set Group' },
  { value: 'Profile', label: 'Profile' },
  { value: 'Queue', label: 'Queue' },
  { value: 'User', label: 'User' }
];

// Readable names for the component types the Dependency API returns.
const TYPE_LABELS = {
  ApexClass: 'Apex Classes',
  ApexComponent: 'Visualforce Components',
  ApexPage: 'Visualforce Pages',
  ApexTrigger: 'Apex Triggers',
  AuraDefinitionBundle: 'Aura Components',
  CustomApplication: 'Lightning Apps',
  CustomField: 'Fields',
  CustomLabel: 'Custom Labels',
  CustomObject: 'Objects',
  CustomSite: 'Sites',
  CustomTab: 'Tabs',
  EmailTemplate: 'Email Templates',
  FieldSet: 'Field Sets',
  FlexiPage: 'Lightning Pages',
  Flow: 'Flows',
  GlobalValueSet: 'Global Value Sets',
  Layout: 'Page Layouts',
  LightningComponentBundle: 'Lightning Web Components',
  PermissionSet: 'Permission Sets',
  PermissionSetGroup: 'Permission Set Groups',
  Profile: 'Profiles',
  QuickAction: 'Quick Actions',
  RecordType: 'Record Types',
  StandardEntity: 'Standard Objects',
  StaticResource: 'Static Resources',
  ValidationRule: 'Validation Rules',
  WebLink: 'Buttons and Links',
  WorkflowAlert: 'Email Alerts',
  WorkflowFieldUpdate: 'Field Updates',
  WorkflowRule: 'Workflow Rules'
};

export function typeLabel(type) {
  if (!type) return 'Other';
  if (TYPE_LABELS[type]) return TYPE_LABELS[type];
  if (type.endsWith('__mdt')) return `Custom Metadata Records (${type})`;
  return type.replace(/([a-z])([A-Z])/g, '$1 $2');
}

const ID_PATTERN = /^[a-zA-Z0-9]{15}([a-zA-Z0-9]{3})?$/;

// Setup pages that open a component by Id; the rest go through the classic page wrapped in Setup.
const SETUP_PAGE_BY_TYPE = {
  ApexClass: 'ApexClasses',
  ApexTrigger: 'ApexTriggers',
  ApexPage: 'ApexPages',
  ApexComponent: 'ApexComponents',
  LightningComponentBundle: 'LightningComponentBundles',
  AuraDefinitionBundle: 'LightningComponentBundles',
  CustomLabel: 'ExternalStrings',
  StaticResource: 'StaticResources',
  PermissionSet: 'PermSets',
  PermissionSetGroup: 'PermSetGroups',
  Profile: 'EnhancedProfiles',
  EmailTemplate: 'CommunicationTemplatesEmail'
};

/**
 * Where a component opens: Flow Builder for Flows, App Builder for Lightning pages, Object Manager
 * for objects, the type's Setup page otherwise. Undefined when there's no usable Id.
 */
export function componentUrl(type, id, name) {
  if (type === 'StandardEntity' && name) return `/lightning/setup/ObjectManager/${encodeURIComponent(name)}/Details/view`;
  if (!id || !ID_PATTERN.test(id)) return undefined;
  if (type === 'Flow') return `/builder_platform_interaction/flowBuilder.app?flowId=${id}`;
  if (type === 'FlexiPage') return `/visualEditor/appBuilder.app?id=${id}`;
  if (type === 'CustomObject') return `/lightning/setup/ObjectManager/${id}/Details/view`;
  if (type === 'User') return `/lightning/setup/ManageUsers/page?address=${encodeURIComponent(`/${id}?noredirect=1`)}`;
  if (type?.endsWith('__mdt')) return `/lightning/setup/CustomMetadata/page?address=${encodeURIComponent(`/${id}`)}`;
  const page = SETUP_PAGE_BY_TYPE[type] ?? 'SetupOneHome';
  return `/lightning/setup/${page}/page?address=${encodeURIComponent(`/${id}`)}`;
}

/** Every field on the object for the Field picker, custom ones marked. */
export function fieldOptions(fields) {
  return (fields || []).map((field) => ({
    label: `${field.label} (${field.apiName})${field.isCustom ? '' : ' - standard'}`,
    value: field.apiName
  }));
}

/** Names containing every word of the search text, at most `limit`. */
export function filterComponents(components, searchText, limit = 50) {
  const words = (searchText || '').toLowerCase().split(/\s+/).filter(Boolean);
  const matches = (components || []).filter((component) => {
    const name = (component.name || '').toLowerCase();
    return words.every((word) => name.includes(word));
  });
  return { matches: matches.slice(0, limit), total: matches.length };
}

function toItem(dependency, uses) {
  const id = uses ? dependency.refComponentId : dependency.componentId;
  const name = uses ? dependency.refComponentName : dependency.componentName;
  const type = uses ? dependency.refComponentType : dependency.componentType;
  const namespace = uses ? undefined : dependency.namespace;
  // Fields, validation rules, field sets, buttons and record types come back without their object.
  const object = uses ? dependency.refComponentObject : dependency.componentObject;
  const baseName = namespace ? `${namespace}__${name}` : name;
  return { id, name: object ? `${object}.${baseName}` : baseName, type };
}

// One entry per component (a Flow appears once even when several versions reference the subject),
// with the parts of the subject it touches ("via").
function collect(dependencies, uses) {
  const byKey = new Map();
  dependencies.forEach((dependency) => {
    const item = toItem(dependency, uses);
    const key = `${item.type}|${item.name}`;
    if (!byKey.has(key)) {
      byKey.set(key, { ...item, key, url: componentUrl(item.type, item.id, item.name), via: new Set() });
    }
    const entry = byKey.get(key);
    if (dependency.scope === 'field' && dependency.subjectName) entry.via.add(dependency.subjectName);
    if (dependency.scope === 'object') entry.via.add('the object');
  });
  return [...byKey.values()];
}

function groupByType(items) {
  const byType = new Map();
  items.forEach((item) => {
    if (!byType.has(item.type)) byType.set(item.type, []);
    byType.get(item.type).push({ ...item, viaText: [...item.via].sort().join(', ') });
  });
  return [...byType.entries()]
    .map(([type, typeItems]) => ({
      type,
      label: typeLabel(type),
      count: typeItems.length,
      items: typeItems.sort((a, b) => (a.name || '').localeCompare(b.name || ''))
    }))
    .sort((a, b) => a.label.localeCompare(b.label));
}

/**
 * Turns the Dependency API rows into the sections the tab shows.
 *
 * - "uses": one section, what the subject references.
 * - Field, "usedBy": what references the field, then what references its object without naming the
 *   field (the blind spot: a Flow creating records of the object breaks when the field becomes
 *   required, yet never mentions it).
 * - Anything else: one section, with "via" naming the fields touched when analysing an object.
 * @returns {Array} [{ key, title, description, count, groups: [{ type, label, count, items }] }]
 */
export function buildSections(dependencies, { typeKey, direction, subjectLabel, objectApiName }) {
  const uses = direction === 'uses';
  const rows = dependencies || [];
  if (uses) {
    const items = collect(rows, true);
    return [{ key: 'uses', title: `What ${subjectLabel} uses`, count: items.length, groups: groupByType(items) }];
  }
  if (typeKey === 'Field') {
    const fieldItems = collect(rows.filter((row) => row.scope === 'field'), false);
    const fieldKeys = new Set(fieldItems.map((item) => item.key));
    const objectItems = collect(rows.filter((row) => row.scope === 'object'), false).filter((item) => !fieldKeys.has(item.key));
    return [
      { key: 'field', title: `Reference ${subjectLabel}`, count: fieldItems.length, groups: groupByType(fieldItems) },
      {
        key: 'object',
        title: `Reference ${objectApiName} but not this field`,
        description:
          'These work with the object without naming the field. Check them before making the field required, adding a validation rule or changing its type: a Flow that creates records here would start failing.',
        count: objectItems.length,
        groups: groupByType(objectItems)
      }
    ];
  }
  const items = collect(rows, false);
  return [{ key: 'usedBy', title: `Where ${subjectLabel} is used`, count: items.length, groups: groupByType(items) }];
}

/** Narrows sections to items whose name, type or "via" contains the text; empty groups drop out. */
export function filterSections(sections, searchText) {
  const term = (searchText || '').trim().toLowerCase();
  if (!term) return sections;
  return sections.map((section) => {
    const groups = section.groups
      .map((group) => {
        const items = group.items.filter((item) => `${item.name} ${group.label} ${item.viaText}`.toLowerCase().includes(term));
        return { ...group, items, count: items.length };
      })
      .filter((group) => group.count > 0);
    return { ...section, groups, count: groups.reduce((sum, group) => sum + group.count, 0) };
  });
}

function csvCell(value) {
  const text = String(value ?? '');
  return /[";\n\r]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

export function buildSectionsCsv(sections) {
  const lines = [['Section', 'Type', 'Name', 'Via', 'Id'].join(';')];
  sections.forEach((section) =>
    section.groups.forEach((group) =>
      group.items.forEach((item) => lines.push([section.title, group.label, item.name, item.viaText, item.id].map(csvCell).join(';')))
    )
  );
  return lines.join('\n');
}
