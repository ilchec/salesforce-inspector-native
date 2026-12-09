import { LightningElement, api } from 'lwc';

const FINE_ROWS_OPEN_LIMIT = 10;

/**
 * The dry run table shared by the tools that change permissions and metadata.
 *
 * columns: [{ key, label }]. The Issues column is inserted after the first issuesAfter columns.
 * rows: [{ key, issues: [string], cells: [{ key, value } | { key, oldValue, newValue, problem }] }].
 * A cell with oldValue shows it struck through before the new value; problem cells are red.
 * Rows with issues come first and are always shown; the rest go under "Looks fine", folded unless
 * nothing needs attention and there are few enough to read at a glance.
 */
export default class InspectorNativeChangeReview extends LightningElement {
  @api columns = [];
  @api rows = [];
  @api issuesAfter = 1;
  @api noun = 'change';

  // undefined until the user clicks Show/Hide; until then isFineOpenByDefault decides.
  _showFine;

  get headColumns() {
    const columns = (this.columns ?? []).map((column) => ({ key: column.key, label: column.label, isIssues: false }));
    if (this.hasAttention) columns.splice(this.issuesAfter, 0, { key: '__issues', label: 'Issues', isIssues: true });
    return columns;
  }

  get colspan() {
    return (this.columns?.length ?? 0) + (this.hasAttention ? 1 : 0);
  }

  formatRow(row) {
    const cells = (row.cells ?? []).map((cell) => {
      const hasOld = cell.oldValue !== undefined && cell.oldValue !== null && cell.oldValue !== cell.newValue;
      const text = cell.value !== undefined ? cell.value : cell.newValue;
      let cellClass = 'review-value';
      if (cell.problem) cellClass += ' review-cell_problem';
      else if (cell.value === undefined && cell.newValue === undefined) cellClass += ' review-cell_empty';
      return { key: cell.key, hasOld, oldValue: cell.oldValue, text: text ?? '', cellClass, isIssues: false };
    });
    const issueCell = {
      key: '__issues',
      isIssues: true,
      cellClass: 'review-issues-cell',
      issues: (row.issues ?? []).map((text, index) => ({ key: index, text }))
    };
    if (this.hasAttention) cells.splice(this.issuesAfter, 0, issueCell);
    return { key: row.key, cells };
  }

  get attentionRows() {
    return (this.rows ?? []).filter((row) => row.issues?.length).map((row) => this.formatRow(row));
  }

  get fineRowsAll() {
    return (this.rows ?? []).filter((row) => !row.issues?.length);
  }

  get fineRows() {
    return this.showFine ? this.fineRowsAll.map((row) => this.formatRow(row)) : [];
  }

  // A short, clean dry run is shown open: hiding one change behind "Show" only costs a click.
  get isFineOpenByDefault() {
    return !this.hasAttention && this.fineRowsAll.length <= FINE_ROWS_OPEN_LIMIT;
  }

  // Whether any row has issues; without any, the Issues column is left out.
  get hasAttention() {
    return (this.rows ?? []).some((row) => row.issues?.length);
  }

  get hasFine() {
    return this.fineRowsAll.length > 0;
  }

  plural(n) {
    return `${n.toLocaleString()} ${this.noun}${n === 1 ? '' : 's'}`;
  }

  get attentionHeading() {
    return `Needs attention: ${this.plural(this.attentionRows.length)}`;
  }

  get fineHeading() {
    return `Looks fine: ${this.plural(this.fineRowsAll.length)}`;
  }

  get showFine() {
    return this._showFine ?? this.isFineOpenByDefault;
  }

  get fineToggleLabel() {
    return this.showFine ? 'Hide' : 'Show';
  }

  get fineToggleIcon() {
    return this.showFine ? 'utility:chevrondown' : 'utility:chevronright';
  }

  handleToggleFine() {
    this._showFine = !this.showFine;
  }
}
