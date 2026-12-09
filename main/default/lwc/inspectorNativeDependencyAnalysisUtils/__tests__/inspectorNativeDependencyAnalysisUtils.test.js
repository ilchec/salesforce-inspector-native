import {
  buildSections,
  buildSectionsCsv,
  componentUrl,
  fieldOptions,
  filterComponents,
  filterSections,
  METADATA_TYPES,
  typeLabel
} from 'c/inspectorNativeDependencyAnalysisUtils';

const flowRow = (version, subject, scope = 'field') => ({
  componentId: `301000000000${version}AAA`,
  componentName: 'Create Thing',
  componentType: 'Flow',
  refComponentId: '00N000000000001AAA',
  refComponentName: 'Rating',
  refComponentType: 'CustomField',
  scope,
  subjectName: subject
});
const classRow = {
  componentId: '01p000000000001AAA',
  componentName: 'ThingService',
  componentType: 'ApexClass',
  namespace: 'ns',
  refComponentId: '01I000000000001AAA',
  refComponentName: 'Thing',
  refComponentType: 'CustomObject',
  scope: 'object',
  subjectName: 'Thing__c'
};

describe('METADATA_TYPES', () => {
  it('starts with Object and Field and has no duplicates', () => {
    expect(METADATA_TYPES.slice(0, 2).map((t) => t.value)).toEqual(['Object', 'Field']);
    expect(new Set(METADATA_TYPES.map((t) => t.value)).size).toBe(METADATA_TYPES.length);
  });
});

describe('typeLabel', () => {
  it('names known, custom metadata and unknown types', () => {
    expect(typeLabel('Flow')).toBe('Flows');
    expect(typeLabel('Tab__mdt')).toBe('Custom Metadata Records (Tab__mdt)');
    expect(typeLabel('NavigationMenu')).toBe('Navigation Menu');
    expect(typeLabel(undefined)).toBe('Other');
  });
});

describe('componentUrl', () => {
  const id = '301000000000001AAA';
  it('opens Flows in Flow Builder and pages in App Builder', () => {
    expect(componentUrl('Flow', id)).toBe(`/builder_platform_interaction/flowBuilder.app?flowId=${id}`);
    expect(componentUrl('FlexiPage', '0M0000000000001')).toBe('/visualEditor/appBuilder.app?id=0M0000000000001');
  });

  it('opens objects in Object Manager, standard ones by name', () => {
    expect(componentUrl('CustomObject', '01I000000000001')).toBe('/lightning/setup/ObjectManager/01I000000000001/Details/view');
    expect(componentUrl('StandardEntity', 'Account', 'Account')).toBe('/lightning/setup/ObjectManager/Account/Details/view');
  });

  it('uses the type Setup page, or the generic one', () => {
    expect(componentUrl('ApexClass', '01p000000000001')).toBe('/lightning/setup/ApexClasses/page?address=%2F01p000000000001');
    expect(componentUrl('Layout', '00h000000000001')).toBe('/lightning/setup/SetupOneHome/page?address=%2F00h000000000001');
  });

  it('gives no link without a real Id', () => {
    expect(componentUrl('ApexClass', 'Account')).toBeUndefined();
    expect(componentUrl('ApexClass', undefined)).toBeUndefined();
  });
});

describe('fieldOptions and filterComponents', () => {
  it('marks standard fields', () => {
    expect(fieldOptions([{ apiName: 'Name', label: 'Name', isCustom: false }])[0].label).toBe('Name (Name) - standard');
  });

  it('matches every word, capped', () => {
    const components = [{ name: 'AccountService' }, { name: 'AccountServiceTest' }, { name: 'ContactService' }];
    expect(filterComponents(components, 'account test').matches.map((c) => c.name)).toEqual(['AccountServiceTest']);
    expect(filterComponents(components, '', 2)).toEqual({ matches: components.slice(0, 2), total: 3 });
  });
});

describe('buildSections', () => {
  it('splits a field analysis into field and object-only references, merging Flow versions', () => {
    const sections = buildSections([flowRow(1, 'Rating__c'), flowRow(2, 'Rating__c'), classRow], {
      typeKey: 'Field',
      direction: 'usedBy',
      subjectLabel: 'Thing__c.Rating__c',
      objectApiName: 'Thing__c'
    });
    expect(sections.map((s) => [s.key, s.count])).toEqual([
      ['field', 1],
      ['object', 1]
    ]);
    expect(sections[0].groups[0].items[0].name).toBe('Create Thing');
    expect(sections[1].groups[0].items[0].name).toBe('ns__ThingService');
    expect(sections[1].description).toMatch(/required/);
  });

  it('leaves components that name the field out of the object-only section', () => {
    const sections = buildSections([flowRow(1, 'Rating__c'), flowRow(1, 'Thing__c', 'object')], {
      typeKey: 'Field',
      direction: 'usedBy',
      subjectLabel: 'x',
      objectApiName: 'Thing__c'
    });
    expect(sections[1].count).toBe(0);
  });

  it('names the fields a component touches in a whole-object analysis', () => {
    const [section] = buildSections([flowRow(1, 'Rating__c'), flowRow(1, 'Thing__c', 'object')], {
      typeKey: 'Object',
      direction: 'usedBy',
      subjectLabel: 'Thing__c'
    });
    expect(section.groups[0].items[0].viaText).toBe('Rating__c, the object');
  });

  it('shows the referenced side for "uses"', () => {
    const [section] = buildSections([flowRow(1)], { typeKey: 'Flow', direction: 'uses', subjectLabel: 'Create Thing' });
    expect(section.title).toBe('What Create Thing uses');
    expect(section.groups[0]).toMatchObject({ label: 'Fields', count: 1 });
    expect(section.groups[0].items[0]).toMatchObject({ name: 'Rating', type: 'CustomField' });
  });

  it('names a field with its object, keeping same-named fields apart', () => {
    const contactLevel = { ...flowRow(1), refComponentObject: 'Contact', refComponentName: 'Level' };
    const leadLevel = { ...flowRow(1), refComponentId: '00N000000000002AAA', refComponentObject: 'Lead', refComponentName: 'Level' };
    const [section] = buildSections([contactLevel, leadLevel], { typeKey: 'Flow', direction: 'uses', subjectLabel: 'Create Thing' });
    expect(section.groups[0].items.map((item) => item.name)).toEqual(['Contact.Level', 'Lead.Level']);
  });
});

describe('filterSections and CSV', () => {
  const sections = buildSections([flowRow(1, 'Rating__c'), classRow], { typeKey: 'Object', direction: 'usedBy', subjectLabel: 'Thing__c' });

  it('filters by name, type or via and recounts', () => {
    const [filtered] = filterSections(sections, 'apex');
    expect(filtered.count).toBe(1);
    expect(filtered.groups[0].items[0].name).toBe('ns__ThingService');
    expect(filterSections(sections, '')).toBe(sections);
  });

  it('exports one line per component', () => {
    const lines = buildSectionsCsv(sections).split('\n');
    expect(lines[0]).toBe('Section;Type;Name;Via;Id');
    expect(lines).toHaveLength(3);
  });
});
