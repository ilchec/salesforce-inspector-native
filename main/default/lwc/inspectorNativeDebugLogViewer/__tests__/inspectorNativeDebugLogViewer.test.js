import { createElement } from 'lwc';
import InspectorNativeDebugLogViewer from 'c/inspectorNativeDebugLogViewer';

const LOG_TEXT = [
  '67.0 APEX_CODE,FINEST;DB,INFO',
  '10:00:00.0 (1000000)|CODE_UNIT_STARTED|[EXTERNAL]|01p000000000001|AccountService.run()',
  '10:00:00.0 (2000000)|USER_DEBUG|[3]|DEBUG|hello there',
  '10:00:00.0 (3000000)|SOQL_EXECUTE_BEGIN|[4]|Aggregations:0|SELECT Id FROM Account',
  '10:00:00.0 (4000000)|SOQL_EXECUTE_END|[4]|Rows:2',
  '10:00:00.0 (5000000)|EXCEPTION_THROWN|[9]|System.QueryException: List has no rows',
  '10:00:00.0 (6000000)|CODE_UNIT_FINISHED|AccountService.run()'
].join('\n');

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

function render() {
  const element = createElement('c-inspector-native-debug-log-viewer', { is: InspectorNativeDebugLogViewer });
  element.log = { id: '07L1', userName: 'Ada Admin', operation: '/aura', status: 'Success', sizeBytes: 600, durationMs: 6, startTime: '2026-12-16T10:00:00.000Z' };
  element.text = LOG_TEXT;
  document.body.appendChild(element);
  return element;
}

describe('c-inspector-native-debug-log-viewer', () => {
  afterEach(() => {
    while (document.body.firstChild) document.body.removeChild(document.body.firstChild);
  });

  it('shows the errors, counts and sections of the log', () => {
    const element = render();
    const text = element.shadowRoot.textContent;
    expect(text).toContain('System.QueryException: List has no rows');
    expect(text).toContain('EXCEPTION_THROWN in AccountService.run() · Line 9');
    expect(text).toContain('Ada Admin');
    const tabs = [...element.shadowRoot.querySelectorAll('lightning-tab')].map((tab) => tab.label);
    expect(tabs).toEqual(['Overview', 'What ran', 'Debug output (1)', 'Queries and DML (1)', 'Full log']);
  });

  it('jumps to the line of an error in the full log', async () => {
    const element = render();
    element.shadowRoot.querySelector('.error-item lightning-button').click();
    await flush();
    expect(element.shadowRoot.querySelector('lightning-tabset').activeTabValue).toBe('log');
    const focused = element.shadowRoot.querySelector('[data-focused="true"]');
    expect(focused.textContent).toContain('EXCEPTION_THROWN');
    expect(focused.className).toContain('log-line_error');
  });

  it('filters the full log by text', async () => {
    const element = render();
    const search = element.shadowRoot.querySelector('lightning-input[data-name="search"]');
    search.dispatchEvent(new CustomEvent('change', { detail: { value: 'hello' } }));
    await flush();
    const lines = element.shadowRoot.querySelectorAll('.log-line');
    expect(lines).toHaveLength(1);
    expect(lines[0].textContent).toContain('USER_DEBUG');
    expect(element.shadowRoot.textContent).toContain('Lines 1–1 of 1 shown');
  });

  it('asks the tab to close', () => {
    const element = render();
    const handler = jest.fn();
    element.addEventListener('close', handler);
    element.shadowRoot.querySelector('lightning-button').click();
    expect(handler).toHaveBeenCalled();
  });
});
