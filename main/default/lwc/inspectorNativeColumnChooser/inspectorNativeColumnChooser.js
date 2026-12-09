import { api, LightningElement } from 'lwc';

/**
 * "Columns" menu: a checklist of a table's optional columns. Picking one fires a "toggle" event
 * with detail { name }; the parent flips that column and passes the new columns back in.
 * @alias InspectorNativeColumnChooser
 * @extends LightningElement
 * @hideconstructor
 */
export default class InspectorNativeColumnChooser extends LightningElement {
  /** [{ name, label, visible }] - only the columns that can be hidden. */
  @api columns = [];

  handleSelect(event) {
    this.dispatchEvent(new CustomEvent('toggle', { detail: { name: event.detail.value } }));
  }
}
