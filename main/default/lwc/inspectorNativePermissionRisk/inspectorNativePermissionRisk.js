import getRiskReport from '@salesforce/apex/InspectorNativePermissionRisk.getRiskReport';
import {
  buildRatedRows,
  buildRiskCsv,
  DEFAULT_THRESHOLDS,
  filterRows,
  sortRows,
  summarize
} from 'c/inspectorNativePermissionRiskUtils';
import { loadPrefs, savePrefs } from 'c/inspectorNativePrefsUtils';
import { LightningElement } from 'lwc';

// optional: can be hidden with the Columns menu. Expiry is shown inside "Held For".
const COLUMNS = [
  { name: 'status', label: 'Status', sortable: true },
  { name: 'user', label: 'User', sortable: true },
  { name: 'profile', label: 'Profile', sortable: true, optional: true },
  { name: 'permission', label: 'Permission', sortable: true },
  { name: 'source', label: 'Granted Via', sortable: true, optional: true },
  { name: 'daysHeld', label: 'Held For', sortable: true, optional: true },
  { name: 'lastLogin', label: 'Last Login', sortable: true, optional: true },
  { name: 'reason', label: 'Why', optional: true }
];
const MAX_RENDERED_ROWS = 500;
const PREFS_KEY = 'permissionRisk';
// Filters, thresholds, sort and hidden columns are remembered; the search box isn't.
const REMEMBERED = ['maxDays', 'dormantDays', 'statusFilter', 'severityFilter', 'permissionFilter', 'hideAdmins', 'hideSystemUsers', 'sortBy', 'sortDirection', 'hiddenColumns'];

/**
 * Permission Risk tab: every active user holding one of the powerful system permissions configured in
 * Inspector_Native_Risky_Permission__mdt (Modify All Data, Author Apex, Manage Users...), how they got it (profile,
 * permission set or permission set group) and for how long, rated red/amber/green. Data comes from
 * one read-only Apex call (InspectorNativePermissionRisk.getRiskReport); rating, filtering and
 * sorting are client-side in inspectorNativePermissionRiskUtils, so changing a threshold re-rates
 * instantly.
 * @alias InspectorNativePermissionRisk
 * @extends LightningElement
 * @hideconstructor
 */
export default class InspectorNativePermissionRisk extends LightningElement {
  isLoading = false;
  errorText;
  maxDays = DEFAULT_THRESHOLDS.maxDays;
  dormantDays = DEFAULT_THRESHOLDS.dormantDays;
  statusFilter = '';
  severityFilter = '';
  permissionFilter = '';
  searchTerm = '';
  hideAdmins = false;
  hideSystemUsers = true;
  sortBy = 'status';
  sortDirection = 'asc';
  showPermissionList = false;
  hiddenColumns = [];

  _report;

  connectedCallback() {
    const defaults = {};
    REMEMBERED.forEach((name) => {
      defaults[name] = this[name];
    });
    Object.assign(this, loadPrefs(PREFS_KEY, defaults));
    this.loadReport();
  }

  rememberPrefs() {
    const values = {};
    REMEMBERED.forEach((name) => {
      values[name] = this[name];
    });
    savePrefs(PREFS_KEY, values);
  }

  async loadReport() {
    this.isLoading = true;
    this.errorText = undefined;
    try {
      this._report = await getRiskReport();
    } catch (error) {
      this.errorText = error?.body?.message || error?.message || 'Could not load permission data.';
    } finally {
      this.isLoading = false;
    }
  }

  get allRatedRows() {
    return this._report ? buildRatedRows(this._report, { maxDays: this.maxDays, dormantDays: this.dormantDays }) : [];
  }

  // Summary tiles and counts follow the "hide system users" switch, so the tiles match the table.
  get ratedRows() {
    const rows = this.allRatedRows;
    return this.hideSystemUsers ? rows.filter((row) => !row.isSystemUser) : rows;
  }

  get systemUserCountText() {
    const count = new Set(this.allRatedRows.filter((row) => row.isSystemUser).map((row) => row.userId)).size;
    return count ? `Hide Salesforce system users (${count})` : 'Hide Salesforce system users';
  }

  get visibleRows() {
    const filtered = filterRows(this.ratedRows, {
      status: this.statusFilter,
      severity: this.severityFilter,
      permission: this.permissionFilter,
      search: this.searchTerm,
      hideAdmins: this.hideAdmins,
      hideSystemUsers: this.hideSystemUsers
    });
    return sortRows(filtered, this.sortBy, this.sortDirection);
  }

  get displayRows() {
    return this.visibleRows.slice(0, MAX_RENDERED_ROWS).map((row) => ({
      ...row,
      dotClass: `status-dot status-dot_${row.status}`,
      rowClass: `risk-row risk-row_${row.status}`,
      severityClass: `severity-badge severity-badge_${row.severity.toLowerCase()}`,
      adminText: row.isAdmin ? 'Admin' : '',
      profileText: row.profileName || '—',
      userUrl: `/lightning/setup/ManageUsers/page?address=%2F${row.userId}%3Fnoredirect%3D1`,
      heldForText: row.daysHeld === null || row.daysHeld === undefined ? '' : `${row.daysHeld} d`,
      lastLoginText: row.lastLoginDate ? undefined : 'Never'
    }));
  }

  get hasReport() {
    return Boolean(this._report);
  }

  get summary() {
    return summarize(this.ratedRows);
  }

  get visibleCountText() {
    const shown = this.visibleRows.length;
    const total = this.ratedRows.length;
    const capped = shown > MAX_RENDERED_ROWS ? ` (first ${MAX_RENDERED_ROWS} shown - narrow the filters or export the CSV)` : '';
    return `${shown} of ${total} grant(s)${capped}`;
  }

  get hasNoRows() {
    return this.visibleRows.length === 0;
  }

  get isTruncated() {
    return this._report?.isTruncated;
  }

  get hasUnknownPermissions() {
    return Boolean(this._report?.unknownPermissions?.length);
  }

  get unknownPermissionsText() {
    return (this._report?.unknownPermissions || []).join(', ');
  }

  get generatedAt() {
    return this._report?.generatedAt;
  }

  get permissions() {
    return (this._report?.permissions || []).map((permission) => ({
      ...permission,
      severityClass: `severity-badge severity-badge_${permission.severity.toLowerCase()}`
    }));
  }

  get permissionListToggleLabel() {
    return `${this.showPermissionList ? 'Hide' : 'Show'} the ${this.permissions.length} permissions checked`;
  }

  get statusOptions() {
    return [
      { label: 'All statuses', value: '' },
      { label: 'Red', value: 'red' },
      { label: 'Amber', value: 'amber' },
      { label: 'Green', value: 'green' }
    ];
  }

  get severityOptions() {
    return [
      { label: 'All severities', value: '' },
      { label: 'Critical', value: 'Critical' },
      { label: 'High', value: 'High' },
      { label: 'Medium', value: 'Medium' }
    ];
  }

  get permissionOptions() {
    const options = [...this.permissions]
      .sort((a, b) => a.label.localeCompare(b.label))
      .map((permission) => ({ label: permission.label, value: permission.apiName }));
    return [{ label: 'All permissions', value: '' }, ...options];
  }

  // Which optional columns are on, by name - the template's lwc:if per cell.
  get show() {
    const show = {};
    COLUMNS.forEach((column) => {
      show[column.name] = !this.hiddenColumns.includes(column.name);
    });
    return show;
  }

  get optionalColumns() {
    return COLUMNS.filter((column) => column.optional).map((column) => ({
      name: column.name,
      label: column.label,
      visible: !this.hiddenColumns.includes(column.name)
    }));
  }

  get columns() {
    return COLUMNS.filter((column) => !this.hiddenColumns.includes(column.name)).map((column) => {
      const isSorted = column.name === this.sortBy;
      return {
        ...column,
        ariaSort: isSorted ? (this.sortDirection === 'asc' ? 'ascending' : 'descending') : 'none',
        arrow: isSorted ? (this.sortDirection === 'asc' ? '▲' : '▼') : ''
      };
    });
  }

  handleThresholdChange(event) {
    const value = Number(event.target.value);
    if (!Number.isFinite(value) || value < 1) return;
    this[event.target.dataset.name] = value;
    this.rememberPrefs();
  }

  handleFilterChange(event) {
    this[event.target.dataset.name] = event.detail.value;
    this.rememberPrefs();
  }

  handleColumnToggle(event) {
    const name = event.detail.name;
    this.hiddenColumns = this.hiddenColumns.includes(name)
      ? this.hiddenColumns.filter((hidden) => hidden !== name)
      : [...this.hiddenColumns, name];
    this.rememberPrefs();
  }

  handleSearchChange(event) {
    this.searchTerm = event.target.value;
  }

  handleHideAdminsChange(event) {
    this.hideAdmins = event.target.checked;
    this.rememberPrefs();
  }

  handleHideSystemUsersChange(event) {
    this.hideSystemUsers = event.target.checked;
    this.rememberPrefs();
  }

  handleSummaryClick(event) {
    const status = event.currentTarget.dataset.status;
    this.statusFilter = this.statusFilter === status ? '' : status;
    this.rememberPrefs();
  }

  handleSort(event) {
    const name = event.currentTarget.dataset.name;
    if (this.sortBy === name) {
      this.sortDirection = this.sortDirection === 'asc' ? 'desc' : 'asc';
    } else {
      this.sortBy = name;
      this.sortDirection = name === 'daysHeld' ? 'desc' : 'asc';
    }
    this.rememberPrefs();
  }

  handleTogglePermissionList() {
    this.showPermissionList = !this.showPermissionList;
  }

  handleRefresh() {
    this.loadReport();
  }

  handleExport() {
    const link = this.template.querySelector('[data-id="download-link"]');
    link.href = `data:text/csv;charset=utf-8,${encodeURIComponent(buildRiskCsv(this.visibleRows))}`;
    link.download = 'permission_risk.csv';
    link.click();
  }
}
