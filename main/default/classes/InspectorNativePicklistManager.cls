/**
 * View, add, activate/deactivate, and reorder values on a custom picklist field's own value set -
 * for the Picklist Manager tab. Reads and writes the field through the Metadata API
 * (InspectorNativeMetadataApi), which a delegated admin with Customize Application and Modify
 * Metadata can use; the Tooling API's CustomField object needs View All Data or Modify All Data.
 *
 * Scoped to custom picklist fields with their own value set. A field on a Global Value Set
 * (valueSet.valueSetName instead of valueSetDefinition) is refused with a clear message.
 *
 * The Metadata API only replaces a field's whole definition, so saving reads the current
 * definition, swaps in the caller's complete value list, and writes the whole field back. The
 * caller always sends the complete desired list (existing values, edits, additions, in order) -
 * no diff, so no merge logic that could drop something. Reordering is just one more shape of that.
 *
 * A value's "default" flag is round-tripped but not editable here: changing the default changes
 * how new records behave, which is more consequential than what this tool is for.
 *
 * "customFieldId" in the API below is the field's full name ("Account.Tier__c"); the client
 * treats it as an opaque handle.
 */
public with sharing class InspectorNativePicklistManager {
    private static final String MD_NS = InspectorNativeMetadataApi.MD_NS;

    public class PicklistValueOption {
        @AuraEnabled
        public String value;
        @AuraEnabled
        public String label;
        @AuraEnabled
        public Boolean isActive;
        @AuraEnabled
        public Boolean isDefault;
    }

    public class PicklistValuesResult {
        @AuraEnabled
        public String customFieldId;
        @AuraEnabled
        public List<PicklistValueOption> values;
    }

    public class SaveResult {
        @AuraEnabled
        public Boolean success;
        @AuraEnabled
        public String message;
    }

    @AuraEnabled
    public static PicklistValuesResult getPicklistValues(String objectApiName, String fieldApiName) {
        InspectorNativeAccess.require('ModifyMetadata', 'Reading picklist definitions');
        String fullName = objectApiName + '.' + fieldApiName;
        Dom.XmlNode valueSetDefinition = valueSetDefinitionOrThrow(readFieldOrThrow(fullName));

        PicklistValuesResult result = new PicklistValuesResult();
        result.customFieldId = fullName;
        result.values = new List<PicklistValueOption>();
        for (Dom.XmlNode entry : valueSetDefinition.getChildElements()) {
            if (entry.getName() != 'value') {
                continue;
            }
            PicklistValueOption option = new PicklistValueOption();
            option.value = InspectorNativeMetadataApi.text(entry, 'fullName');
            String label = InspectorNativeMetadataApi.text(entry, 'label');
            option.label = String.isNotBlank(label) ? label : option.value;
            option.isActive = InspectorNativeMetadataApi.text(entry, 'isActive') != 'false';
            option.isDefault = InspectorNativeMetadataApi.text(entry, 'default') == 'true';
            result.values.add(option);
        }
        return result;
    }

    // valuesJson is a JSON array of PicklistValueOption.
    @AuraEnabled
    public static SaveResult savePicklistValues(String customFieldId, String valuesJson) {
        InspectorNativeAccess.require('ModifyMetadata', 'Saving picklist values');
        if (String.isBlank(customFieldId)) {
            throw new AuraHandledException('Missing customFieldId - nothing to save against.');
        }
        List<PicklistValueOption> values = String.isNotBlank(valuesJson)
            ? (List<PicklistValueOption>) JSON.deserialize(valuesJson, List<PicklistValueOption>.class)
            : new List<PicklistValueOption>();

        Dom.XmlNode field = readFieldOrThrow(customFieldId);
        Dom.XmlNode valueSetDefinition = valueSetDefinitionOrThrow(field);
        for (Dom.XmlNode entry : valueSetDefinition.getChildElements()) {
            if (entry.getName() == 'value') {
                valueSetDefinition.removeChild(entry);
            }
        }
        // ValueSetValuesDefinition is (sorted, value*), so appended values land in schema order.
        for (PicklistValueOption value : values) {
            if (String.isBlank(value.value)) {
                continue;
            }
            Dom.XmlNode entry = valueSetDefinition.addChildElement('value', MD_NS, null);
            entry.addChildElement('fullName', MD_NS, null).addTextNode(value.value);
            entry.addChildElement('default', MD_NS, null).addTextNode(String.valueOf(value.isDefault == true));
            entry.addChildElement('isActive', MD_NS, null).addTextNode(String.valueOf(value.isActive != false));
            entry.addChildElement('label', MD_NS, null).addTextNode(String.isNotBlank(value.label) ? value.label : value.value);
        }
        String fieldXml = InspectorNativeMetadataApi.childrenToXml(field);

        InspectorNativeMetadataApi.Result saved = InspectorNativeMetadataApi.updateRecord('CustomField', fieldXml);
        SaveResult result = new SaveResult();
        result.success = saved.success;
        result.message = saved.message;
        return result;
    }

    // Throws a clear message when the field doesn't exist or has no own value set.
    private static Dom.XmlNode readFieldOrThrow(String fullName) {
        Dom.XmlNode field = InspectorNativeMetadataApi.read('CustomField', fullName);
        if (field == null) {
            throw handled('Could not find a custom field definition for ' + fullName + '.');
        }
        return field;
    }

    private static Dom.XmlNode valueSetDefinitionOrThrow(Dom.XmlNode field) {
        Dom.XmlNode valueSet = field.getChildElement('valueSet', MD_NS);
        Dom.XmlNode valueSetDefinition = valueSet == null ? null : valueSet.getChildElement('valueSetDefinition', MD_NS);
        if (valueSetDefinition == null) {
            throw handled('This field uses a shared picklist value set (a Global Value Set) - not editable here.');
        }
        return valueSetDefinition;
    }

    // setMessage too, or getMessage() returns "Script-thrown exception" to Apex callers.
    private static AuraHandledException handled(String message) {
        AuraHandledException error = new AuraHandledException(message);
        error.setMessage(message);
        return error;
    }
}
