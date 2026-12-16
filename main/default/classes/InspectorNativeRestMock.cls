/**
 * Test double for InspectorNativeRestClient's callouts: answers each request with the first rule
 * whose method and endpoint text match, and remembers every request.
 */
@IsTest
public class InspectorNativeRestMock implements HttpCalloutMock {
    private final List<List<Object>> rules = new List<List<Object>>();
    public final List<HttpRequest> requests = new List<HttpRequest>();

    /**
     * Installs a mock and a fake API session.
     * @return The mock, to add rules to.
     */
    public static InspectorNativeRestMock install() {
        InspectorNativeRestMock mock = new InspectorNativeRestMock();
        InspectorNativeRestClient.cachedApiSessionId = 'test-session-id';
        Test.setMock(HttpCalloutMock.class, mock);
        return mock;
    }

    /**
     * @param method GET, POST or DELETE (PATCH arrives as POST with _HttpMethod=PATCH).
     * @param endpointPart Text the decoded endpoint must contain.
     * @param status The HTTP status to answer with.
     * @param body The body to answer with.
     * @return This mock, for chaining.
     */
    public InspectorNativeRestMock answer(String method, String endpointPart, Integer status, String body) {
        rules.add(new List<Object>{ method, endpointPart, status, body });
        return this;
    }

    public HttpResponse respond(HttpRequest request) {
        requests.add(request);
        String endpoint = EncodingUtil.urlDecode(request.getEndpoint(), 'UTF-8');
        HttpResponse response = new HttpResponse();
        response.setStatusCode(404);
        response.setBody('[{"message":"No mock for ' + request.getMethod() + ' ' + endpoint + '"}]');
        for (List<Object> rule : rules) {
            if (request.getMethod() == (String) rule[0] && endpoint.contains((String) rule[1])) {
                response.setStatusCode((Integer) rule[2]);
                response.setBody((String) rule[3]);
                break;
            }
        }
        return response;
    }

    /**
     * @param endpointPart Text the decoded endpoint contains.
     * @return The first matching request, or null.
     */
    public HttpRequest find(String endpointPart) {
        for (HttpRequest request : requests) {
            if (EncodingUtil.urlDecode(request.getEndpoint(), 'UTF-8').contains(endpointPart)) {
                return request;
            }
        }
        return null;
    }
}
