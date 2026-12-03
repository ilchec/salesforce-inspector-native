import getUserAssignments from '@salesforce/apex/InspectorNativeUserComparison.getUserAssignments';
import searchUsers from '@salesforce/apex/InspectorNativePermissionAssignment.searchUsers';
import {
  BASIC_SETTINGS_FIELDS,
  buildFieldRows,
  buildSetDiffRows,
  buildUserComparisonQuery,
  extractComparisonUserNode,
  filterDifferentOnly,
  PROFILE_ROLE_FIELDS
} from 'c/inspectorNativeUserComparisonUtils';
import { graphql } from 'lightning/graphql';
import { LightningElement, wire } from 'lwc';

const SEARCH_DEBOUNCE_MS = 300;

/**
 * User Comparison tab: pick two users and compare basic settings, profile and role, permission
 * sets, permission set groups, public groups and queues side by side. Items both users have share a
 * row; "Show All / Show Only Different" toggles the view (different only by default).
 *
 * Users are found with InspectorNativePermissionAssignment.searchUsers, one picker per side. Basic
 * settings and profile/role come from one GraphQL query per user
 * (inspectorNativeUserComparisonUtils.buildUserComparisonQuery); assignments come from
 * InspectorNativeUserComparison.getUserAssignments.
 * @alias InspectorNativeUserComparison
 * @extends LightningElement
 * @hideconstructor
 */
export default class InspectorNativeUserComparison extends LightningElement {
  userASearchTerm = '';
  userBSearchTerm = '';
  showAll = false;
  errorText;

  _selectedUserA;
  _selectedUserB;
  _searchResultsA = [];
  _searchResultsB = [];
  _searchTimerA;
  _searchTimerB;
  _userAComparisonData;
  _userBComparisonData;
  _userAAssignments;
  _userBAssignments;

  // The user Id each held result belongs to. A wire only fires when its own parameter changes, so
  // comparing these with the selected Ids tells which side is still loading.
  _userALoadedForId;
  _userBLoadedForId;
  _assignmentsLoadedForUserAId;
  _assignmentsLoadedForUserBId;

  get selectedUserA() {
    return this._selectedUserA;
  }

  get selectedUserB() {
    return this._selectedUserB;
  }

  get hasSelectedUserA() {
    return Boolean(this._selectedUserA);
  }

  get hasSelectedUserB() {
    return Boolean(this._selectedUserB);
  }

  get hasBothUsersSelected() {
    return this.hasSelectedUserA && this.hasSelectedUserB;
  }

  get searchResultsA() {
    return this._searchResultsA;
  }

  get searchResultsB() {
    return this._searchResultsB;
  }

  get hasSearchResultsA() {
    return this._searchResultsA.length > 0;
  }

  get hasSearchResultsB() {
    return this._searchResultsB.length > 0;
  }

  get userAId() {
    return this._selectedUserA?.id;
  }

  get userBId() {
    return this._selectedUserB?.id;
  }

  get userAQuery() {
    return this.userAId ? buildUserComparisonQuery(this.userAId) : undefined;
  }

  get userBQuery() {
    return this.userBId ? buildUserComparisonQuery(this.userBId) : undefined;
  }

  @wire(graphql, { query: '$userAQuery' })
  wiredUserA({ data, errors }) {
    if (!this.userAId) return;
    if (data) {
      this._userAComparisonData = extractComparisonUserNode(data);
      this._userALoadedForId = this.userAId;
    } else if (errors) {
      this._userAComparisonData = undefined;
      this._userALoadedForId = this.userAId;
      this.errorText = errors[0]?.message ?? 'Unknown error loading the first user';
    }
  }

  @wire(graphql, { query: '$userBQuery' })
  wiredUserB({ data, errors }) {
    if (!this.userBId) return;
    if (data) {
      this._userBComparisonData = extractComparisonUserNode(data);
      this._userBLoadedForId = this.userBId;
    } else if (errors) {
      this._userBComparisonData = undefined;
      this._userBLoadedForId = this.userBId;
      this.errorText = errors[0]?.message ?? 'Unknown error loading the second user';
    }
  }

  @wire(getUserAssignments, { firstUserId: '$userAId', secondUserId: '$userBId' })
  wiredAssignments({ data, error }) {
    if (!this.hasBothUsersSelected) return;
    if (data) {
      this._userAAssignments = data[0];
      this._userBAssignments = data[1];
      this._assignmentsLoadedForUserAId = this.userAId;
      this._assignmentsLoadedForUserBId = this.userBId;
    } else if (error) {
      this.errorText = error?.body?.message ?? error?.message ?? 'Unknown error loading permission assignments';
    }
  }

  get isLoadingComparison() {
    return (
      this.hasBothUsersSelected &&
      (this._userALoadedForId !== this.userAId ||
        this._userBLoadedForId !== this.userBId ||
        this._assignmentsLoadedForUserAId !== this.userAId ||
        this._assignmentsLoadedForUserBId !== this.userBId)
    );
  }

  get hasComparison() {
    return this.hasBothUsersSelected && !this.isLoadingComparison;
  }

  // Adds rowClass for display. isCheckboxCategory: set-based categories (permission sets, groups,
  // public groups, queues) show hasA/hasB as checkboxes; field-based ones show valueA/valueB text.
  get categories() {
    if (!this.hasComparison) {
      return [];
    }
    const permissionSetsA = this._userAAssignments?.permissionSetLabels;
    const permissionSetsB = this._userBAssignments?.permissionSetLabels;
    const permissionSetGroupsA = this._userAAssignments?.permissionSetGroupLabels;
    const permissionSetGroupsB = this._userBAssignments?.permissionSetGroupLabels;
    const publicGroupsA = this._userAAssignments?.publicGroupNames;
    const publicGroupsB = this._userBAssignments?.publicGroupNames;
    const queuesA = this._userAAssignments?.queueNames;
    const queuesB = this._userBAssignments?.queueNames;

    return [
      { name: 'Basic Settings', isCheckboxCategory: false, rows: buildFieldRows(this._userAComparisonData, this._userBComparisonData, BASIC_SETTINGS_FIELDS) },
      { name: 'Profile & Role', isCheckboxCategory: false, rows: buildFieldRows(this._userAComparisonData, this._userBComparisonData, PROFILE_ROLE_FIELDS) },
      { name: 'Permission Sets', isCheckboxCategory: true, rows: buildSetDiffRows(permissionSetsA, permissionSetsB) },
      { name: 'Permission Set Groups', isCheckboxCategory: true, rows: buildSetDiffRows(permissionSetGroupsA, permissionSetGroupsB) },
      { name: 'Public Groups', isCheckboxCategory: true, rows: buildSetDiffRows(publicGroupsA, publicGroupsB) },
      { name: 'Queues', isCheckboxCategory: true, rows: buildSetDiffRows(queuesA, queuesB) }
    ]
      .map((category) => ({
        ...category,
        rows: filterDifferentOnly(category.rows, this.showAll).map((row) => ({
          ...row,
          rowClass: row.isDifferent ? 'comparison-row comparison-row_different' : 'comparison-row'
        }))
      }))
      .filter((category) => category.rows.length > 0);
  }

  get hasNoDifferences() {
    return this.hasComparison && !this.showAll && this.categories.length === 0;
  }

  handleShowAllToggle(event) {
    this.showAll = event.target.checked;
  }

  handleUserASearchChange(event) {
    this.userASearchTerm = event.target.value;
    this._selectedUserA = undefined;
    this.resetComparisonState();
    window.clearTimeout(this._searchTimerA);
    this._searchTimerA = window.setTimeout(() => this.runSearchA(), SEARCH_DEBOUNCE_MS);
  }

  handleUserBSearchChange(event) {
    this.userBSearchTerm = event.target.value;
    this._selectedUserB = undefined;
    this.resetComparisonState();
    window.clearTimeout(this._searchTimerB);
    this._searchTimerB = window.setTimeout(() => this.runSearchB(), SEARCH_DEBOUNCE_MS);
  }

  async runSearchA() {
    const term = this.userASearchTerm.trim();
    if (!term) {
      this._searchResultsA = [];
      return;
    }
    try {
      this._searchResultsA = await searchUsers({ searchTerm: term });
    } catch (error) {
      // Fail quiet, same choice Record Access Inspector/Org Chart's own search already make - the
      // rest of the form is unaffected either way.
      this._searchResultsA = [];
    }
  }

  async runSearchB() {
    const term = this.userBSearchTerm.trim();
    if (!term) {
      this._searchResultsB = [];
      return;
    }
    try {
      this._searchResultsB = await searchUsers({ searchTerm: term });
    } catch (error) {
      this._searchResultsB = [];
    }
  }

  handleUserAResultClick(event) {
    const userId = event.currentTarget.dataset.userId;
    this._selectedUserA = this._searchResultsA.find((user) => user.id === userId);
    this._searchResultsA = [];
    this.userASearchTerm = this._selectedUserA?.name ?? '';
    this.resetComparisonState();
  }

  handleUserBResultClick(event) {
    const userId = event.currentTarget.dataset.userId;
    this._selectedUserB = this._searchResultsB.find((user) => user.id === userId);
    this._searchResultsB = [];
    this.userBSearchTerm = this._selectedUserB?.name ?? '';
    this.resetComparisonState();
  }

  handleClearUserA() {
    this._selectedUserA = undefined;
    this.userASearchTerm = '';
    this.resetComparisonState();
  }

  handleClearUserB() {
    this._selectedUserB = undefined;
    this.userBSearchTerm = '';
    this.resetComparisonState();
  }

  // Only clears the error. A side whose user changed reads as loading from its Id mismatch; the
  // other side keeps its data.
  resetComparisonState() {
    this.errorText = undefined;
  }
}
