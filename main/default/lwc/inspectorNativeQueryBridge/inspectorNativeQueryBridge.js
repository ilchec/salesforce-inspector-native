const DEFAULT_TIMEOUT_MS = 30000;

/**
 * Turns the reactive lightning/graphql query wire into an awaitable Promise (there's no imperative
 * query, only executeMutation). The host points its @wire(graphql) at the query this bridge holds
 * and passes the wire's result to handleResult(), which settles the pending request.
 *
 * One request at a time: beginRequest() rejects while another is pending. A timeout rejects a
 * request whose wire never fires.
 */
export class InspectorNativeQueryBridge {
  _pending;

  constructor(timeoutMs = DEFAULT_TIMEOUT_MS) {
    this._timeoutMs = timeoutMs;
  }

  /**
   * Starts a new request. Reassign the query the host's @wire is reactively bound to immediately
   * after calling this, so the wire actually re-fires.
   * @returns {Promise<object>} Resolves with the wire's `data`, rejects with an Error.
   */
  beginRequest() {
    if (this._pending) {
      return Promise.reject(new Error('A previous lookup query is still pending; queries must run one at a time.'));
    }
    return new Promise((resolve, reject) => {
      const timeoutId = setTimeout(() => {
        this._pending = undefined;
        reject(new Error('Timed out waiting for a lookup query response.'));
      }, this._timeoutMs);
      this._pending = {
        resolve: (data) => {
          clearTimeout(timeoutId);
          this._pending = undefined;
          resolve(data);
        },
        reject: (error) => {
          clearTimeout(timeoutId);
          this._pending = undefined;
          reject(error);
        }
      };
    });
  }

  /**
   * Call from the host's @wire(graphql, ...) callback with its raw { data, errors } result.
   * No-ops if nothing is currently pending (e.g. the wire firing once on initial connection with
   * an undefined query, before beginRequest() has ever been called).
   */
  handleResult({ data, errors }) {
    if (!this._pending) return;
    // Errors win over data: a GraphQL validation error comes back as { data: {}, errors: [...] },
    // and resolving on that empty data would look like a query that simply matched no records.
    if (errors?.length) {
      const error = new Error(errors[0]?.message || 'Unknown error running a lookup query');
      error.graphqlErrors = errors;
      this._pending.reject(error);
    } else if (data) {
      this._pending.resolve(data);
    }
  }
}
