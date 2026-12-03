import getLicenseUsage from '@salesforce/apex/InspectorNativeOrgInfo.getLicenseUsage';
import { LightningElement } from 'lwc';

/**
 * Licenses sub-tab of Limits and Licenses: user license and permission set license usage as bars,
 * from InspectorNativeOrgInfo.getLicenseUsage, loaded on open and on Refresh.
 * @alias InspectorNativeLicenses
 * @extends LightningElement
 * @hideconstructor
 */
export default class InspectorNativeLicenses extends LightningElement {
  isLoading = true;
  errorText;

  _usages = [];

  connectedCallback() {
    this.loadUsages();
  }

  async loadUsages() {
    this.isLoading = true;
    this.errorText = undefined;
    try {
      this._usages = await getLicenseUsage();
    } catch (error) {
      this.errorText = error?.body?.message ?? error?.message ?? 'Unknown error loading license usage';
    } finally {
      this.isLoading = false;
    }
  }

  handleRefresh() {
    this.loadUsages();
  }

  buildRows(type) {
    return this._usages
      .filter((usage) => usage.type === type)
      .map((usage) => ({
        label: usage.label,
        percent: usage.total ? Math.round((usage.used / usage.total) * 100) : 0,
        usedOfTotal: `${usage.used} / ${usage.total}`
      }));
  }

  get userLicenseRows() {
    return this.buildRows('UserLicense');
  }

  get permissionSetLicenseRows() {
    return this.buildRows('PermissionSetLicense');
  }

  get hasUserLicenses() {
    return this.userLicenseRows.length > 0;
  }

  get hasPermissionSetLicenses() {
    return this.permissionSetLicenseRows.length > 0;
  }

  get hasNoLicenses() {
    return !this.isLoading && !this.errorText && !this.hasUserLicenses && !this.hasPermissionSetLicenses;
  }
}
