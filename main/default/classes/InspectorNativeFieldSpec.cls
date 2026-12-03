/**
 * One field to create, for InspectorNativeFieldCreator.deployCustomFields. A top-level class
 * because the LWC sends the list as JSON that is deserialized into this type.
 */
public class InspectorNativeFieldSpec {
    @AuraEnabled
    public String objectApiName;
    @AuraEnabled
    public String label;
    @AuraEnabled
    public String fieldApiName; // without the __c suffix - appended in buildFullName
    @AuraEnabled
    public String fieldType; // one of Text/LongTextArea/Checkbox/Number/Currency/Percent/Date/DateTime/Email/Phone/Url/Picklist
    @AuraEnabled
    public Integer length;
    @AuraEnabled
    public Integer precision;
    @AuraEnabled
    public Integer scale;
    @AuraEnabled
    public Integer visibleLines;
    @AuraEnabled
    public Boolean isRequired;
    @AuraEnabled
    public String description;
    @AuraEnabled
    public String helpText;
    @AuraEnabled
    public Boolean isUnique;
    @AuraEnabled
    public Boolean isExternalId;
    @AuraEnabled
    public List<String> picklistValues;
}
