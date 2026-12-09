import { createElement } from 'lwc';
import InspectorNativeChangeReview from 'c/inspectorNativeChangeReview';

const columns = [
  { key: 'who', label: 'Permission set' },
  { key: 'read', label: 'Read' }
];
const rows = [
  { key: 'a', issues: [], cells: [{ key: 'who', value: 'Sales' }, { key: 'read', oldValue: 'No', newValue: 'Yes' }] },
  { key: 'b', issues: ['Removes access.'], cells: [{ key: 'who', value: 'Support' }, { key: 'read', oldValue: 'Yes', newValue: 'No', problem: true }] }
];

function render() {
  const element = createElement('c-inspector-native-change-review', { is: InspectorNativeChangeReview });
  Object.assign(element, { columns, rows, noun: 'change' });
  document.body.appendChild(element);
  return element;
}

describe('c-inspector-native-change-review', () => {
  afterEach(() => {
    while (document.body.firstChild) document.body.removeChild(document.body.firstChild);
  });

  it('shows rows with issues first, with the issue list and red cells, and collapses the rest', () => {
    const element = render();
    const headers = [...element.shadowRoot.querySelectorAll('th')].map((th) => th.textContent);
    expect(headers).toEqual(['Permission set', 'Issues', 'Read']);
    const attention = element.shadowRoot.querySelectorAll('tr.review-row_attention');
    expect(attention).toHaveLength(1);
    expect(attention[0].textContent).toContain('Support');
    expect(attention[0].querySelector('ol li').textContent).toBe('Removes access.');
    expect(attention[0].querySelector('.review-cell_problem s').textContent).toBe('Yes');
    expect(element.shadowRoot.textContent).toContain('Looks fine: 1 change');
    expect(element.shadowRoot.textContent).not.toContain('Sales');
  });

  it('expands the rows that look fine', async () => {
    const element = render();
    element.shadowRoot.querySelector('.review-toggle').click();
    await Promise.resolve();
    expect(element.shadowRoot.textContent).toContain('Sales');
  });

  it('opens a short list of fine rows when nothing needs attention', () => {
    const element = createElement('c-inspector-native-change-review', { is: InspectorNativeChangeReview });
    Object.assign(element, { columns, rows: [rows[0]], noun: 'change' });
    document.body.appendChild(element);
    expect(element.shadowRoot.textContent).toContain('Sales');
    expect(element.shadowRoot.querySelector('.review-toggle').textContent).toContain('Hide');
  });

  it('keeps a long list of fine rows folded', () => {
    const many = Array.from({ length: 11 }, (_, index) => ({ ...rows[0], key: `r${index}` }));
    const element = createElement('c-inspector-native-change-review', { is: InspectorNativeChangeReview });
    Object.assign(element, { columns, rows: many, noun: 'change' });
    document.body.appendChild(element);
    expect(element.shadowRoot.textContent).toContain('Looks fine: 11 changes');
    expect(element.shadowRoot.textContent).not.toContain('Sales');
  });

  it('leaves out the Issues column when no row has issues', () => {
    const element = createElement('c-inspector-native-change-review', { is: InspectorNativeChangeReview });
    Object.assign(element, { columns, rows: [rows[0]], noun: 'change' });
    document.body.appendChild(element);
    const headers = [...element.shadowRoot.querySelectorAll('th')].map((th) => th.textContent);
    expect(headers).toEqual(['Permission set', 'Read']);
  });
});
