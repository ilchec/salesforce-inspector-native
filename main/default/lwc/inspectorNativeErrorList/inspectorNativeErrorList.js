import { LightningElement, api } from 'lwc';

/**
 * A red box with a heading and the errors as a numbered list, shown on the page instead of a toast.
 * messages: an array of strings or of { key, message }. One message is shown as a sentence.
 */
export default class InspectorNativeErrorList extends LightningElement {
  @api heading;
  @api messages = [];

  get items() {
    return (this.messages ?? []).map((item, index) =>
      typeof item === 'string' ? { key: String(index), message: item } : { key: item.key ?? String(index), message: item.message }
    );
  }

  get hasItems() {
    return this.items.length > 0;
  }

  get isSingle() {
    return this.items.length === 1;
  }

  get singleMessage() {
    return this.items[0]?.message;
  }

  /** Scrolls the box into view, e.g. after a failed save the user may have scrolled away from. */
  @api
  focusBox() {
    const box = this.template.querySelector('.error-list');
    if (!box) return;
    box.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' });
    box.focus?.();
  }
}
