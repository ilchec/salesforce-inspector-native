import { createElement } from 'lwc';
import InspectorNativeDebugLogs from 'c/inspectorNativeDebugLogs';
import getLogs from '@salesforce/apex/InspectorNativeDebugLogs.getLogs';
import getLogSummaries from '@salesforce/apex/InspectorNativeDebugLogs.getLogSummaries';
import getLogBody from '@salesforce/apex/InspectorNativeDebugLogs.getLogBody';
import deleteLogs from '@salesforce/apex/InspectorNativeDebugLogs.deleteLogs';
import getLoggingState from '@salesforce/apex/InspectorNativeTraceFlags.getLoggingState';
import getTraceTargets from '@salesforce/apex/InspectorNativeTraceFlags.getTraceTargets';
import startLogging from '@salesforce/apex/InspectorNativeTraceFlags.startLogging';
import stopLogging from '@salesforce/apex/InspectorNativeTraceFlags.stopLogging';
import recordChange from '@salesforce/apex/InspectorNativeAuditLog.recordChange';
import LightningConfirm from 'lightning/confirm';

jest.mock('@salesforce/apex/InspectorNativeDebugLogs.getLogs', () => ({ default: jest.fn() }), { virtual: true });
jest.mock('@salesforce/apex/InspectorNativeDebugLogs.getLogSummaries', () => ({ default: jest.fn() }), { virtual: true });
jest.mock('@salesforce/apex/InspectorNativeDebugLogs.getLogBody', () => ({ default: jest.fn() }), { virtual: true });
jest.mock('@salesforce/apex/InspectorNativeDebugLogs.deleteLogs', () => ({ default: jest.fn() }), { virtual: true });
jest.mock('@salesforce/apex/InspectorNativeDebugLogs.deleteAllLogs', () => ({ default: jest.fn() }), { virtual: true });
jest.mock('@salesforce/apex/InspectorNativeTraceFlags.getLoggingState', () => ({ default: jest.fn() }), { virtual: true });
jest.mock('@salesforce/apex/InspectorNativeTraceFlags.getTraceTargets', () => ({ default: jest.fn() }), { virtual: true });
jest.mock('@salesforce/apex/InspectorNativeTraceFlags.startLogging', () => ({ default: jest.fn() }), { virtual: true });
jest.mock('@salesforce/apex/InspectorNativeTraceFlags.extendLogging', () => ({ default: jest.fn() }), { virtual: true });
jest.mock('@salesforce/apex/InspectorNativeTraceFlags.stopLogging', () => ({ default: jest.fn() }), { virtual: true });
jest.mock('@salesforce/apex/InspectorNativeAuditLog.recordChange', () => ({ default: jest.fn() }), { virtual: true });
jest.mock('@salesforce/user/Id', () => ({ default: '005000000000001AAA' }), { virtual: true });

const PAGE = {
  rows: [
    { id: '07L1', userId: '005000000000001AAA', userName: 'Ada Admin', operation: '/aura', application: 'Browser', status: 'Success', sizeBytes: 2000, durationMs: 42, startTime: '2026-12-16T10:00:00.000Z', downloadUrl: 'https://x/servlet/servlet.FileDownload?file=07L1' },
    { id: '07L2', userId: '005000000000002AAA', userName: 'Bob Builder', operation: 'Api', application: 'Unknown', status: 'Assertion Failed', sizeBytes: 9000000, durationMs: 1300, startTime: '2026-12-16T09:00:00.000Z', downloadUrl: 'https://x/servlet/servlet.FileDownload?file=07L2' }
  ],
  isTruncated: false,
  totalCount: 2,
  totalBytes: 9002000,
  storageLimitBytes: 1048576000,
  maxViewBytes: 3000000,
  maxSummaryBytes: 2000000
};
const STATE = {
  flags: [{ id: '7tf1', tracedEntityId: '005000000000001AAA', entityName: 'Ada Admin', entityType: 'User', logType: 'USER_DEBUG', debugLevelName: 'Inspector Native: Detailed', expirationDate: new Date(Date.now() + 45 * 60000).toISOString() }],
  debugLevels: [
    { key: 'preset:SIN_Detailed', label: 'Inspector Native: Detailed', levels: 'Apex FINEST', isPreset: true },
    { key: '7dl1', label: 'SFDC_DevConsole', levels: 'Apex FINEST', isPreset: false }
  ]
};
const LOG_TEXT = '67.0 APEX_CODE,FINEST\n10:00:00.0 (1000)|CODE_UNIT_STARTED|[EXTERNAL]|01p000000000001|AccountService.run()\n10:00:00.0 (2000)|USER_DEBUG|[3]|DEBUG|hi';

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

async function render() {
  const element = createElement('c-inspector-native-debug-logs', { is: InspectorNativeDebugLogs });
  document.body.appendChild(element);
  await flush();
  await flush();
  return element;
}

const rowsText = (element) => [...element.shadowRoot.querySelectorAll('tbody tr')].map((row) => row.textContent);

describe('c-inspector-native-debug-logs', () => {
  beforeEach(() => {
    localStorage.clear();
    getLogs.mockResolvedValue(PAGE);
    getLogSummaries.mockResolvedValue([{ id: '07L1', codeUnits: ['AccountService.run()', 'ContactTrigger on Contact trigger event BeforeInsert'], codeUnitCount: 3, errorText: null, debugCount: 1, soqlCount: 2, dmlCount: 0 }]);
    getLoggingState.mockResolvedValue(STATE);
    getTraceTargets.mockResolvedValue([{ id: '005000000000001AAA', label: 'Ada Admin (ada@example.com)' }]);
    recordChange.mockResolvedValue('a00');
  });

  afterEach(() => {
    while (document.body.firstChild) document.body.removeChild(document.body.firstChild);
    jest.clearAllMocks();
  });

  it('lists logs with what ran, read in the background, and the storage used', async () => {
    const element = await render();
    expect(getLogSummaries).toHaveBeenCalledWith({ logIds: ['07L1'] });
    const rows = rowsText(element);
    expect(rows.some((text) => text.includes('AccountService.run(), ContactTrigger on Contact trigger event BeforeInsert') && text.includes('+1 more') && text.includes('1 debug · 2 SOQL · 0 DML'))).toBe(true);
    expect(rows.some((text) => text.includes('Bob Builder') && text.includes('Too large to summarize') && text.includes('Assertion Failed'))).toBe(true);
    expect(element.shadowRoot.textContent).toContain('2 logs in the org use 8.6 MB of 1000.0 MB (1%)');
  });

  it("hides this app's own logs until asked, without reading them", async () => {
    getLogs.mockResolvedValue({ ...PAGE, rows: [...PAGE.rows, { ...PAGE.rows[0], id: '07L3', operation: '/apex/inspectornativesessionid' }] });
    const element = await render();
    expect(element.shadowRoot.textContent).toContain('2 logs · 1 from this app hidden');
    expect(getLogSummaries).toHaveBeenCalledWith({ logIds: ['07L1'] });
    const checkbox = element.shadowRoot.querySelector('[data-name="hideOwn"]');
    checkbox.type = 'checkbox';
    checkbox.checked = false;
    checkbox.dispatchEvent(new CustomEvent('change', { detail: {} }));
    await flush();
    expect(element.shadowRoot.textContent).toContain('3 logs');
    expect(rowsText(element).some((text) => text.includes('/apex/inspectornativesessionid'))).toBe(true);
  });

  it('shows who is being traced and the time left', async () => {
    const element = await render();
    const flagRow = rowsText(element).find((text) => text.includes('Inspector Native: Detailed'));
    expect(flagRow).toContain('Ada Admin');
    expect(flagRow).toMatch(/4[45] min left/);
  });

  it('starts logging for the chosen user and records it in the change log', async () => {
    startLogging.mockResolvedValue('7tf2');
    const element = await render();
    const button = [...element.shadowRoot.querySelectorAll('lightning-button')].find((item) => item.label === 'Start logging');
    button.click();
    await flush();
    await flush();
    expect(startLogging).toHaveBeenCalledWith({ tracedEntityId: '005000000000001AAA', debugLevelKey: 'preset:SIN_Detailed', minutes: 60 });
    expect(JSON.parse(recordChange.mock.calls[0][0].entryJson)).toMatchObject({
      tool: 'Debug Logs',
      action: 'Turn on logging',
      target: 'Ada Admin (ada@example.com)',
      items: [{ recordId: '7tf2', success: true }]
    });
    expect(getLoggingState).toHaveBeenCalledTimes(2);
  });

  it('turns logging off', async () => {
    stopLogging.mockResolvedValue();
    const element = await render();
    [...element.shadowRoot.querySelectorAll('lightning-button')].find((item) => item.label === 'Turn off').click();
    await flush();
    expect(stopLogging).toHaveBeenCalledWith({ traceFlagId: '7tf1' });
  });

  it('shows an API error from the trace flags', async () => {
    getLoggingState.mockRejectedValue({ body: { message: 'Insufficient privileges' } });
    const element = await render();
    expect(element.shadowRoot.textContent).toContain('Insufficient privileges');
  });

  it('filters to errors only', async () => {
    const element = await render();
    const checkbox = [...element.shadowRoot.querySelectorAll('lightning-input')].find((item) => item.label === 'Only errors');
    checkbox.checked = true;
    checkbox.dispatchEvent(new CustomEvent('change'));
    await flush();
    const rows = rowsText(element).filter((text) => text.includes('Ada Admin') || text.includes('Bob Builder'));
    expect(rows.some((text) => text.includes('Bob Builder'))).toBe(true);
    expect(rows.some((text) => text.includes('AccountService'))).toBe(false);
  });

  it('deletes the selected logs after confirming', async () => {
    LightningConfirm.open = jest.fn().mockResolvedValue(true);
    deleteLogs.mockResolvedValue({ deleted: 1, failed: 0, messages: [], hasMore: false });
    const element = await render();
    const select = element.shadowRoot.querySelector('lightning-input[data-id="07L1"]');
    select.checked = true;
    select.dispatchEvent(new CustomEvent('change'));
    await flush();
    [...element.shadowRoot.querySelectorAll('lightning-button')].find((item) => item.label === 'Delete selected (1)').click();
    await flush();
    await flush();
    expect(deleteLogs).toHaveBeenCalledWith({ logIds: ['07L1'] });
    expect(getLogs).toHaveBeenCalledTimes(2);
  });

  it('opens a log in the viewer and goes back', async () => {
    getLogBody.mockResolvedValue(LOG_TEXT);
    const element = await render();
    element.shadowRoot.querySelector('lightning-button-icon[data-id="07L1"]').click();
    await flush();
    await flush();
    const viewer = element.shadowRoot.querySelector('c-inspector-native-debug-log-viewer');
    expect(getLogBody).toHaveBeenCalledWith({ logId: '07L1' });
    expect(viewer.text).toBe(LOG_TEXT);
    viewer.dispatchEvent(new CustomEvent('close'));
    await flush();
    expect(element.shadowRoot.querySelector('c-inspector-native-debug-log-viewer')).toBeNull();
  });

  it("disables opening a log that's too large", async () => {
    const element = await render();
    expect(element.shadowRoot.querySelector('lightning-button-icon[data-id="07L2"]').disabled).toBe(true);
  });
});
