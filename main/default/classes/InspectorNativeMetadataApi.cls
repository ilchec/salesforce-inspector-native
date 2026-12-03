/**
 * Minimal Metadata API (SOAP) client: readMetadata, createMetadata and updateMetadata.
 *
 * Used for custom fields because it works with Customize Application and Modify Metadata, while
 * the Tooling API's CustomField object needs View All Data or Modify All Data.
 *
 * Calls the org's own domain with the session from the InspectorNativeSessionId page
 * (UserInfo.getSessionId() from a Lightning request isn't valid for API calls).
 *
 * Elements must be in schema order, which for the types used here is fullName first, then
 * alphabetical; toXml() writes maps in that order.
 */
public with sharing class InspectorNativeMetadataApi {
    private static final String API_VERSION = '67.0';
    public static final String MD_NS = 'http://soap.sforce.com/2006/04/metadata';
    private static final String SOAP_NS = 'http://schemas.xmlsoap.org/soap/envelope/';

    public class Result {
        public Boolean success;
        public String message;
    }

    @TestVisible
    private static String cachedApiSessionId;

    private static String getApiSessionId() {
        if (cachedApiSessionId == null) {
            cachedApiSessionId = Page.InspectorNativeSessionId.getContent().toString().trim();
        }
        return cachedApiSessionId;
    }

    // The <records> element for one component, or null when it doesn't exist (readMetadata then
    // returns an empty <records/> rather than an error).
    public static Dom.XmlNode read(String metadataType, String fullName) {
        Dom.XmlNode response = call(
            'readMetadata', '<type>' + metadataType.escapeXml() + '</type><fullNames>' + fullName.escapeXml() + '</fullNames>'
        );
        Dom.XmlNode result = response.getChildElement('result', MD_NS);
        Dom.XmlNode records = result == null ? null : result.getChildElement('records', MD_NS);
        return records == null || records.getChildElement('fullName', MD_NS) == null ? null : records;
    }

    public static Result create(String metadataType, String metadataXml) {
        return save('createMetadata', metadataType, metadataXml);
    }

    public static Result updateRecord(String metadataType, String metadataXml) {
        return save('updateMetadata', metadataType, metadataXml);
    }

    private static Result save(String operation, String metadataType, String metadataXml) {
        Dom.XmlNode response = call(operation, '<metadata xsi:type="' + metadataType.escapeXml() + '">' + metadataXml + '</metadata>');
        Dom.XmlNode resultNode = response.getChildElement('result', MD_NS);
        Result result = new Result();
        result.success = resultNode != null && text(resultNode, 'success') == 'true';
        if (!result.success) {
            List<String> messages = new List<String>();
            if (resultNode != null) {
                for (Dom.XmlNode child : resultNode.getChildElements()) {
                    if (child.getName() == 'errors' && text(child, 'message') != null) {
                        messages.add(text(child, 'message'));
                    }
                }
            }
            result.message = messages.isEmpty() ? 'The Metadata API did not report success.' : String.join(messages, ' ');
        }
        return result;
    }

    // Returns the <xxxResponse> element; a SOAP fault (no permission, bad session, malformed
    // request) becomes an AuraHandledException carrying the fault text.
    private static Dom.XmlNode call(String operation, String innerXml) {
        HttpRequest request = new HttpRequest();
        request.setEndpoint(URL.getOrgDomainUrl().toExternalForm() + '/services/Soap/m/' + API_VERSION);
        request.setMethod('POST');
        request.setHeader('Content-Type', 'text/xml; charset=UTF-8');
        request.setHeader('SOAPAction', '""');
        request.setBody(
            '<?xml version="1.0" encoding="UTF-8"?>'
                + '<env:Envelope xmlns:env="' + SOAP_NS + '" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">'
                + '<env:Header><SessionHeader xmlns="' + MD_NS + '"><sessionId>' + getApiSessionId() + '</sessionId></SessionHeader></env:Header>'
                + '<env:Body><' + operation + ' xmlns="' + MD_NS + '">' + innerXml + '</' + operation + '></env:Body></env:Envelope>'
        );
        HttpResponse response = new Http().send(request);

        Dom.Document document = new Dom.Document();
        Dom.XmlNode responseNode;
        try {
            document.load(response.getBody());
            Dom.XmlNode body = document.getRootElement().getChildElement('Body', SOAP_NS);
            responseNode = body == null || body.getChildElements().isEmpty() ? null : body.getChildElements()[0];
        } catch (XmlException parseError) {
            responseNode = null;
        }
        if (responseNode == null || responseNode.getName() == 'Fault') {
            String fault = responseNode == null ? response.getBody() : text(responseNode, 'faultstring');
            String message = 'Metadata API error: ' + (String.isBlank(fault) ? 'HTTP ' + response.getStatusCode() : fault);
            AuraHandledException error = new AuraHandledException(message);
            error.setMessage(message);
            throw error;
        }
        return responseNode;
    }

    public static String text(Dom.XmlNode node, String childName) {
        Dom.XmlNode child = node.getChildElement(childName, MD_NS);
        if (child == null) {
            child = node.getChildElement(childName, null);
        }
        return child == null ? null : child.getText();
    }

    // Map -> elements (fullName first, then alphabetical), List -> repeated elements, nulls skipped.
    public static String toXml(Map<String, Object> values) {
        List<String> keys = new List<String>(values.keySet());
        keys.sort();
        if (values.containsKey('fullName')) {
            keys.remove(keys.indexOf('fullName'));
            keys.add(0, 'fullName');
        }
        String xml = '';
        for (String key : keys) {
            xml += element(key, values.get(key));
        }
        return xml;
    }

    private static String element(String name, Object value) {
        if (value == null) {
            return '';
        }
        if (value instanceof List<Object>) {
            String xml = '';
            for (Object item : (List<Object>) value) {
                xml += element(name, item);
            }
            return xml;
        }
        String content = value instanceof Map<String, Object> ? toXml((Map<String, Object>) value) : String.valueOf(value).escapeXml();
        return '<' + name + '>' + content + '</' + name + '>';
    }

    // The children of a node read back from readMetadata, re-serialized for updateMetadata.
    public static String childrenToXml(Dom.XmlNode node) {
        String xml = '';
        for (Dom.XmlNode child : node.getChildElements()) {
            String content = child.getChildElements().isEmpty() ? child.getText().escapeXml() : childrenToXml(child);
            xml += '<' + child.getName() + '>' + content + '</' + child.getName() + '>';
        }
        return xml;
    }
}
