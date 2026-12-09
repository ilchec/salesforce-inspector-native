import { createElement } from 'lwc';
import InspectorNativeSearchSelect from 'c/inspectorNativeSearchSelect';
import { filterOptions } from '../filterOptions';

const OPTIONS = [
  { label: 'Account (Account)', value: 'Account' },
  { label: 'Contact (Contact)', value: 'Contact' },
  { label: 'Account Contact Role (AccountContactRole)', value: 'AccountContactRole' },
  { label: 'Opportunity (Opportunity)', value: 'Opportunity' }
];

const flush = () => Promise.resolve().then(() => Promise.resolve());

function build(props = {}) {
  const element = createElement('c-inspector-native-search-select', { is: InspectorNativeSearchSelect });
  Object.assign(element, { label: 'Object', options: OPTIONS, ...props });
  document.body.appendChild(element);
  return element;
}

const input = (element) => element.shadowRoot.querySelector('input');
const optionLabels = (element) =>
  [...element.shadowRoot.querySelectorAll('li[role="option"]')].map((li) => li.querySelector('.slds-truncate').textContent);

async function type(element, text) {
  input(element).dispatchEvent(new CustomEvent('focus'));
  await flush();
  input(element).value = text;
  input(element).dispatchEvent(new CustomEvent('input'));
  await flush();
}

describe('c-inspector-native-search-select', () => {
  afterEach(() => {
    while (document.body.firstChild) document.body.removeChild(document.body.firstChild);
  });

  it('shows the selected option label', async () => {
    const element = build({ value: 'Contact' });
    await flush();
    expect(input(element).value).toBe('Contact (Contact)');
  });

  it('shows a value that is not one of the options', async () => {
    const element = build({ value: 'Transport' });
    await flush();
    expect(input(element).value).toBe('Transport');
  });

  it('narrows the list as you type, labels starting with the text first', async () => {
    const element = build();
    await type(element, 'acc');
    expect(optionLabels(element)).toEqual(['Account (Account)', 'Account Contact Role (AccountContactRole)']);
  });

  it('picks the highlighted entry with Enter and fires change', async () => {
    const element = build();
    const handler = jest.fn();
    element.addEventListener('change', handler);
    await type(element, 'opp');
    input(element).dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    await flush();
    expect(handler).toHaveBeenCalledTimes(1);
    expect(handler.mock.calls[0][0].detail.value).toBe('Opportunity');
    expect(element.value).toBe('Opportunity');
    expect(element.shadowRoot.querySelector('ul')).toBeNull();
  });

  it('moves through the list with the arrow keys', async () => {
    const element = build();
    const handler = jest.fn();
    element.addEventListener('change', handler);
    await type(element, 'acc');
    input(element).dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown' }));
    input(element).dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    await flush();
    expect(handler.mock.calls[0][0].detail.value).toBe('AccountContactRole');
  });

  it('picks an entry on click', async () => {
    const element = build();
    const handler = jest.fn();
    element.addEventListener('change', handler);
    await type(element, 'cont');
    element.shadowRoot.querySelector('li[data-value="Contact"]').dispatchEvent(new CustomEvent('mousedown'));
    await flush();
    expect(handler.mock.calls[0][0].detail.value).toBe('Contact');
  });

  it('says when nothing matches', async () => {
    const element = build();
    await type(element, 'zzz');
    expect(element.shadowRoot.textContent).toContain('No matches.');
  });

  it('reports a missing required value', async () => {
    const element = build({ required: true });
    expect(element.checkValidity()).toBe(false);
    expect(element.reportValidity()).toBe(false);
    await flush();
    expect(element.shadowRoot.querySelector('.slds-form-element__help').textContent).toBe('Complete this field.');
    element.value = 'Account';
    expect(element.reportValidity()).toBe(true);
  });
});

describe('filterOptions', () => {
  it('matches every word against label and value', () => {
    expect(filterOptions(OPTIONS, 'contact role', 10).matches.map((o) => o.value)).toEqual(['AccountContactRole']);
    expect(filterOptions(OPTIONS, 'accountcontactrole', 10).total).toBe(1);
  });

  it('limits the list but counts every match', () => {
    const { matches, total } = filterOptions(OPTIONS, '', 2);
    expect(matches).toHaveLength(2);
    expect(total).toBe(4);
  });
});
