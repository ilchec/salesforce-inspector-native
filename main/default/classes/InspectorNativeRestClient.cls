/**
 * Calls the org's own REST and Tooling APIs as the running user, for the Debug Logs tab.
 *
 * The session comes from the InspectorNativeSessionId page, because UserInfo.getSessionId() from a
 * Lightning request isn't valid for API calls. Errors become AuraHandledExceptions carrying the
 * API's message, so the tab can show it. Also converts the APIs' JSON values.
 */
public with sharing class InspectorNativeRestClient {
    private static final String API_VERSION = '67.0';

    @TestVisible
    private static String cachedApiSessionId;

    public class QueryPage {
        public List<Object> records = new List<Object>();
        public String nextRecordsUrl;
    }

    /**
     * @param tooling True for the Tooling API, false for the REST API.
     * @param soql The query; values in it must already be validated (Ids, fixed names).
     * @return The first page of records (up to 2,000).
     */
    public static List<Object> query(Boolean tooling, String soql) {
        return fetchPage(tooling, soql, null).records;
    }

    /**
     * @param tooling True for the Tooling API, false for the REST API.
     * @param soql The query, or null when nextRecordsUrl is given.
     * @param nextRecordsUrl The previous page's nextRecordsUrl.
     * @return One page of records and the next page's URL (null on the last page).
     */
    public static QueryPage fetchPage(Boolean tooling, String soql, String nextRecordsUrl) {
        String path = nextRecordsUrl != null
            ? nextRecordsUrl.substringAfter('/v' + API_VERSION)
            : (tooling ? '/tooling' : '') + '/query/?q=' + EncodingUtil.urlEncode(soql, 'UTF-8');
        Map<String, Object> parsed = (Map<String, Object>) JSON.deserializeUntyped(send('GET', path, null).getBody());
        QueryPage page = new QueryPage();
        if (parsed.get('records') != null) {
            page.records = (List<Object>) parsed.get('records');
        }
        page.nextRecordsUrl = (String) parsed.get('nextRecordsUrl');
        return page;
    }

    /**
     * @param path The record collection, e.g. /tooling/sobjects/TraceFlag.
     * @param body The record as JSON.
     * @return The new record's Id.
     */
    public static Id createRecord(String path, String body) {
        Map<String, Object> parsed = (Map<String, Object>) JSON.deserializeUntyped(send('POST', path, body).getBody());
        return toId(parsed.get('id'));
    }

    /**
     * @param method GET, POST, PATCH or DELETE.
     * @param path The path after /services/data/vXX.X.
     * @param body The JSON body, or null.
     * @return The response, when the status is 2xx.
     * @throws AuraHandledException With the API's error message otherwise.
     */
    public static HttpResponse send(String method, String path, String body) {
        HttpRequest request = new HttpRequest();
        String endpoint = URL.getOrgDomainUrl().toExternalForm() + '/services/data/v' + API_VERSION + path;
        // HttpRequest has no PATCH; the API accepts POST with _HttpMethod=PATCH.
        if (method == 'PATCH') {
            endpoint += (path.contains('?') ? '&' : '?') + '_HttpMethod=PATCH';
            method = 'POST';
        }
        request.setEndpoint(endpoint);
        request.setMethod(method);
        request.setTimeout(120000);
        request.setHeader('Authorization', 'Bearer ' + getApiSessionId());
        if (body != null) {
            request.setHeader('Content-Type', 'application/json');
            request.setBody(body);
        }
        HttpResponse response = new Http().send(request);
        if (response.getStatusCode() < 200 || response.getStatusCode() > 299) {
            throw error(errorMessage(response));
        }
        return response;
    }

    /**
     * @param message The text shown in the tab.
     * @return An AuraHandledException whose getMessage() is also the text (not "Script-thrown exception").
     */
    public static AuraHandledException error(String message) {
        AuraHandledException exceptionToThrow = new AuraHandledException(message);
        exceptionToThrow.setMessage(message);
        return exceptionToThrow;
    }

    /**
     * @param errors An "errors" list from a composite or REST response.
     * @return The first error's message, or null.
     */
    public static String firstErrorMessage(Object errors) {
        if (errors instanceof List<Object>) {
            List<Object> items = (List<Object>) errors;
            if (!items.isEmpty() && items[0] instanceof Map<String, Object>) {
                Object message = ((Map<String, Object>) items[0]).get('message');
                return message == null ? null : String.valueOf(message);
            }
        }
        return null;
    }

    private static String errorMessage(HttpResponse response) {
        String message;
        try {
            message = firstErrorMessage(JSON.deserializeUntyped(response.getBody()));
        } catch (JSONException parseError) {
            message = null;
        }
        return String.isBlank(message) ? 'The Salesforce API answered HTTP ' + response.getStatusCode() + '.' : message;
    }

    private static String getApiSessionId() {
        if (cachedApiSessionId == null) {
            cachedApiSessionId = Page.InspectorNativeSessionId.getContent().toString().trim();
        }
        return cachedApiSessionId;
    }

    /**
     * @param value An Id from the API's JSON.
     * @return The Id, or null.
     */
    public static Id toId(Object value) {
        return value == null ? null : Id.valueOf(String.valueOf(value));
    }

    /**
     * @param value A number from the API's JSON.
     * @return The number, or 0 when missing.
     */
    public static Integer toInteger(Object value) {
        return value == null ? 0 : Integer.valueOf(value);
    }

    /**
     * @param value A date-time from the API's JSON, like "2026-12-16T10:00:00.000+0000".
     * @return The Datetime, or null.
     */
    public static Datetime toDatetime(Object value) {
        return value == null ? null : (Datetime) JSON.deserialize('"' + value + '"', Datetime.class);
    }

    /**
     * @param value A Datetime.
     * @return The value in the format the APIs accept in JSON and SOQL, in GMT.
     */
    public static String toApiDatetime(Datetime value) {
        return value.formatGmt('yyyy-MM-dd\'T\'HH:mm:ss.SSS\'Z\'');
    }
}
