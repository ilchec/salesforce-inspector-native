import { api, LightningElement } from 'lwc';

/**
 * Wrapper for a wide table. It scrolls sideways without letting a trackpad swipe trigger the
 * browser's back/forward navigation, and shows a shadow on an edge with hidden columns behind it.
 *
 * Set max-height (e.g. "70vh") for a long table: the area then scrolls vertically too, which keeps
 * the horizontal scrollbar on screen and lets a sticky header (c/inspectorNativeTableStyles) stay
 * visible. Don't wrap a table whose cells open dropdowns (lightning-combobox): the area would clip them.
 * @alias InspectorNativeScrollArea
 * @extends LightningElement
 * @hideconstructor
 */
export default class InspectorNativeScrollArea extends LightningElement {
  /** CSS max-height for the area, e.g. "70vh". Unset: as tall as the table. */
  @api maxHeight;
  /** Accessible name of the scrollable region. */
  @api label = 'Table';
  /** The table's first column is sticky: no left shadow, the column's own border shows the edge. */
  @api stickyFirstColumn = false;

  hasMoreLeft = false;
  hasMoreRight = false;

  _resizeObserver;
  _observed = new Set();

  get frameClass() {
    let value = 'frame';
    if (this.hasMoreLeft && !this.stickyFirstColumn) value += ' frame_more-left';
    if (this.hasMoreRight) value += ' frame_more-right';
    return value;
  }

  get scrollerStyle() {
    return this.maxHeight ? `max-height: ${this.maxHeight}; overflow-y: auto;` : '';
  }

  get scroller() {
    return this.template.querySelector('.scroller');
  }

  renderedCallback() {
    if (!this._resizeObserver && typeof ResizeObserver !== 'undefined') {
      this._resizeObserver = new ResizeObserver(() => this.updateShadows());
      this._resizeObserver.observe(this.scroller);
      this.observeSlotted();
    }
    this.updateShadows();
  }

  disconnectedCallback() {
    this._resizeObserver?.disconnect();
    this._resizeObserver = undefined;
    this._observed.clear();
  }

  // The table's own size changes (rows or columns added) don't resize the scroller, so watch it too.
  observeSlotted() {
    const slot = this.template.querySelector('slot');
    (slot?.assignedElements?.() || []).forEach((element) => {
      if (!this._observed.has(element)) {
        this._observed.add(element);
        this._resizeObserver?.observe(element);
      }
    });
  }

  handleSlotChange() {
    this.observeSlotted();
    this.updateShadows();
  }

  handleScroll() {
    this.updateShadows();
  }

  updateShadows() {
    const scroller = this.scroller;
    if (!scroller) return;
    const maxScroll = scroller.scrollWidth - scroller.clientWidth;
    const left = maxScroll > 1 && scroller.scrollLeft > 1;
    const right = maxScroll > 1 && scroller.scrollLeft < maxScroll - 1;
    if (left !== this.hasMoreLeft) this.hasMoreLeft = left;
    if (right !== this.hasMoreRight) this.hasMoreRight = right;
  }
}
