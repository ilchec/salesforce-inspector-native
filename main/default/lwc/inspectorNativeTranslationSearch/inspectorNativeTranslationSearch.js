import search from '@salesforce/apex/InspectorNativeTranslationSearch.search';
import { buildResultSetupUrl, describeLocation, groupResultsByType } from 'c/inspectorNativeTranslationSearchUtils';
import { NavigationMixin } from 'lightning/navigation';
import { LightningElement } from 'lwc';

const SEARCH_DEBOUNCE_MS = 300;
const MIN_SEARCH_LENGTH = 2;

/**
 * Translation Finder tab: type text and see where it appears - custom labels, objects, fields
 * (label or help text) and picklist values - grouped by type, from
 * InspectorNativeTranslationSearch.search. Each result links to where it is translated
 * (inspectorNativeTranslationSearchUtils.buildResultSetupUrl).
 * @alias InspectorNativeTranslationSearch
 * @extends LightningElement
 * @hideconstructor
 */
export default class InspectorNativeTranslationSearch extends NavigationMixin(LightningElement) {
  searchTerm = '';
  errorText;
  isSearching = false;

  _hasSearched = false;
  _results = [];
  _searchTimer;

  get trimmedSearchTerm() {
    return this.searchTerm.trim();
  }

  get isSearchTermTooShort() {
    return this.trimmedSearchTerm.length > 0 && this.trimmedSearchTerm.length < MIN_SEARCH_LENGTH;
  }

  // Display-ready section flags computed here (component layer), not in the pure grouping util -
  // same split as every other *Utils/*component pair in this app (e.g. FLS Matrix's cellClass,
  // User Comparison's rowClass) - LWC templates can't compare section.itemType to a string inline.
  get groupedResults() {
    return groupResultsByType(this._results).map((section) => ({
      ...section,
      isCustomLabelSection: section.itemType === 'Custom Label',
      isObjectSection: section.itemType === 'Object',
      isFieldSection: section.itemType === 'Field',
      items: section.items.map((item, index) => ({
        ...item,
        ...describeLocation(item),
        key: `${section.itemType}-${index}`,
        setupUrl: buildResultSetupUrl(item)
      }))
    }));
  }

  get hasResults() {
    return this._results.length > 0;
  }

  get hasSearchedWithNoMatches() {
    return this._hasSearched && !this.isSearching && !this.hasResults;
  }

  handleSearchChange(event) {
    this.searchTerm = event.target.value;
    this.errorText = undefined;
    window.clearTimeout(this._searchTimer);
    if (this.trimmedSearchTerm.length < MIN_SEARCH_LENGTH) {
      this._results = [];
      this._hasSearched = false;
      this.isSearching = false;
      return;
    }
    this._searchTimer = window.setTimeout(() => this.runSearch(), SEARCH_DEBOUNCE_MS);
  }

  async runSearch() {
    this.isSearching = true;
    const searchTerm = this.trimmedSearchTerm;
    try {
      const results = await search({ searchTerm });
      // Ignore a late response for an older search term.
      if (searchTerm === this.trimmedSearchTerm) {
        this._results = results;
      }
    } catch (error) {
      this._results = [];
      this.errorText = error?.body?.message ?? error?.message ?? 'Unknown error searching';
    } finally {
      if (searchTerm === this.trimmedSearchTerm) {
        this.isSearching = false;
        this._hasSearched = true;
      }
    }
  }

  // standard__webPage: there's no page reference type for these Setup pages.
  handleResultSetupClick(event) {
    const url = event.currentTarget.dataset.setupUrl;
    if (!url) {
      return;
    }
    this[NavigationMixin.Navigate]({
      type: 'standard__webPage',
      attributes: { url }
    });
  }
}
