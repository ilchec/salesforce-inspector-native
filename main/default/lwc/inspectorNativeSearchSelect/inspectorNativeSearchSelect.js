import { LightningElement, api } from 'lwc';
import { filterOptions } from './filterOptions';

const LIST_LIMIT = 100;

function apiNameHint(option) {
  const value = typeof option.value === 'string' ? option.value : '';
  const label = String(option.label ?? '');
  if (!value || option.description || label.includes(value) || /\s/.test(value)) return '';
  return value.toLowerCase() === label.toLowerCase() ? '' : value;
}
const LIST_MAX_HEIGHT = 320;

/**
 * A dropdown you can type into to narrow the list: a drop-in replacement for lightning-combobox
 * (same label, options, value, placeholder, disabled, required and variant attributes, and the
 * same `change` event with `detail.value`) for lists long enough that scrolling is a chore.
 *
 * The list is positioned against the window, so it isn't cut off inside scrolling tables.
 */
export default class InspectorNativeSearchSelect extends LightningElement {
  @api label;
  @api placeholder = 'Search...';
  @api disabled = false;
  @api required = false;
  @api variant;
  @api messageWhenValueMissing = 'Complete this field.';
  /** Shows each option's value (an API name) beside its label, when the label doesn't include it. */
  @api showValues = false;

  _options = [];
  _value = '';
  query = '';
  isTyping = false;
  isOpen = false;
  activeIndex = 0;
  showError = false;
  listStyle = '';
  _onWindowChange;

  @api
  get options() {
    return this._options;
  }
  set options(value) {
    this._options = Array.isArray(value) ? value : [];
  }

  @api
  get value() {
    return this._value;
  }
  set value(value) {
    this._value = value === undefined || value === null ? '' : value;
  }

  @api
  get validationMessage() {
    return this.isMissing ? this.messageWhenValueMissing : '';
  }

  @api
  checkValidity() {
    return !this.isMissing;
  }

  @api
  reportValidity() {
    this.showError = this.isMissing;
    return !this.isMissing;
  }

  @api
  focus() {
    this.template.querySelector('input')?.focus();
  }

  disconnectedCallback() {
    this.stopFollowing();
  }

  get isMissing() {
    return this.required && !this.disabled && (this._value === '' || this._value === undefined);
  }

  get selectedOption() {
    return this._options.find((option) => option.value === this._value);
  }

  get inputValue() {
    if (this.isTyping) return this.query;
    // A value that isn't one of the options (an invalid picklist value from an import) is still shown.
    return this.selectedOption ? this.selectedOption.label : String(this._value ?? '');
  }

  get inputPlaceholder() {
    return this.selectedOption && this.isTyping ? this.selectedOption.label : this.placeholder;
  }

  get matches() {
    const { matches, total } = filterOptions(this._options, this.isTyping ? this.query : '', LIST_LIMIT);
    return {
      total,
      items: matches.map((option, index) => {
        const isActive = index === this.activeIndex;
        const isSelected = option.value === this._value;
        return {
          key: `${index}|${option.value}`,
          id: `option-${index}`,
          label: option.label,
          description: option.description,
          // The API name, when the label doesn't already show it ("Contact Point Email" -> ContactPointEmail).
          apiName: this.showValues ? apiNameHint(option) : '',
          value: option.value,
          isSelected,
          ariaSelected: isSelected ? 'true' : 'false',
          className: `slds-listbox__item slds-listbox__option slds-listbox__option_plain option${isActive ? ' slds-has-focus' : ''}${isSelected ? ' option-selected' : ''}`
        };
      })
    };
  }

  get showList() {
    return this.isOpen && this.matches.items.length > 0;
  }

  get showNoMatches() {
    return this.isOpen && this.matches.items.length === 0;
  }

  get moreText() {
    const { total, items } = this.matches;
    return total > items.length ? `${(total - items.length).toLocaleString()} more - keep typing to narrow down` : '';
  }

  get activeDescendant() {
    return this.showList ? `option-${this.activeIndex}` : undefined;
  }

  get ariaRequired() {
    return this.required ? 'true' : 'false';
  }

  get ariaExpanded() {
    return this.isOpen ? 'true' : 'false';
  }

  get isLabelHidden() {
    return this.variant === 'label-hidden';
  }

  get labelClass() {
    return this.isLabelHidden ? 'slds-assistive-text' : 'slds-form-element__label';
  }

  get formElementClass() {
    return `slds-form-element${this.showError ? ' slds-has-error' : ''}`;
  }

  handleFocus(event) {
    if (this.disabled) return;
    this.isTyping = false;
    this.query = '';
    this.open();
    // Selecting the current text lets the first keystroke replace it.
    event.target.select();
  }

  handleClick() {
    if (!this.disabled && !this.isOpen) this.open();
  }

  handleInput(event) {
    this.query = event.target.value;
    this.isTyping = true;
    this.activeIndex = 0;
    if (!this.isOpen) this.open();
    const list = this.template.querySelector('.list');
    if (list) list.scrollTop = 0;
  }

  handleBlur() {
    // Lets a click on a list entry land before the list closes.
    // eslint-disable-next-line @lwc/lwc/no-async-operation
    setTimeout(() => {
      if (this.template.activeElement === this.template.querySelector('input')) return;
      this.close();
      if (this.required) this.showError = this.isMissing;
    }, 150);
  }

  // Arrow keys move through the list, Enter picks the highlighted entry, Escape closes the list.
  handleKeyDown(event) {
    const count = this.matches.items.length;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (!this.isOpen) {
        this.open();
        return;
      }
      if (count) this.activeIndex = (this.activeIndex + (event.key === 'ArrowDown' ? 1 : count - 1)) % count;
      this.scrollActiveIntoView();
    } else if (event.key === 'Enter') {
      if (this.isOpen && count) {
        event.preventDefault();
        this.pick(this.matches.items[Math.min(this.activeIndex, count - 1)].value);
      }
    } else if (event.key === 'Escape') {
      if (this.isOpen) {
        event.preventDefault();
        event.stopPropagation();
        this.close();
      }
    } else if (event.key === 'Tab') {
      this.close();
    }
  }

  handleOptionMouseDown(event) {
    // Keeps focus in the input, so blur doesn't close the list before the click lands.
    event.preventDefault();
    const { value } = event.currentTarget.dataset;
    const option = this.matches.items.find((item) => String(item.value) === value);
    if (option) this.pick(option.value);
  }

  pick(value) {
    const changed = value !== this._value;
    this._value = value;
    this.showError = false;
    this.close();
    if (changed) this.dispatchEvent(new CustomEvent('change', { detail: { value } }));
  }

  open() {
    const index = this.matches.items.findIndex((item) => item.isSelected);
    this.activeIndex = index >= 0 ? index : 0;
    this.isOpen = true;
    this.position();
    this.followWindow();
    // eslint-disable-next-line @lwc/lwc/no-async-operation
    requestAnimationFrame(() => this.scrollActiveIntoView());
  }

  close() {
    this.isOpen = false;
    this.isTyping = false;
    this.query = '';
    this.stopFollowing();
  }

  // Fixed to the window, under the input (or above it when there's no room below).
  position() {
    const input = this.template.querySelector('input');
    if (!input) return;
    const rect = input.getBoundingClientRect();
    const width = Math.max(rect.width, 224);
    const left = Math.min(rect.left, Math.max(0, window.innerWidth - width - 8));
    const roomBelow = window.innerHeight - rect.bottom;
    const placeAbove = roomBelow < Math.min(LIST_MAX_HEIGHT, 200) && rect.top > roomBelow;
    const vertical = placeAbove ? `bottom: ${Math.round(window.innerHeight - rect.top + 2)}px;` : `top: ${Math.round(rect.bottom + 2)}px;`;
    const maxHeight = Math.max(120, Math.min(LIST_MAX_HEIGHT, (placeAbove ? rect.top : roomBelow) - 12));
    this.listStyle = `position: fixed; ${vertical} left: ${Math.round(left)}px; width: ${Math.round(width)}px; max-height: ${Math.round(maxHeight)}px;`;
  }

  followWindow() {
    if (this._onWindowChange) return;
    this._onWindowChange = () => this.position();
    window.addEventListener('scroll', this._onWindowChange, true);
    window.addEventListener('resize', this._onWindowChange);
  }

  stopFollowing() {
    if (!this._onWindowChange) return;
    window.removeEventListener('scroll', this._onWindowChange, true);
    window.removeEventListener('resize', this._onWindowChange);
    this._onWindowChange = undefined;
  }

  // Scrolls the list only: scrollIntoView would also move the page and any scrolling container.
  scrollActiveIntoView() {
    const list = this.template.querySelector('.list');
    const active = this.template.querySelector('.slds-has-focus');
    if (!list || !active) return;
    const top = active.offsetTop;
    const bottom = top + active.offsetHeight;
    if (top < list.scrollTop) list.scrollTop = top;
    else if (bottom > list.scrollTop + list.clientHeight) list.scrollTop = bottom - list.clientHeight;
  }
}
