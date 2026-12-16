import { eventCategory, filterEntries, formatBytes, formatDuration, parseLog } from 'c/inspectorNativeDebugLogUtils';
import { api, LightningElement } from 'lwc';

const PAGE_SIZE = 1000;
// Lines shown above an entry opened with "Show in log".
const CONTEXT_BEFORE = 50;
const CATEGORY_OPTIONS = [
  { label: 'All events', value: '' },
  { label: 'Errors', value: 'error' },
  { label: 'Debug statements', value: 'debug' },
  { label: 'SOQL and SOSL', value: 'soql' },
  { label: 'DML', value: 'dml' },
  { label: 'Code units', value: 'unit' },
  { label: 'Callouts', value: 'callout' }
];

/**
 * One debug log, readable: an overview (errors and limit use first), what ran (the code units as a
 * tree, with time and query/DML counts), debug output, queries (repeated ones first) and DML, and
 * the full log with search and event filters. "Show in log" on any item jumps to its line.
 * @alias InspectorNativeDebugLogViewer
 * @extends LightningElement
 * @hideconstructor
 */
export default class InspectorNativeDebugLogViewer extends LightningElement {
  /** The log row: id, userName, startTime, operation, status, sizeBytes, durationMs. */
  @api log;

  activeTab = 'overview';
  search = '';
  category = '';
  eventFilter = '';
  windowStart = 0;
  windowSize = PAGE_SIZE;
  focusLineNumber;
  _text = '';
  _parsed = parseLog('');
  _scrollPending = false;

  /** The log's text. */
  @api
  get text() {
    return this._text;
  }
  set text(value) {
    this._text = value ?? '';
    this._parsed = parseLog(this._text);
    this.windowStart = 0;
    this.focusLineNumber = undefined;
  }

  renderedCallback() {
    if (!this._scrollPending) return;
    const line = this.template.querySelector('[data-focused="true"]');
    if (line) {
      this._scrollPending = false;
      line.scrollIntoView?.({ block: 'center' });
    }
  }

  // ------------------------------------------------------------ overview

  get startTime() {
    return this.log?.startTime;
  }

  get facts() {
    const parsed = this._parsed;
    return [
      { label: 'User', value: this.log?.userName },
      { label: 'Operation', value: this.log?.operation },
      { label: 'Status', value: this.log?.status },
      { label: 'Duration', value: formatDuration(this.log?.durationMs ?? parsed.totalMs) },
      { label: 'Size', value: formatBytes(this.log?.sizeBytes ?? this._text.length) },
      { label: 'Lines', value: parsed.entries.length.toLocaleString() },
      { label: 'API version', value: parsed.apiVersion }
    ].filter((fact) => fact.value);
  }

  get levels() {
    return this._parsed.levels.map((level) => ({ key: level.category, text: `${level.category}: ${level.level}` }));
  }

  get isTruncated() {
    return this._parsed.isTruncated;
  }

  get errors() {
    return this._parsed.errors.map((error) => ({ ...error, lineText: error.line ? `Line ${error.line}` : '' }));
  }

  get hasErrors() {
    return this._parsed.errors.length > 0;
  }

  get limits() {
    return this._parsed.limits.map((block) => ({
      ...block,
      title: block.namespace === 'default' ? 'Limits used' : `Limits used by ${block.namespace}`,
      rows: block.rows.map((row) => ({
        ...row,
        key: `${block.namespace}-${row.name}`,
        barStyle: `width: ${Math.min(row.percent, 100)}%`,
        barClass: row.isHigh ? 'limit-bar limit-bar_high' : 'limit-bar',
        usedText: `${row.used.toLocaleString()} of ${row.max.toLocaleString()}`
      }))
    }));
  }

  get hasLimits() {
    return this._parsed.limits.length > 0;
  }

  get counts() {
    const parsed = this._parsed;
    return [
      { key: 'units', label: 'Code units', value: parsed.codeUnits.length },
      { key: 'debug', label: 'Debug statements', value: parsed.debugs.length },
      { key: 'soql', label: 'Queries', value: parsed.queries.length },
      { key: 'dml', label: 'DML statements', value: parsed.dmls.length },
      { key: 'errors', label: 'Errors', value: parsed.errors.length }
    ];
  }

  // ------------------------------------------------------------ sections

  get codeUnits() {
    return this._parsed.codeUnits.map((unit) => ({
      ...unit,
      nameStyle: `padding-left: ${unit.depth * 1.25}rem`,
      timeText: unit.isOpen ? `${formatDuration(unit.ms)} (not finished)` : formatDuration(unit.ms),
      rowClass: unit.errors ? 'row-error' : ''
    }));
  }

  get hasCodeUnits() {
    return this._parsed.codeUnits.length > 0;
  }

  get debugs() {
    return this._parsed.debugs;
  }

  get hasDebugs() {
    return this._parsed.debugs.length > 0;
  }

  get debugTabLabel() {
    return `Debug output (${this._parsed.debugs.length})`;
  }

  get queryTabLabel() {
    return `Queries and DML (${this._parsed.queries.length + this._parsed.dmls.length})`;
  }

  get queryGroups() {
    return this._parsed.queryGroups.map((group) => ({
      ...group,
      msText: formatDuration(group.ms),
      countClass: group.count > 1 ? 'repeat-count repeat-count_warn' : 'repeat-count'
    }));
  }

  get hasQueries() {
    return this._parsed.queries.length > 0;
  }

  get hasRepeatedQueries() {
    return this._parsed.queryGroups.some((group) => group.count > 1);
  }

  get dmls() {
    return this._parsed.dmls.map((dml) => ({ ...dml, msText: dml.ms === undefined ? '' : formatDuration(dml.ms) }));
  }

  get hasDmls() {
    return this._parsed.dmls.length > 0;
  }

  // ------------------------------------------------------------ full log

  get categoryOptions() {
    return CATEGORY_OPTIONS;
  }

  get eventOptions() {
    return [{ label: 'Any event', value: '' }, ...this._parsed.eventCounts.map((item) => ({ label: `${item.event} (${item.count})`, value: item.event }))];
  }

  get filteredEntries() {
    return filterEntries(this._parsed.entries, { search: this.search, event: this.eventFilter, category: this.category });
  }

  get visibleEntries() {
    return this.filteredEntries.slice(this.windowStart, this.windowStart + this.windowSize).map((entry) => {
      const isFocused = entry.lineNumber === this.focusLineNumber;
      return {
        key: entry.lineNumber,
        lineNumber: entry.lineNumber,
        time: entry.time,
        event: entry.event,
        detail: entry.detail,
        isFocused: isFocused ? 'true' : 'false',
        rowClass: `log-line log-line_${eventCategory(entry.event)}${isFocused ? ' log-line_focused' : ''}`
      };
    });
  }

  get entryCountText() {
    const total = this.filteredEntries.length;
    if (!total) return 'No lines match.';
    const from = this.windowStart + 1;
    const to = Math.min(this.windowStart + this.windowSize, total);
    return `Lines ${from.toLocaleString()}–${to.toLocaleString()} of ${total.toLocaleString()} shown`;
  }

  get hasEarlier() {
    return this.windowStart > 0;
  }

  get hasLater() {
    return this.windowStart + this.windowSize < this.filteredEntries.length;
  }

  handleLogFilter(event) {
    this[event.target.dataset.name] = event.detail.value ?? event.target.value;
    this.windowStart = 0;
    this.windowSize = PAGE_SIZE;
    this.focusLineNumber = undefined;
  }

  handleShowEarlier() {
    const start = Math.max(0, this.windowStart - PAGE_SIZE);
    this.windowSize += this.windowStart - start;
    this.windowStart = start;
  }

  handleShowLater() {
    this.windowSize += PAGE_SIZE;
  }

  handleClearFilters() {
    this.search = '';
    this.category = '';
    this.eventFilter = '';
    this.windowStart = 0;
    this.windowSize = PAGE_SIZE;
  }

  /** Opens the full log at the clicked item's line, with the filters cleared. */
  handleShowInLog(event) {
    const lineNumber = Number(event.currentTarget.dataset.line);
    this.search = '';
    this.category = '';
    this.eventFilter = '';
    const index = this._parsed.entries.findIndex((entry) => entry.lineNumber === lineNumber);
    this.windowStart = Math.max(0, index - CONTEXT_BEFORE);
    this.windowSize = PAGE_SIZE;
    this.focusLineNumber = lineNumber;
    this._scrollPending = true;
    this.activeTab = 'log';
  }

  handleTabActive(event) {
    this.activeTab = event.target.value;
  }

  handleClose() {
    this.dispatchEvent(new CustomEvent('close'));
  }

  handleDownload() {
    const link = this.template.querySelector('[data-id="download-link"]');
    link.href = `data:text/plain;charset=utf-8,${encodeURIComponent(this._text)}`;
    link.download = `debug-log-${this.log?.id ?? 'log'}.log`;
    link.click();
  }
}
