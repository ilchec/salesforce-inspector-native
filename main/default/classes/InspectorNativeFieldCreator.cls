/**
 * Bulk custom field creation for the Field Creator tab, with the Metadata API's createMetadata
 * (InspectorNativeMetadataApi). Needs Customize Application and Modify Metadata. Each field's
 * result, with the platform's error message, comes back immediately.
 *
 * deployCustomFields takes the field list as JSON (fieldSpecsJson), deserialized into
 * InspectorNativeFieldSpec.
 */
public with sharing class InspectorNativeFieldCreator {
    // Email and URL lengths are fixed by Salesforce; sending a length for them fails the deploy.
    private static final Set<String> LENGTH_TYPES = new Set<String>{ 'Text', 'LongTextArea' };
    private static final Set<String> PRECISION_SCALE_TYPES = new Set<String>{ 'Number', 'Currency', 'Percent' };
    // Unique and External ID are only valid on these types, as in Setup's New Field wizard.
    private static final Set<String> UNIQUE_EXTERNAL_ID_TYPES = new Set<String>{ 'Text', 'Number', 'Email' };

    public class FieldDeployResult {
        @AuraEnabled
        public String apiName;
        @AuraEnabled
        public Boolean success;
        @AuraEnabled
        public String message;
    }

    /**
     * API names of every field on an object, so the dry run can flag new fields whose name is
     * taken (creating them would fail).
     * @param objectApiName The object the new fields go on
     * @return Field API names; empty for an unknown object
     */
    @AuraEnabled
    public static List<String> getExistingFieldApiNames(String objectApiName) {
        List<String> apiNames = new List<String>();
        Schema.SObjectType objectType = String.isBlank(objectApiName) ? null : Schema.getGlobalDescribe().get(objectApiName);
        if (objectType == null) {
            return apiNames;
        }
        for (Schema.SObjectField field : objectType.getDescribe().fields.getMap().values()) {
            apiNames.add(field.getDescribe().getName());
        }
        return apiNames;
    }

    @AuraEnabled
    public static List<FieldDeployResult> deployCustomFields(String fieldSpecsJson) {
        InspectorNativeAccess.require('ModifyMetadata', 'Creating fields');
        List<InspectorNativeFieldSpec> fieldSpecs = String.isNotBlank(fieldSpecsJson)
            ? (List<InspectorNativeFieldSpec>) JSON.deserialize(fieldSpecsJson, List<InspectorNativeFieldSpec>.class)
            : new List<InspectorNativeFieldSpec>();
        List<FieldDeployResult> results = new List<FieldDeployResult>();
        for (InspectorNativeFieldSpec spec : fieldSpecs) {
            results.add(deployOneField(spec));
        }
        return results;
    }

    private static FieldDeployResult deployOneField(InspectorNativeFieldSpec spec) {
        FieldDeployResult result = new FieldDeployResult();
        result.apiName = (String.isNotBlank(spec.fieldApiName) ? spec.fieldApiName : '(missing API name)') + '__c';

        // Checked again here even though the client validates, before any callout.
        if (String.isBlank(spec.objectApiName) || String.isBlank(spec.fieldApiName) || String.isBlank(spec.label) || String.isBlank(spec.fieldType)) {
            result.success = false;
            result.message = 'Missing required field data - nothing was sent to Salesforce.';
            return result;
        }

        Map<String, Object> payload = buildPayload(spec);
        Map<String, Object> metadata = (Map<String, Object>) payload.get('Metadata');
        metadata.put('fullName', payload.get('FullName'));
        InspectorNativeMetadataApi.Result created = InspectorNativeMetadataApi.create('CustomField', InspectorNativeMetadataApi.toXml(metadata));
        result.success = created.success;
        result.message = created.message;
        return result;
    }

    @TestVisible
    private static Map<String, Object> buildPayload(InspectorNativeFieldSpec spec) {
        Map<String, Object> metadata = new Map<String, Object>();
        metadata.put('label', spec.label);
        metadata.put('type', spec.fieldType);
        if (String.isNotBlank(spec.description)) {
            metadata.put('description', spec.description);
        }
        if (String.isNotBlank(spec.helpText)) {
            metadata.put('inlineHelpText', spec.helpText);
        }
        if (UNIQUE_EXTERNAL_ID_TYPES.contains(spec.fieldType)) {
            if (spec.isUnique == true) {
                metadata.put('unique', true);
            }
            if (spec.isExternalId == true) {
                metadata.put('externalId', true);
            }
        }

        if (LENGTH_TYPES.contains(spec.fieldType)) {
            metadata.put('length', spec.length);
        }
        if (spec.fieldType == 'LongTextArea') {
            metadata.put('visibleLines', spec.visibleLines != null ? spec.visibleLines : 3);
        }
        if (PRECISION_SCALE_TYPES.contains(spec.fieldType)) {
            metadata.put('precision', spec.precision);
            metadata.put('scale', spec.scale);
        }
        if (spec.fieldType == 'Checkbox') {
            // Checkbox fields can't be required and need an explicit default.
            metadata.put('defaultValue', false);
        } else {
            metadata.put('required', spec.isRequired == true);
        }
        if (spec.fieldType == 'Picklist') {
            metadata.put('valueSet', buildValueSetMetadata(spec.picklistValues));
        }

        Map<String, Object> payload = new Map<String, Object>();
        payload.put('FullName', spec.objectApiName + '.' + spec.fieldApiName + '__c');
        payload.put('Metadata', metadata);
        return payload;
    }

    // Inline (non-global) value set.
    private static Map<String, Object> buildValueSetMetadata(List<String> picklistValues) {
        List<Map<String, Object>> picklistValueEntries = new List<Map<String, Object>>();
        for (String value : picklistValues != null ? picklistValues : new List<String>()) {
            if (String.isBlank(value)) {
                continue;
            }
            Map<String, Object> entry = new Map<String, Object>();
            entry.put('fullName', value);
            entry.put('label', value);
            entry.put('default', false);
            picklistValueEntries.add(entry);
        }
        Map<String, Object> definition = new Map<String, Object>();
        definition.put('value', picklistValueEntries);
        definition.put('sorted', false);
        Map<String, Object> valueSet = new Map<String, Object>();
        valueSet.put('valueSetDefinition', definition);
        valueSet.put('restricted', true);
        return valueSet;
    }
}
