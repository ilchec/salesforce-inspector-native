import getChanges from '@salesforce/apex/InspectorNativeAuditLog.getChanges';
import getSetupAuditTrail from '@salesforce/apex/InspectorNativeAuditLog.getSetupAuditTrail';
import USER_ID from '@salesforce/user/Id';
import {
  buildChangesCsv,
  buildTrailCsv,
  filterChanges,
  filterTrail,
  parseDetails,
  sectionOptions,
  TOOLS
} from 'c/inspectorNativeAuditLogUtils';
import { loadPrefs, savePrefs } from 'c/inspectorNativePrefsUtils';
import { LightningElement } from 'lwc';

const MAX_RENDERED_ROWS = 500;
const STATUS_CLASS = {
  Succeeded: 'status-badge status-badge_ok',
  'Partly failed': 'status-badge status-badge_warn',
  Failed: 'status-badge status-badge_error'
};
const PREFS_KEY = 'auditLogs';
// Dates and search text aren't remembered: a saved date range would go stale.
const REMEMBERED = ['toolFilter', 'statusFilter', 'onlyMine', 'sectionFilter'];
const ID_PATTERN = /^[a-zA-Z0-9]{15}([a-zA-Z0-9]{3})?$/;

function isoDay(date) {
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60000);
  return local.toISOString().slice(0, 10);
}

function daysAgo(days) {
  const date = new Date();
  date.setDate(date.getDate() - days);
  return isoDay(date);
}

function errorMessage(error, fallback) {
  return error?.body?.message || error?.message || fallback;
}

/**
 * Audit Logs tab. "Inspector Changes" lists the saves made through this app's tools (the
 * Salesforce_Inspector_Native_Audit_Log__c records each tool writes with logChange); "Setup Audit
 * Trail" lists Salesforce's own Setup changes. Dates, tool, section and "only mine" are applied in
 * Apex; status and search text filter the loaded rows here.
 * @alias InspectorNativeAuditLogs
 * @extends LightningElement
 * @hideconstructor
 */
export default class InspectorNativeAuditLogs extends LightningElement {
  activeTab = 'changes';
  isLoading = false;

  changesFrom = daysAgo(30);
  changesTo = isoDay(new Date());
  toolFilter = '';
  statusFilter = '';
  changesSearch = '';
  onlyMine = false;
  changesError;
  changesTruncated = false;
  _changes = [];
  _changesLoaded = false;
  _expandedIds = new Set();

  trailFrom = daysAgo(7);
  trailTo = isoDay(new Date());
  trailMinDate = daysAgo(180);
  sectionFilter = '';
  trailSearch = '';
  trailError;
  trailTruncated = false;
  _trail = [];
  _trailLoaded = false;

  connectedCallback() {
    const defaults = {};
    REMEMBERED.forEach((name) => {
      defaults[name] = this[name];
    });
    Object.assign(this, loadPrefs(PREFS_KEY, defaults));
    this.loadChanges();
  }

  rememberPrefs() {
    const values = {};
    REMEMBERED.forEach((name) => {
      values[name] = this[name];
    });
    savePrefs(PREFS_KEY, values);
  }

  handleTabActive(event) {
    this.activeTab = event.target.value;
    if (this.activeTab === 'trail' && !this._trailLoaded) {
      this.loadTrail();
    }
  }

  loadChanges = async () => {
    this.isLoading = true;
    this.changesError = undefined;
    try {
      const page = await getChanges({
        fromDate: this.changesFrom || null,
        toDate: this.changesTo || null,
        tool: this.toolFilter || null,
        userId: this.onlyMine ? USER_ID : null
      });
      this._changes = page.rows;
      this.changesTruncated = page.isTruncated;
      this._expandedIds = new Set();
    } catch (error) {
      this._changes = [];
      this.changesError = errorMessage(error, 'Could not load the change log.');
    } finally {
      this._changesLoaded = true;
      this.isLoading = false;
    }
  };

  loadTrail = async () => {
    this.isLoading = true;
    this.trailError = undefined;
    try {
      const page = await getSetupAuditTrail({
        fromDate: this.trailFrom || null,
        toDate: this.trailTo || null,
        section: this.sectionFilter || null,
        userId: null
      });
      this._trail = page.rows;
      this.trailTruncated = page.isTruncated;
    } catch (error) {
      this._trail = [];
      this.trailError = errorMessage(error, 'Could not load the Setup Audit Trail.');
    } finally {
      this._trailLoaded = true;
      this.isLoading = false;
    }
  };

  // Filters applied in Apex reload; the others only re-filter what's loaded.
  handleChangesFilter(event) {
    const { name } = event.target.dataset;
    this[name] = event.target.type === 'checkbox' ? event.target.checked : event.detail.value;
    this.rememberPrefs();
    this.loadChanges();
  }

  handleTrailFilter(event) {
    this[event.target.dataset.name] = event.detail.value;
    this.rememberPrefs();
    this.loadTrail();
  }

  handleLocalFilter(event) {
    this[event.target.dataset.name] = event.detail.value ?? event.target.value;
    this.rememberPrefs();
  }

  handleToggleRow(event) {
    const { id } = event.currentTarget.dataset;
    const expanded = new Set(this._expandedIds);
    if (expanded.has(id)) expanded.delete(id);
    else expanded.add(id);
    this._expandedIds = expanded;
  }

  get toolOptions() {
    return [{ label: 'All tools', value: '' }, ...TOOLS.map((tool) => ({ label: tool, value: tool }))];
  }

  get statusOptions() {
    return [
      { label: 'All results', value: '' },
      { label: 'Succeeded', value: 'Succeeded' },
      { label: 'Partly failed', value: 'Partly failed' },
      { label: 'Failed', value: 'Failed' }
    ];
  }

  get sectionOptions() {
    return sectionOptions(this._trail, this.sectionFilter);
  }

  get filteredChanges() {
    return filterChanges(this._changes, { status: this.statusFilter, searchTerm: this.changesSearch });
  }

  get visibleChanges() {
    return this.filteredChanges.slice(0, MAX_RENDERED_ROWS).map((row) => {
      const isExpanded = this._expandedIds.has(row.id);
      return {
        ...row,
        isExpanded,
        detailKey: `${row.id}-detail`,
        toggleIcon: isExpanded ? 'utility:chevrondown' : 'utility:chevronright',
        toggleLabel: isExpanded ? 'Hide details' : 'Show details',
        userUrl: `/lightning/r/User/${row.userId}/view`,
        logUrl: `/lightning/r/${row.id}/view`,
        statusClass: STATUS_CLASS[row.status] ?? 'status-badge',
        resultText: row.failed ? `${row.succeeded} ok, ${row.failed} failed` : `${row.succeeded} ok`,
        items: isExpanded ? this.detailItems(row) : []
      };
    });
  }

  detailItems(row) {
    return parseDetails(row.details).map((item, index) => ({
      key: `${row.id}-${index}`,
      name: item.name || item.recordId || `Item ${index + 1}`,
      operation: item.operation,
      recordUrl: item.recordId && ID_PATTERN.test(item.recordId) ? `/lightning/r/${item.recordId}/view` : undefined,
      resultClass: item.success ? 'slds-text-color_success' : 'slds-text-color_error',
      resultText: item.success ? item.message || 'Done' : item.message || 'Failed'
    }));
  }

  get hasNoChanges() {
    return this._changesLoaded && this.filteredChanges.length === 0;
  }

  get changesCountText() {
    const shown = this.filteredChanges.length;
    const more = shown > MAX_RENDERED_ROWS ? ` (first ${MAX_RENDERED_ROWS} shown; export for all)` : '';
    return `${shown.toLocaleString()} change${shown === 1 ? '' : 's'}${more}`;
  }

  get filteredTrail() {
    return filterTrail(this._trail, { searchTerm: this.trailSearch });
  }

  get visibleTrail() {
    return this.filteredTrail.slice(0, MAX_RENDERED_ROWS).map((row) => ({ ...row, userUrl: `/lightning/r/User/${row.userId}/view` }));
  }

  get hasNoTrail() {
    return this._trailLoaded && this.filteredTrail.length === 0;
  }

  get trailCountText() {
    const shown = this.filteredTrail.length;
    const more = shown > MAX_RENDERED_ROWS ? ` (first ${MAX_RENDERED_ROWS} shown; export for all)` : '';
    return `${shown.toLocaleString()} Setup change${shown === 1 ? '' : 's'}${more}`;
  }

  download(csv, fileName) {
    const link = this.template.querySelector('[data-id="download-link"]');
    link.href = `data:text/csv;charset=utf-8,${encodeURIComponent(csv)}`;
    link.download = fileName;
    link.click();
  }

  handleExportChanges() {
    this.download(buildChangesCsv(this.filteredChanges), 'inspector_changes.csv');
  }

  handleExportTrail() {
    this.download(buildTrailCsv(this.filteredTrail), 'setup_audit_trail.csv');
  }
}
