import { loadPrefs, savePrefs } from 'c/inspectorNativePrefsUtils';
import { api, LightningElement } from 'lwc';

/**
 * A tool's introduction box. The "summary" slot is always shown; the default slot (the details)
 * opens with "How this works". Whether it is open is remembered per tool.
 * @alias InspectorNativeIntro
 * @extends LightningElement
 * @hideconstructor
 */
export default class InspectorNativeIntro extends LightningElement {
  /** Remembers the open state under this name, e.g. "permissionRisk". */
  @api storageKey;

  isOpen = false;

  connectedCallback() {
    if (this.storageKey) {
      this.isOpen = loadPrefs(this.prefsKey, { isOpen: false }).isOpen;
    }
  }

  get prefsKey() {
    return `intro.${this.storageKey}`;
  }

  get toggleLabel() {
    return this.isOpen ? 'Hide details ▴' : 'How this works ▾';
  }

  get ariaExpanded() {
    return String(this.isOpen);
  }

  get detailsClass() {
    return this.isOpen ? 'slds-m-top_x-small' : 'slds-hide';
  }

  handleToggle() {
    this.isOpen = !this.isOpen;
    if (this.storageKey) savePrefs(this.prefsKey, { isOpen: this.isOpen });
  }
}
