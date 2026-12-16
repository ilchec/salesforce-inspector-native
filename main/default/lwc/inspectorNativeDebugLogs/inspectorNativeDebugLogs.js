import deleteAllLogs from '@salesforce/apex/InspectorNativeDebugLogs.deleteAllLogs';
import deleteLogs from '@salesforce/apex/InspectorNativeDebugLogs.deleteLogs';
import getLogBody from '@salesforce/apex/InspectorNativeDebugLogs.getLogBody';
import getLogs from '@salesforce/apex/InspectorNativeDebugLogs.getLogs';
import getLogSummaries from '@salesforce/apex/InspectorNativeDebugLogs.getLogSummaries';
import extendLogging from '@salesforce/apex/InspectorNativeTraceFlags.extendLogging';
import getLoggingState from '@salesforce/apex/InspectorNativeTraceFlags.getLoggingState';
import getTraceTargets from '@salesforce/apex/InspectorNativeTraceFlags.getTraceTargets';
import startLogging from '@salesforce/apex/InspectorNativeTraceFlags.startLogging';
import stopLogging from '@salesforce/apex/InspectorNativeTraceFlags.stopLogging';
import USER_ID from '@salesforce/user/Id';
import { logChange } from 'c/inspectorNativeAuditLogUtils';
import { describeWhatRan, filterLogs, formatBytes, formatDuration, formatTimeLeft, hasError, isErrorStatus, isOwnLog } from 'c/inspectorNativeDebugLogUtils';
import { loadPrefs, savePrefs } from 'c/inspectorNativePrefsUtils';
import { showToast } from 'c/inspectorNativeSharedUtils';
import LightningConfirm from 'lightning/confirm';
import { LightningElement } from 'lwc';

const TOOL = 'Debug Logs';
const MAX_RENDERED_ROWS = 500;
// Logs are summarized (read to find what ran) in the background, a batch at a time, newest first.
const SUMMARY_BATCH = 10;
const MAX_SUMMARIZED = 300;
const AUTO_REFRESH_MS = 15000;
const PREFS_KEY = 'debugLogs';
const REMEMBERED = ['debugLevelKey', 'minutes', 'errorsOnly', 'hideOwn', 'autoRefresh'];
const TARGET_TYPES = [
  { label: 'User', value: 'User' },
  { label: 'Apex class', value: 'ApexClass' },
  { label: 'Apex trigger', value: 'ApexTrigger' }
];
const DURATIONS = [
  { label: '15 minutes', value: '15' },
  { label: '30 minutes', value: '30' },
  { label: '1 hour', value: '60' },
  { label: '4 hours', value: '240' },
  { label: '8 hours', value: '480' },
  { label: '24 hours', value: '1439' }
];

function errorMessage(error, fallback) {
  return error?.body?.message || error?.message || fallback;
}

/**
 * Debug Logs tab. Turns logging on for a user (or sets log levels for an Apex class or trigger)
 * with a preset or existing debug level, lists the org's debug logs with what each one ran (read
 * from the log in the background), opens a log in c-inspector-native-debug-log-viewer, and
 * downloads or deletes logs. Logging changes and deletions go into the Audit Logs change log.
 * @alias InspectorNativeDebugLogs
 * @extends LightningElement
 * @hideconstructor
 */
export default class InspectorNativeDebugLogs extends LightningElement {
  isLoadingLogs = false;
  isLoadingState = false;
  isWorking = false;
  logsError;
  loggingError;

  // Logging
  flags = [];
  debugLevels = [];
  targetType = 'User';
  targetId = USER_ID;
  debugLevelKey = 'preset:SIN_Detailed';
  minutes = '60';
  _targetOptions = {};
  isLoadingTargets = false;

  // Logs
  _rows = [];
  _summaries = new Map();
  _page;
  userFilter = '';
  search = '';
  errorsOnly = false;
  hideOwn = true;
  autoRefresh = false;
  _selectedIds = new Set();
  _summaryRun = 0;
  _refreshTimer;

  // Viewer
  openLog;
  openLogText;
  isLoadingBody = false;

  connectedCallback() {
    const defaults = {};
    REMEMBERED.forEach((name) => {
      defaults[name] = this[name];
    });
    Object.assign(this, loadPrefs(PREFS_KEY, defaults));
    this.loadLoggingState();
    this.loadTargets('User');
    this.loadLogs();
    this.scheduleRefresh();
  }

  disconnectedCallback() {
    clearInterval(this._refreshTimer);
    this._summaryRun++;
  }

  rememberPrefs() {
    const values = {};
    REMEMBERED.forEach((name) => {
      values[name] = this[name];
    });
    savePrefs(PREFS_KEY, values);
  }

  // ------------------------------------------------------------ logging

  async loadLoggingState() {
    this.isLoadingState = true;
    this.loggingError = undefined;
    try {
      const state = await getLoggingState();
      this.flags = state.flags;
      this.debugLevels = state.debugLevels;
      if (!this.debugLevels.some((level) => level.key === this.debugLevelKey) && this.debugLevels.length) {
        this.debugLevelKey = this.debugLevels[0].key;
      }
    } catch (error) {
      this.loggingError = errorMessage(error, 'Could not load the trace flags.');
    } finally {
      this.isLoadingState = false;
    }
  }

  async loadTargets(type) {
    if (this._targetOptions[type]) return;
    this.isLoadingTargets = true;
    try {
      const options = await getTraceTargets({ targetType: type });
      this._targetOptions = { ...this._targetOptions, [type]: options.map((option) => ({ label: option.label, value: option.id })) };
    } catch (error) {
      this.loggingError = errorMessage(error, 'Could not load the list.');
    } finally {
      this.isLoadingTargets = false;
    }
  }

  get targetTypeOptions() {
    return TARGET_TYPES;
  }

  get targetOptions() {
    return this._targetOptions[this.targetType] ?? [];
  }

  get targetLabel() {
    return TARGET_TYPES.find((type) => type.value === this.targetType).label;
  }

  get isClassTarget() {
    return this.targetType !== 'User';
  }

  get debugLevelOptions() {
    return this.debugLevels.map((level) => ({ label: level.label, value: level.key, description: level.levels }));
  }

  get selectedLevelText() {
    return this.debugLevels.find((level) => level.key === this.debugLevelKey)?.levels;
  }

  get durationOptions() {
    return DURATIONS;
  }

  get flagRows() {
    const now = new Date();
    return this.flags.map((flag) => ({
      ...flag,
      timeLeft: formatTimeLeft(flag.expirationDate, now),
      typeText: flag.logType === 'CLASS_TRACING' ? `${flag.entityType}: log levels only` : flag.entityType
    }));
  }

  get hasFlags() {
    return this.flags.length > 0;
  }

  get isStartDisabled() {
    return this.isWorking || !this.targetId || !this.debugLevelKey;
  }

  handleTargetType(event) {
    this.targetType = event.detail.value;
    this.targetId = this.targetType === 'User' ? USER_ID : '';
    this.loadTargets(this.targetType);
  }

  handleLoggingField(event) {
    this[event.target.dataset.name] = event.detail.value;
    this.rememberPrefs();
  }

  handleLogMe() {
    this.targetType = 'User';
    this.targetId = USER_ID;
    this.start();
  }

  handleStart() {
    this.start();
  }

  async start() {
    const target = this.targetOptions.find((option) => option.value === this.targetId);
    const name = target?.label ?? 'me';
    const level = this.debugLevels.find((item) => item.key === this.debugLevelKey);
    await this.runLoggingChange('Turn on logging', name, async () => {
      const flagId = await startLogging({ tracedEntityId: this.targetId, debugLevelKey: this.debugLevelKey, minutes: Number(this.minutes) });
      return { recordId: flagId, message: `${level?.label ?? 'Debug level'} for ${DURATIONS.find((item) => item.value === this.minutes)?.label ?? `${this.minutes} minutes`}` };
    });
  }

  async handleExtend(event) {
    const flag = this.flags.find((item) => item.id === event.currentTarget.dataset.id);
    await this.runLoggingChange('Extend logging by 1 hour', flag.entityName, async () => {
      await extendLogging({ traceFlagId: flag.id, minutes: 60 });
      return { recordId: flag.id };
    });
  }

  async handleStop(event) {
    const flag = this.flags.find((item) => item.id === event.currentTarget.dataset.id);
    await this.runLoggingChange('Turn off logging', flag.entityName, async () => {
      await stopLogging({ traceFlagId: flag.id });
      return { recordId: flag.id };
    });
  }

  // Runs one trace flag change, records it in the change log and reloads the flags.
  async runLoggingChange(action, target, change) {
    this.isWorking = true;
    this.loggingError = undefined;
    let item = { name: target, operation: action, success: true };
    try {
      item = { ...item, ...(await change()) };
      showToast(this, action, target, 'success');
    } catch (error) {
      const message = errorMessage(error, `${action} failed.`);
      item = { ...item, success: false, message };
      this.loggingError = message;
    } finally {
      this.isWorking = false;
      logChange({ tool: TOOL, action, target, items: [item] });
      this.loadLoggingState();
    }
  }

  // ------------------------------------------------------------ logs

  loadLogs = async () => {
    this.isLoadingLogs = true;
    this.logsError = undefined;
    try {
      const page = await getLogs({ userId: null });
      this._page = page;
      this._rows = page.rows;
      const ids = new Set(page.rows.map((row) => row.id));
      this._selectedIds = new Set([...this._selectedIds].filter((id) => ids.has(id)));
      this.summarizeLogs();
    } catch (error) {
      this._rows = [];
      this.logsError = errorMessage(error, 'Could not load the debug logs.');
    } finally {
      this.isLoadingLogs = false;
    }
  };

  // Reads what each log ran, newest first, a batch at a time; a newer run (refresh, leaving the
  // tab) stops an older one.
  async summarizeLogs() {
    const run = ++this._summaryRun;
    const maxBytes = this._page?.maxSummaryBytes ?? 0;
    const pending = this._rows
      .filter((row) => !isOwnLog(row))
      .slice(0, MAX_SUMMARIZED)
      .filter((row) => !this._summaries.has(row.id) && row.sizeBytes <= maxBytes)
      .map((row) => row.id);
    for (let start = 0; start < pending.length; start += SUMMARY_BATCH) {
      if (run !== this._summaryRun) return;
      try {
        // eslint-disable-next-line no-await-in-loop
        const summaries = await getLogSummaries({ logIds: pending.slice(start, start + SUMMARY_BATCH) });
        const next = new Map(this._summaries);
        summaries.forEach((summary) => next.set(summary.id, summary));
        this._summaries = next;
      } catch {
        // A failed batch leaves those logs without a summary; the list still works.
        return;
      }
    }
  }

  scheduleRefresh() {
    clearInterval(this._refreshTimer);
    if (this.autoRefresh) {
      // eslint-disable-next-line @lwc/lwc/no-async-operation
      this._refreshTimer = setInterval(() => {
        if (!this.isLoadingLogs && !this.openLog) this.loadLogs();
      }, AUTO_REFRESH_MS);
    }
  }

  get rowsWithSummaries() {
    return this._rows.map((row) => ({ ...row, summary: this._summaries.get(row.id) }));
  }

  get filteredRows() {
    return filterLogs(this.rowsWithSummaries, { search: this.search, userId: this.userFilter, errorsOnly: this.errorsOnly, hideOwn: this.hideOwn });
  }

  get visibleRows() {
    const maxBytes = this._page?.maxSummaryBytes ?? 0;
    const maxViewBytes = this._page?.maxViewBytes ?? 0;
    return this.filteredRows.slice(0, MAX_RENDERED_ROWS).map((row) => {
      const whatRan = describeWhatRan(row);
      const summary = row.summary;
      const failed = hasError(row);
      let counts;
      if (summary && !summary.readError) {
        counts = `${summary.debugCount} debug · ${summary.soqlCount} SOQL · ${summary.dmlCount} DML`;
      }
      let note;
      if (summary?.readError) note = summary.readError;
      else if (!summary && row.sizeBytes > maxBytes) note = 'Too large to summarize';
      return {
        ...row,
        isSelected: this._selectedIds.has(row.id),
        selectLabel: `Select log from ${row.userName ?? 'unknown user'}`,
        whatRan: whatRan.title,
        whatRanMore: whatRan.more,
        whatRanTitle: summary?.codeUnits?.join('\n') ?? row.operation,
        isReading: !summary && row.sizeBytes <= maxBytes && !isOwnLog(row),
        counts,
        note,
        operationText: [row.operation, row.application !== 'Unknown' ? row.application : undefined].filter(Boolean).join(' · '),
        statusText: summary?.errorText && !isErrorStatus(row.status) ? `${row.status} (error caught)` : row.status,
        statusClass: failed ? 'status-badge status-badge_error' : 'status-badge status-badge_ok',
        errorText: summary?.errorText,
        sizeText: formatBytes(row.sizeBytes),
        durationText: formatDuration(row.durationMs),
        cannotOpen: row.sizeBytes > maxViewBytes,
        openTitle: row.sizeBytes <= maxViewBytes ? 'Open this log' : 'Too large to open here; download it'
      };
    });
  }

  get hasNoRows() {
    return !this.isLoadingLogs && this.filteredRows.length === 0;
  }

  get countText() {
    const shown = this.filteredRows.length;
    const more = shown > MAX_RENDERED_ROWS ? ` (first ${MAX_RENDERED_ROWS} shown)` : '';
    const own = this.hideOwn ? this.rowsWithSummaries.filter(isOwnLog).length : 0;
    const hidden = own ? ` · ${own.toLocaleString()} from this app hidden` : '';
    const truncated = this._page?.isTruncated ? ' · only the latest 1,000 are listed' : '';
    return `${shown.toLocaleString()} log${shown === 1 ? '' : 's'}${more}${hidden}${truncated}`;
  }

  get storageText() {
    if (!this._page) return '';
    const { totalCount, totalBytes, storageLimitBytes, isStorageEstimate } = this._page;
    const percent = storageLimitBytes ? Math.round((totalBytes / storageLimitBytes) * 100) : 0;
    const prefix = isStorageEstimate ? 'At least ' : '';
    return `${prefix}${totalCount.toLocaleString()} logs in the org use ${formatBytes(totalBytes)} of ${formatBytes(storageLimitBytes)} (${percent}%)`;
  }

  // Above 1,000 MB Salesforce stops accepting new trace flags, so warn well before.
  get storageClass() {
    const high = this._page && this._page.totalBytes >= this._page.storageLimitBytes * 0.8;
    return high ? 'slds-text-color_error' : '';
  }

  get userOptions() {
    const users = new Map();
    this._rows.forEach((row) => users.set(row.userId, row.userName ?? row.userId));
    return [{ label: 'All users', value: '' }, ...[...users.entries()].sort((a, b) => a[1].localeCompare(b[1])).map(([value, label]) => ({ label, value }))];
  }

  get selectedCount() {
    return this._selectedIds.size;
  }

  get hasNoSelection() {
    return this._selectedIds.size === 0 || this.isWorking;
  }

  get deleteSelectedLabel() {
    return this._selectedIds.size ? `Delete selected (${this._selectedIds.size})` : 'Delete selected';
  }

  get isAllVisibleSelected() {
    const rows = this.visibleRows;
    return rows.length > 0 && rows.every((row) => this._selectedIds.has(row.id));
  }

  get isDeleteAllDisabled() {
    return this.isWorking || this._rows.length === 0;
  }

  get deleteAllLabel() {
    return this.userFilter ? "Delete this user's logs" : 'Delete all logs';
  }

  handleFilter(event) {
    const { name } = event.target.dataset;
    this[name] = event.target.type === 'checkbox' || event.target.type === 'toggle' ? event.target.checked : event.detail.value;
    this.rememberPrefs();
    if (name === 'autoRefresh') this.scheduleRefresh();
  }

  handleSelect(event) {
    const { id } = event.target.dataset;
    const selected = new Set(this._selectedIds);
    if (event.target.checked) selected.add(id);
    else selected.delete(id);
    this._selectedIds = selected;
  }

  handleSelectAll(event) {
    const selected = new Set(this._selectedIds);
    this.visibleRows.forEach((row) => (event.target.checked ? selected.add(row.id) : selected.delete(row.id)));
    this._selectedIds = selected;
  }

  async handleDeleteSelected() {
    const ids = [...this._selectedIds];
    const confirmed = await LightningConfirm.open({
      message: `Delete ${ids.length} debug log${ids.length === 1 ? '' : 's'}? This can't be undone.`,
      label: 'Delete debug logs',
      theme: 'warning'
    });
    if (!confirmed) return;
    await this.runDelete('Delete debug logs', `${ids.length} selected`, () => deleteLogs({ logIds: ids }));
    this._selectedIds = new Set();
  }

  async handleDeleteAll() {
    const userName = this.userOptions.find((option) => option.value === this.userFilter)?.label;
    const scope = this.userFilter ? `all of ${userName}'s debug logs` : 'every debug log in the org, from all users';
    const confirmed = await LightningConfirm.open({ message: `Delete ${scope}? This can't be undone.`, label: 'Delete debug logs', theme: 'warning' });
    if (!confirmed) return;
    await this.runDelete('Delete all debug logs', this.userFilter ? userName : 'All users', async () => {
      const total = { deleted: 0, failed: 0, messages: [] };
      let result;
      do {
        // eslint-disable-next-line no-await-in-loop
        result = await deleteAllLogs({ userId: this.userFilter || null });
        total.deleted += result.deleted;
        total.failed += result.failed;
        total.messages.push(...result.messages);
      } while (result.hasMore && result.deleted > 0);
      return total;
    });
  }

  async runDelete(action, target, remove) {
    this.isWorking = true;
    this.logsError = undefined;
    try {
      const result = await remove();
      const failedText = result.failed ? `, ${result.failed} not deleted: ${[...new Set(result.messages)].join(' ')}` : '';
      showToast(this, action, `${result.deleted} deleted${failedText}`, result.failed ? 'warning' : 'success');
      logChange({
        tool: TOOL,
        action,
        target,
        summary: `${action}: ${result.deleted} deleted${result.failed ? `, ${result.failed} failed` : ''}`,
        items: [{ name: target, operation: 'Delete', success: !result.failed, message: result.failed ? failedText.slice(2) : `${result.deleted} deleted` }]
      });
    } catch (error) {
      this.logsError = errorMessage(error, 'Deleting the logs failed.');
      logChange({ tool: TOOL, action, target, items: [{ name: target, operation: 'Delete', success: false, message: this.logsError }] });
    } finally {
      this.isWorking = false;
      this.loadLogs();
    }
  }

  // ------------------------------------------------------------ viewer

  async handleOpen(event) {
    const row = this._rows.find((item) => item.id === event.currentTarget.dataset.id);
    this.isLoadingBody = true;
    this.logsError = undefined;
    try {
      this.openLogText = await getLogBody({ logId: row.id });
      this.openLog = row;
    } catch (error) {
      this.logsError = errorMessage(error, 'Could not open the log.');
    } finally {
      this.isLoadingBody = false;
    }
  }

  handleCloseViewer() {
    this.openLog = undefined;
    this.openLogText = undefined;
  }

  // Auto refresh reloads quietly; the spinner shows for the first load and for actions.
  get isBusy() {
    return (this.isLoadingLogs && !this._page) || this.isLoadingBody || this.isWorking;
  }
}
