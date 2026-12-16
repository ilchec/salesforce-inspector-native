import { graphql, gql } from 'lightning/graphql';
import { NavigationMixin } from 'lightning/navigation';
import { loadPrefs, savePrefs } from 'c/inspectorNativePrefsUtils';
import { LightningElement, wire } from 'lwc';

const SETTINGS_NAV_NAME = 'settings';
const PREFS_KEY = 'app';
const DEFAULT_PREFS = { isNavCollapsed: false, isCompact: false };
// Lightning Experience's fixed global header and app tab bar.
const FIXED_HEADER_SELECTORS = ['#oneHeader', '.oneAppNavContainer'];
const ABOUT_NAV_NAME = 'about';

// Bump this by hand alongside any deploy-worthy change - the whole point is a glance at the nav
// column confirming which build is actually running in the org, especially useful mid-debugging
// when it's not otherwise obvious whether the latest fix actually made it into a deploy.
const APP_VERSION = '0.10.0';

// One entry per toggleable tab. developerName matches a Salesforce_Inspector_Native_Tab__mdt
// record; name is the internal nav key; category picks the nav section (see navSections).
const CATEGORY_DATA = 'Data';
const CATEGORY_SCHEMA = 'Schema';
const CATEGORY_USERS_SECURITY = 'Users & Security';
const CATEGORY_ORG_INFO = 'Org Info';
const CATEGORY_ORDER = [CATEGORY_DATA, CATEGORY_SCHEMA, CATEGORY_USERS_SECURITY, CATEGORY_ORG_INFO];

const TABS = [
  { name: 'createRecords', label: 'Create Records', developerName: 'Create_Records', category: CATEGORY_DATA },
  { name: 'dataExport', label: 'Data Export & Query', developerName: 'Data_Export', category: CATEGORY_DATA },
  { name: 'dataMasking', label: 'Data Masking', developerName: 'Data_Masking', category: CATEGORY_DATA },
  { name: 'schemaExplorer', label: 'Schema Explorer', developerName: 'Schema_Explorer', category: CATEGORY_SCHEMA },
  { name: 'relationshipMap', label: 'Relationship Map', developerName: 'Relationship_Map', category: CATEGORY_SCHEMA },
  { name: 'fieldCreator', label: 'Field Creator', developerName: 'Field_Creator', category: CATEGORY_SCHEMA },
  { name: 'picklistManager', label: 'Picklist Manager', developerName: 'Picklist_Manager', category: CATEGORY_SCHEMA },
  { name: 'dependencyAnalysis', label: 'Impact Analysis', developerName: 'Impact_Analysis', category: CATEGORY_SCHEMA },
  { name: 'translationSearch', label: 'Translation Finder', developerName: 'Translation_Finder', category: CATEGORY_SCHEMA },
  { name: 'permissionsGroups', label: 'Permissions and Groups', developerName: 'Permissions_And_Groups', category: CATEGORY_USERS_SECURITY },
  { name: 'flsMatrix', label: 'FLS Matrix', developerName: 'Fls_Matrix', category: CATEGORY_USERS_SECURITY },
  { name: 'orgChart', label: 'Org Chart', developerName: 'Org_Chart', category: CATEGORY_USERS_SECURITY },
  { name: 'recordAccess', label: 'Record Access Inspector', developerName: 'Record_Access', category: CATEGORY_USERS_SECURITY },
  { name: 'userComparison', label: 'User Comparison', developerName: 'User_Comparison', category: CATEGORY_USERS_SECURITY },
  { name: 'permissionRisk', label: 'Permission Risk', developerName: 'Permission_Risk', category: CATEGORY_USERS_SECURITY },
  { name: 'auditLogs', label: 'Audit Logs', developerName: 'Audit_Logs', category: CATEGORY_USERS_SECURITY },
  { name: 'limitsLicenses', label: 'Limits and Licenses', developerName: 'Limits_And_Licenses', category: CATEGORY_ORG_INFO },
  { name: 'debugLogs', label: 'Debug Logs', developerName: 'Debug_Logs', category: CATEGORY_ORG_INFO }
];

const TAB_CONFIG_QUERY = gql`
  query {
    uiapi {
      query {
        Salesforce_Inspector_Native_Tab__mdt {
          edges {
            node {
              DeveloperName {
                value
              }
              Is_Enabled__c {
                value
              }
            }
          }
        }
      }
    }
  }
`;

/**
 * Shell for the Salesforce Inspector Native app: a vertical nav on the left, grouped into Data,
 * Schema, Users & Security, Org Info and Admin sections, with the active tab on the right.
 *
 * Which tabs show comes from Salesforce_Inspector_Native_Tab__mdt (one record per tab, Is_Enabled__c),
 * read through GraphQL, so tabs are toggled in Setup without a deploy. A tab without a record, or
 * when the settings fail to load, is shown.
 *
 * "Tab Settings" links to the custom metadata type in Setup. "About" is static text; the version
 * also shows below the nav (appVersion).
 *
 * The menu can be hidden for more room, and "Compact tables" tightens every tool's tables; both are
 * remembered in the browser. While the app is open, sideways overscroll on the page is switched off
 * so a trackpad swipe across a wide table can't trigger the browser's back/forward navigation.
 * @alias InspectorNativeApp
 * @extends LightningElement
 * @hideconstructor
 */
export default class InspectorNativeApp extends NavigationMixin(LightningElement) {
  selectedTab;
  isLoadingConfig = true;
  configErrorText;
  appVersion = APP_VERSION;

  isNavCollapsed = DEFAULT_PREFS.isNavCollapsed;
  isCompact = DEFAULT_PREFS.isCompact;

  _enabledByDeveloperName = {};
  _previousOverscroll;
  _stickyTop;
  _onResize;

  connectedCallback() {
    const prefs = loadPrefs(PREFS_KEY, DEFAULT_PREFS);
    this.isNavCollapsed = prefs.isNavCollapsed;
    this.isCompact = prefs.isCompact;
    this.setPageOverscroll(true);
    this._onResize = () => this.measureStickyTop();
    window.addEventListener('resize', this._onResize);
  }

  // Measured on every render, not once: on the first render Lightning's header can still be mid-layout
  // (a reading of 308px instead of 138px squeezed the nav to half the window).
  renderedCallback() {
    this.measureStickyTop();
  }

  disconnectedCallback() {
    this.setPageOverscroll(false);
    window.removeEventListener('resize', this._onResize);
  }

  // Lightning's header and tab bar are fixed over the page, so anything sticky (the nav, a tool's
  // toolbar) has to stop below them. Their height differs by org (a sandbox banner adds a row), so it
  // is measured; tools read it as --sin-sticky-top. Not found (a different shell): stick at the top.
  measureStickyTop() {
    let bottom = 0;
    try {
      FIXED_HEADER_SELECTORS.forEach((selector) => {
        const element = document.querySelector(selector);
        if (element && getComputedStyle(element).position === 'fixed') {
          bottom = Math.max(bottom, element.getBoundingClientRect().bottom);
        }
      });
    } catch {
      bottom = 0;
    }
    // A header taller than 40% of the window is a reading taken mid-layout, not a real header.
    if (bottom > window.innerHeight * 0.4) return;
    const value = `${Math.round(bottom)}px`;
    if (value !== this._stickyTop) {
      this._stickyTop = value;
      this.template.host.style.setProperty('--sin-sticky-top', value);
    }
  }

  // A wide table can make the page itself scroll sideways (the record grid has no scroll wrapper of its
  // own, so its dropdowns aren't clipped); at the page's edge the browser would turn the swipe into
  // back/forward. Restored when the app closes, so the rest of Lightning keeps its usual behaviour.
  setPageOverscroll(isAppOpen) {
    try {
      const style = document.documentElement.style;
      if (isAppOpen) {
        this._previousOverscroll = style.overscrollBehaviorX;
        style.overscrollBehaviorX = 'none';
      } else {
        style.overscrollBehaviorX = this._previousOverscroll || '';
      }
    } catch {
      // The page's root element isn't reachable here: tables still contain their own swipes.
    }
  }

  rememberPrefs() {
    savePrefs(PREFS_KEY, { isNavCollapsed: this.isNavCollapsed, isCompact: this.isCompact });
  }

  get layoutClass() {
    return this.isNavCollapsed ? 'app-layout app-layout_collapsed' : 'app-layout';
  }

  get contentClass() {
    return this.isCompact ? 'content-column content-column_compact' : 'content-column';
  }

  handleToggleNav() {
    this.isNavCollapsed = !this.isNavCollapsed;
    this.rememberPrefs();
  }

  handleCompactChange(event) {
    this.isCompact = event.target.checked;
    this.rememberPrefs();
  }

  @wire(graphql, { query: TAB_CONFIG_QUERY })
  wiredTabConfig({ data, errors }) {
    this.isLoadingConfig = false;
    if (data) {
      const edges = data.uiapi.query.Salesforce_Inspector_Native_Tab__mdt.edges;
      const map = {};
      edges.forEach(({ node }) => {
        map[node.DeveloperName.value] = node.Is_Enabled__c.value;
      });
      this._enabledByDeveloperName = map;
    } else if (errors) {
      this.configErrorText = errors[0]?.message ?? 'Unknown error loading tab configuration';
    }
    this.ensureSelectedTabIsVisible();
  }

  isTabEnabled(developerName) {
    const value = this._enabledByDeveloperName[developerName];
    return value !== false;
  }

  get navItems() {
    return TABS.map((tab) => ({ ...tab, visible: this.isTabEnabled(tab.developerName) }));
  }

  get visibleNavItems() {
    return this.navItems.filter((item) => item.visible);
  }

  // Groups visibleNavItems into one lightning-vertical-navigation-section per category, in
  // CATEGORY_ORDER - a category with nothing currently visible in it (every tab in it disabled)
  // doesn't render an empty section header.
  get navSections() {
    return CATEGORY_ORDER.map((category) => ({
      category,
      items: this.visibleNavItems.filter((item) => item.category === category)
    })).filter((section) => section.items.length > 0);
  }

  // Once settings load (or fail), selects a default tab, or moves off a tab that is disabled.
  ensureSelectedTabIsVisible() {
    const isCurrentSelectionVisible = this.visibleNavItems.some((item) => item.name === this.selectedTab);
    if (this.selectedTab && isCurrentSelectionVisible) {
      return;
    }
    this.selectedTab = this.visibleNavItems[0]?.name ?? SETTINGS_NAV_NAME;
  }

  handleSelect(event) {
    this.selectedTab = event.detail.name;
  }

  get isCreateRecordsActive() {
    return this.selectedTab === 'createRecords';
  }

  get isFieldCreatorActive() {
    return this.selectedTab === 'fieldCreator';
  }

  get isPermissionsGroupsActive() {
    return this.selectedTab === 'permissionsGroups';
  }

  get isLimitsLicensesActive() {
    return this.selectedTab === 'limitsLicenses';
  }

  get isSchemaExplorerActive() {
    return this.selectedTab === 'schemaExplorer';
  }

  get isRelationshipMapActive() {
    return this.selectedTab === 'relationshipMap';
  }

  get isDataExportActive() {
    return this.selectedTab === 'dataExport';
  }

  get isFlsMatrixActive() {
    return this.selectedTab === 'flsMatrix';
  }

  get isOrgChartActive() {
    return this.selectedTab === 'orgChart';
  }

  get isRecordAccessActive() {
    return this.selectedTab === 'recordAccess';
  }

  get isUserComparisonActive() {
    return this.selectedTab === 'userComparison';
  }

  get isPermissionRiskActive() {
    return this.selectedTab === 'permissionRisk';
  }

  get isDebugLogsActive() {
    return this.selectedTab === 'debugLogs';
  }

  get isAuditLogsActive() {
    return this.selectedTab === 'auditLogs';
  }

  get isDataMaskingActive() {
    return this.selectedTab === 'dataMasking';
  }

  get isPicklistManagerActive() {
    return this.selectedTab === 'picklistManager';
  }

  get isDependencyAnalysisActive() {
    return this.selectedTab === 'dependencyAnalysis';
  }

  get isTranslationSearchActive() {
    return this.selectedTab === 'translationSearch';
  }

  get isSettingsActive() {
    return this.selectedTab === SETTINGS_NAV_NAME;
  }

  get isAboutActive() {
    return this.selectedTab === ABOUT_NAV_NAME;
  }

  handleOpenTabSettings() {
    this[NavigationMixin.Navigate]({
      type: 'standard__webPage',
      attributes: {
        url: '/lightning/setup/CustomMetadata/home'
      }
    });
  }
}
