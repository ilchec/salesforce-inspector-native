import { createElement } from 'lwc';
import InspectorNativeErrorList from 'c/inspectorNativeErrorList';

function render(props) {
  const element = createElement('c-inspector-native-error-list', { is: InspectorNativeErrorList });
  Object.assign(element, props);
  document.body.appendChild(element);
  return element;
}

describe('c-inspector-native-error-list', () => {
  afterEach(() => {
    while (document.body.firstChild) document.body.removeChild(document.body.firstChild);
  });

  it('renders nothing without messages', () => {
    const element = render({ heading: 'Fix these', messages: [] });
    expect(element.shadowRoot.querySelector('.error-list')).toBeNull();
  });

  it('lists several messages as a numbered list', () => {
    const element = render({
      heading: 'Fix these fields before saving',
      messages: [
        { key: 'a', message: 'Row 1: Active — Complete this field.' },
        { key: 'b', message: 'Row 2: SLA — Complete this field.' }
      ]
    });
    const box = element.shadowRoot.querySelector('.error-list');
    expect(box.getAttribute('role')).toBe('alert');
    expect(box.textContent).toContain('Fix these fields before saving');
    const items = [...element.shadowRoot.querySelectorAll('ol li')].map((li) => li.textContent);
    expect(items).toEqual(['Row 1: Active — Complete this field.', 'Row 2: SLA — Complete this field.']);
  });

  it('shows a single message as a sentence, and accepts plain strings', () => {
    const element = render({ heading: 'Save failed', messages: ['Insufficient access'] });
    expect(element.shadowRoot.querySelector('ol')).toBeNull();
    expect(element.shadowRoot.querySelector('.error-list-single').textContent).toBe('Insufficient access');
  });
});
