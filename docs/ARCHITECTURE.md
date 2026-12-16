# Architecture and internals

How each tool works under the hood, where and why Apex is used, and what each component in the
package does. For installing and using the app, start with the [README](../README.md) or the
[project site](https://ilchec.github.io/salesforce-inspector-native/).

## Design principles

- **GraphQL first.** Reads and writes go through the UI API GraphQL wire adapter
  (`lightning/graphql`) and the base UI API wire adapters wherever the platform allows it. Apex is
  the exception, used only where the UI API has no equivalent - each Apex class is narrow and
  single-purpose (see "Where Apex is used" below).
- **No external scripts or static resources.** Everything renders with base Lightning components
  and plain SLDS markup. No charting libraries, no third-party bundles - nothing to vet beyond the
  metadata itself. This is why Relationship Map and Org Chart use a column layout rather than a
  drawn graph.
- **Self-contained.** Every bundle lives under the `inspectorNative` prefix. The bulk record grid
  (`inspectorNativeRecordEntry`) and its helpers are this package's own copies, so the project
  deploys on its own with no dependencies.
- **Stage, review, then write.** Every tool that changes data or metadata stages the change first
  and writes only on an explicit Save/Apply/Deploy. The one exception - Data Export & Query's
  Delete Selected - always asks for confirmation.
- **Tooling and Metadata API without setup.** The classes that call the Tooling API or the
  Metadata API call the org's own domain using a session ID read from a tiny internal Visualforce
  page (`InspectorNativeSessionId`), so no Remote Site Setting, Named Credential or Connected App is
  needed.
- **Clear permission errors.** Admin actions check the user's permission first
  (`InspectorNativeAccess`) and say which permission is missing, instead of failing with a platform
  error.

## Tab by tab

- **Create Records tab** - pick an object from a live, permission-aware list, then a layout
  (Default Layout, a specific Record Type, All Fields, or Required Only). Once both are chosen, the
  bulk create/upsert grid renders directly below the selectors: CSV import with column auto-mapping,
  match-key upserts against existing records, a Field View/Table View toggle, and save-mode options
  like ignoring layout-required fields. Finishing or cancelling resets the selectors; the results
  screen gives clickable links to every saved record.
- **Data Export & Query tab** - two inner tabs (a `lightning-tabset`) sharing one results area:
  - **SOQL Query** - a native `<textarea>` (the suggestions need its caret position, which
    `lightning-textarea` doesn't expose) with suggestions as you type, modelled on Salesforce
    Inspector's: `SELECT` on an empty editor, objects after `FROM`, then the clause keywords; fields of
    the scope's `FROM` object in SELECT/WHERE/GROUP BY/ORDER BY/HAVING (groupable/sortable/filterable
    respected per clause), following relationships (`Account.Owner.Na` describes Account, then User);
    aggregate functions; and after a comparison operator, the field's picklist values, date literals,
    booleans or `null`. A semi-join or subquery (`IN (SELECT ... FROM Contact)`) uses its own `FROM`.
    Tab/Enter accepts, ↑/↓ choose, Ctrl+Space shows, Ctrl/⌘+Enter runs. The last 20 queries are kept
    in `localStorage`. Describes come from `InspectorNativeSoqlRunner.describeFields` (cacheable,
    readable fields only), fetched on demand and cached per object.
  - **Query Builder** - object, fields (searchable checklist), a per-field function (COUNT,
    COUNT_DISTINCT, SUM, AVG, MIN, MAX - only those valid for the field type - or Group by), "Count
    records", filters (equals, comparisons, contains/starts with, IN/NOT IN, includes/excludes, is
    (not) blank; AND or OR), ORDER BY with NULLS FIRST/LAST, and LIMIT. Values are formatted by field
    type (quoted and escaped text, raw numbers/booleans, date literals, a date typed for a datetime
    field becomes midnight UTC). Once any function is used, plain fields go into GROUP BY
    automatically, as SOQL requires, and a note says so. The live SOQL preview can be run or opened
    in the editor ("Edit as SOQL").

  Both run through `InspectorNativeSoqlRunner.runQuery` (user mode). Record queries load up to
  10,000 rows, paged by Id in requests of 2,000 when the query allows it (otherwise one request with
  a display LIMIT), and show them 100 per page in the same Field View/Table View grid Create Records
  uses (`inspectorNativeRecordEntry`
  in `queryMode`): read-only until **Edit**, each edited row saved as an update against its own Id,
  **Export CSV** of the grid as it is, and **Delete Selected**. Parent fields (`Account.Owner.Name`)
  are flattened to dot-path keys server-side and render as read-only columns; child subqueries run
  but aren't shown. Columns follow the SELECT list (Apex returns keys alphabetically, and the
  flattening adds keys nobody asked for, such as `Owner.Id`). Aggregate results (AggregateResult rows,
  `exprN` names for unaliased functions) show in a read-only `lightning-datatable`; `COUNT()` runs
  through `Database.countQuery` and shows the number.

  **Export all rows** pages through the whole result by Id (keyset pagination: the user's WHERE plus
  `Id > :lastId ORDER BY Id LIMIT 2000`, Id added to the SELECT for paging and dropped from the CSV
  if not asked for), up to the user's LIMIT or 50,000 rows. A query sorted by something other than Id
  or using OFFSET can't be paged that way and is fetched in one request instead. Parsing, suggestions,
  the builder's SOQL and all this rewriting are pure functions in `inspectorNativeSoqlUtils`.

  **Delete Selected** bulk-deletes checked rows via an immediate GraphQL mutation, asks for
  confirmation first, and is the only action in this app that writes to the org the moment you
  click it rather than staging a change to review and Save.
- **Field Creator tab** - pick an object, then build a table of fields to create: one row per field
  with Label, API Name, and Type visible. Two per-row buttons cover everything else:
  - **Options** - a modal showing only the inputs relevant to that row's field type (Length,
    Visible Lines, Precision/Scale, picklist values, Description, Help Text, Required, Unique/
    External ID where applicable).
  - **Permissions** - a modal listing your org's permission sets (searchable) with Edit/Read
    checkboxes per row, plus **Apply to All Fields** to copy the current row's selections to every
    other row. Applied automatically after a field is successfully created.

  Use the **clone** icon on a row to duplicate it (including its Options/Permissions selections).
  Modeled on the real [Salesforce Inspector Reloaded](https://tprouvot.github.io/Salesforce-Inspector-reloaded/field-creator/)
  browser extension's Field Creator tool. Supports the twelve standalone field types - Text, Text
  Area (Long), Checkbox, Number, Currency, Percent, Date, Date/Time, Email, Phone, URL, Picklist.
  **Lookup and Master-Detail relationship fields aren't supported** - they need a referenceTo object
  picker, delete-constraint choices, and junction-object rules, a bigger commitment than the rest.

  Each field is created with its own synchronous Metadata API `createMetadata` call
  (`InspectorNativeMetadataApi`, SOAP on the org's own domain), so each field's success or failure,
  with the API's error message, is known immediately. The session ID comes from the internal
  Visualforce page `InspectorNativeSessionId` (just `{!$Api.Session_ID}`), read with
  `PageReference.getContent()`, because `UserInfo.getSessionId()` from a Lightning context isn't
  accepted by the API. Needs Customize Application and Modify Metadata.
- **Picklist Manager tab** - pick an object, then a custom picklist field on it, and view every
  value (active and inactive), add new ones, activate/deactivate existing ones, rename them, and
  reorder them (Move Up/Down). The field is read with the Metadata API's `readMetadata`
  (`InspectorNativeMetadataApi.read`), and Save sends the whole field back with `updateMetadata`,
  with the `<value>` entries replaced by the edited list in its current order. Scoped to custom
  picklist fields with their own value set; a field built on a Global Value Set gets a clear error.
  A value's default flag is shown but not editable. Needs Customize Application and Modify Metadata.

  **Rename edits a value's label only; the Value (API name) of an existing row can't be changed.**
  Renaming a label leaves existing records unchanged. Changing the API name would need Setup's
  Replace flow to migrate records, which the API doesn't offer.

  **There is no Delete Value action.** The Metadata API can only deactivate a value (the Active
  toggle). Deleting a value, optionally replacing it on existing records, is only available in
  Setup.
- **Impact Analysis tab** - where a piece of metadata is used ("Where is it used?") or what it
  references ("What does it use?"), via Salesforce's Dependency API. Three inputs: the metadata type
  (always shown), the name (a search list loaded for that type), and for objects the field (optional
  for Object, where blank means the whole object; required for Field). Types: Object, Field, Apex
  Class, Apex Trigger, Flow, Lightning Web Component, Aura Component, Visualforce Page and Component,
  Custom Label, Static Resource, Lightning Page, Button or Link, Field Set, Validation Rule, Record
  Type, Quick Action, Global Value Set, Custom Tab, Lightning App, Email Template, Permission Set,
  Permission Set Group, Profile, Queue and User.

  The Dependency API looks components up by Id only. `listComponents` lists a type's names with the
  Ids they stand for (a Tooling or data API query per type, `SOURCES` in the Apex class);
  `analyze` queries `MetadataComponentDependency` by `RefMetadataComponentId` (where used) or
  `MetadataComponentId` (what it uses), 100 Ids per query. Objects resolve through
  `EntityDefinition.DurableId` (01I... for custom objects, the API name for standard ones) and fields
  through `FieldDefinition.DurableId` (00N...); both need only View Setup. Analysing an object covers
  the object and every custom field on it, and each result names the fields it touches. Analysing a
  field also returns what references its object without naming the field, in a separate section: a
  Flow that creates the object's records never mentions the field, but fails once it is required.
  Standard fields aren't tracked by the API; the tab says so and shows the object's references.
  Dependencies are recorded per Flow version, not always on the active or latest one, so a Flow is
  analysed through every version (`Flow WHERE DefinitionId = ...`), and the results show each Flow
  once.

  Every result links to the component: Flow Builder for Flows, App Builder for Lightning pages, Object
  Manager for objects, the type's Setup page otherwise (`componentUrl`). Results can be filtered and
  exported as CSV. A banner states the API's limits (no reports or standard fields, 2,000 rows per
  query, less complete Flow coverage). Read-only.
- **Audit Logs tab** - two inner tabs. **Inspector Changes** lists the saves made through this app:
  every tool that writes (Create Records, Data Export & Query, Data Masking, Field Creator, Picklist
  Manager, Permissions and Groups, FLS Matrix) calls `logChange` from
  `inspectorNativeAuditLogUtils` after a save, with one item per record, field, value or assignment
  and its result. `InspectorNativeAuditLog.recordChange` stores one
  `Salesforce_Inspector_Native_Audit_Log__c` record (Tool, Action, Target, Status, Succeeded,
  Failed, Summary, and the items as JSON in Details, cut at whole items when too long). The insert
  runs in system mode, so users need only Read on the object and can't change their entries;
  sharing is Private, so users see their own and the Admin set (View All) sees everyone's. Logging
  never fails a save: errors only go to the console. Data Masking logs record Ids, never values.
  **Setup Audit Trail** queries `SetupAuditTrail` in user mode (View Setup needed) for up to 180 days.
  Both lists filter by date and tool or section in Apex (at most 2,000 rows) and by status or text in
  the browser, and export as CSV.
- **Translation Finder tab** - type text and see every place in the org's metadata it could be,
  grouped by type: Custom Label, Object, Field (label *or* help text - shown as separate matches so
  it's clear which one matched), and Picklist Value. Solves a specific Translation Workbench
  annoyance: that tool makes you already know exactly what you're translating (Setup Component =
  Custom Label, or Custom Field, or Picklist Value, etc.) before it'll show you anything - this tab
  is the opposite, a free-text lookup so you can tell it a piece of text and see what it might be, no
  prior knowledge needed. Object and Field matches are scoped to custom (`__c`) API names only -
  Translation Workbench only lets you translate custom object labels and custom field labels/help
  text, not standard ones (Salesforce ships those translations itself). **Picklist Value matches are
  not scoped to custom fields** - Translation Workbench also lets you translate picklist values on
  standard fields (e.g. `Opportunity.StageName`'s own values), a different scope than Picklist
  Manager's own edit scope above.

  Each result links somewhere useful, though not identically - there's no way to deep-link straight
  into a specific item's own Translation Workbench entry (it's a picker-based Setup UI: you land on
  the screen, then pick Setup Component/object/field/language yourself). **Custom Label** results
  link to that label's own Setup detail page via its raw record Id (`/{id}`, universal Salesforce
  record routing, not a guessed page name) - that page has its own per-language **Override** related
  list, so a translation goes in right there, no separate wizard needed. **Object** results link to
  that object's own Setup detail page, the same link-out Schema Explorer already offers.
  **Field/Picklist Value** results link straight to Translation Workbench's **Translate** screen
  (`/lightning/setup/LabelWorkbenchTranslate/home`) rather than the field's Setup detail page, since
  Setup detail pages don't have anything translation-related on them at all - not deep-linked to that
  specific field, but the right screen instead of making you hunt for it via Setup's own Quick Find.

  Custom Labels are found with a Tooling API `ExternalString` query (own-domain, `InspectorNativeSessionId`
  session bridge, no Remote Site Setting) - they're the one thing here not reachable through a plain
  Schema describe. Everything else (Object/Field/Picklist Value matches) comes from a live
  `Schema.getGlobalDescribe()` scan with no callout at all, the same mechanism
  `InspectorNativeObjectPicker` already uses to list objects. That scan runs across every custom
  object/field in the org on every search - real but not necessarily fast in a very large org with
  several managed packages installed, called out with a persistent caveat banner. **Results are
  capped at 100**, with the scan exiting as soon as the cap is hit. Requires at least 2 characters
  before searching at all.
- **Permissions and Groups tab** - bulk-assign Permission Sets, Permission Set Groups, and Public
  Groups to a set of users in one operation. A 3-step inline flow: pick which items to assign from a
  searchable, type-filterable table; pick which users to assign them to (server-searched by name/
  username/email); review and commit. An optional expiration date applies to Permission Set/
  Permission Set Group grants only - Public Group membership has no expiration concept on the
  platform, so the date input is hidden when only Public Groups are selected.

  Re-running the assignment for a user who already has a selected item updates that assignment's
  expiration date rather than erroring. Every (user × item) combination gets its own result row, so
  a partial failure never hides what did work.
- **Limits and Licenses tab** - two read-only sub-tabs, refreshed on demand:
  - **Limits** - every org limit `System.OrgLimits` reports as applicable to this org, as gauges,
    sorted by usage percentage descending.
  - **Licenses** - User License and Permission Set License usage, as bars with a "used / total"
    count alongside each one.
- **Debug Logs tab** - two parts. **Logging** lists unexpired trace flags (who, type, debug level,
  time left, with +1 hour and Turn off) and starts one for a user, Apex class or Apex trigger with a
  debug level and a duration (up to 24 hours). An existing trace flag for the same user, class or
  trigger is updated rather than duplicated. Two preset debug levels (`SIN_Detailed`, `SIN_Light`)
  are offered first and created through the Tooling API the first time they're picked. **Logs**
  lists the latest 1,000 `ApexLog` rows with the org's debug log storage use (against Salesforce's
  1,000 MB cap, above which no trace flag can be added). In the background the tab reads the newest
  300 logs (up to 2 MB each, ten per call) and `InspectorNativeDebugLogs.getLogSummaries` returns
  what each one ran (its `CODE_UNIT_STARTED` names: classes, triggers, flows, anonymous Apex), its
  first error and its debug/SOQL/DML counts, so the list can show and search them. A log of up to
  3 MB opens in `inspectorNativeDebugLogViewer`, which parses it in the browser
  (`inspectorNativeDebugLogUtils.parseLog`): overview with errors and limit use, the code unit tree
  with times and counts, debug output, queries grouped by text (repeated first) and DML, and the
  full log with search and event filters. Downloads use Salesforce's own
  `/servlet/servlet.FileDownload?file=<log Id>` link, so any size works. Selected logs, or all
  (optionally one user's), are deleted through the REST API's composite delete, 200 per call.
  All calls go through `InspectorNativeRestClient` with the user's own session, so Salesforce
  applies its own permission check (View All Data). Trace flag changes and deletions are logged
  to Audit Logs.
- **Schema Explorer tab** - pick an object, browse every field it has in one searchable table:
  label, API name, type, required/unique/external ID/createable/updateable, and what a reference
  field points to. Entirely `getObjectInfo`-driven. Each row's pencil icon opens that field's Setup
  detail page in a new tab.
- **Relationship Map tab** - pick an object and see what it looks up to (its lookup/master-detail
  fields) and what looks up to it (its child relationships), as a three-column layout - Parents |
  selected object | Children. Click any node to re-center the map on it. Each column is a
  fixed-height, independently-scrolling list, starting with the first 25 rows and revealing 25 more
  per **Show More** click.
- **Data Masking tab** - overwrite a small, fixed set of built-in fake values (name/email/phone/
  generic text) across a chosen object's records - for scrubbing a sandbox before handing it to a
  vendor or QA, without Data Loader. No new Apex at all: reuses `InspectorNativeSoqlRunner` (the
  same read path Data Export & Query uses) for the read, and this app's existing GraphQL mutation
  builders (the same ones Data Export & Query trusts to save edited rows) for the write. **Preview-
  then-apply, not a silent overwrite** - Preview runs the read and generates the replacement values
  without touching anything; Apply is the only step that writes, and shows exactly what changed per
  record afterward. Field picker is restricted to updateable text/email/phone fields - a formula,
  picklist, or system field either can't be written to or would need a type-appropriate generator
  this tool doesn't offer, so neither is ever offered as a masking target. A run reads 200 records
  by default and up to 10,000, written in batches of 100; the preview and result tables show the
  first 100 rows.

  **An optional filter narrows which records get read (and therefore masked) in the first place** -
  pick any field on the object (not just the ones being masked - the point is usually to scope by
  something you're *not* masking, e.g. an environment/status flag), an operator ("Equals," or
  "Contains" for text-ish types only), and a value; multiple filters are ANDed together, no OR or
  grouping. This is the first place in this package that builds raw SOQL text with a *user-typed*
  value interpolated into it, rather than only field/object API names off constrained dropdowns -
  a real SOQL-injection-relevant spot, handled with proper single-quote/backslash escaping (and,
  for "Contains," escaping LIKE's own `%`/`_` wildcards too so a literal percent sign or underscore
  in the search text is matched literally). Boolean/numeric/Date values are formatted as unquoted
  SOQL literals per their type, not quoted strings, since SOQL requires that distinction - and since
  an unquoted literal can't lean on the same quote-escaping every other type gets, a Date value is
  independently re-validated against a strict `YYYY-MM-DD` shape (falling back to the always-safe
  `null` literal otherwise) rather than trusted just because the date picker UI normally produces
  that shape. A handful of field types (DateTime, compound types like Address/Location, encrypted
  fields, multi-select picklists) aren't offered as filter fields at all - this tool doesn't have a
  correct SOQL literal form for them.
- **FLS Matrix tab** - every field-level-security-eligible field on an object crossed with every
  editable permission set, Read/Edit checkboxes pre-loaded with current access, bulk-saveable in one
  call. Unlike Field Creator's Permissions modal (additive only - it only ever grants a
  newly-created field's permissions), this tool **is** the editor of record for a permission set's
  field access: unchecking a box and clicking Save actually removes that grant. Which fields are
  offered comes from `Schema.DescribeFieldResult.isPermissionable()`.

  A second header row covers the object's own object-level access (Read/Create/Edit/Delete/View
  All/Modify All) per permission set - field-level security is only meaningful alongside at least
  object-level Read. Checking a box enforces the same dependency chain Setup's own UI does (Edit
  implies Read; Delete implies Read+Edit; View All implies Read; Modify All implies
  Read+Edit+Delete), client-side and re-applied server-side on Save. Unlike field grants, an
  `ObjectPermissions` row is only ever upserted, never deleted directly - unchecking everything
  zeroes out its access flags, and Salesforce then removes the empty row itself, the same end state
  Setup's own "Object Settings" page leaves things in.

  With Person Accounts enabled, Salesforce makes Account Read depend on Contact Read. Whenever a
  save grants Account Read, Contact Read is granted alongside it in the same DML statement (just
  Read - nothing broader), as Setup does.

  Saving a field-level grant for a permission set that doesn't yet have object-level Read on the
  same object auto-grants that Read alongside it, in its own preceding Apex call
  (`ensureObjectReadForFieldGrants`) - Salesforce enforces object-level Read as a prerequisite for
  field-level access, and won't apply it from a DML statement earlier in the same transaction, so it
  has to land as a separately-committed call before the field-level save runs.

  **Select Permission Sets** narrows which permission sets render as matrix columns via a
  dual-listbox picker with a text filter plus Select All/Deselect All - none are shown by default,
  so an org with many permission sets renders a smaller, faster initial table and the empty state
  prompts you straight to the picker. This only changes what's initially displayed, not what the
  initial Apex call fetches.

  Only permission sets with `Type = 'Regular'` are ever offered here (and in Field Creator's
  Permissions modal) - Salesforce also has `Standard`-type permission sets, auto-provisioned
  alongside a Permission Set License (typically from an installed package or platform feature), and
  those are predefined by Salesforce and not editable via any API. Offering them would only ever
  lead to a failed save.
- **Org Chart tab** - browse the User `ManagerId` hierarchy: a "Reports To" node, the currently-
  centered user, and their Direct Reports, in the same one-hop-at-a-time, click-to-recenter
  hub-and-spoke layout Relationship Map uses, applied to people instead of object schema. Opens on
  the current user by default; a search box jumps straight to anyone else. Direct Reports use real
  cursor pagination. Entirely GraphQL - manager traversal via `Manager { Name { value } }`. No Apex
  at all.

  Inspired by, not a code port of,
  [svierk/awesome-lwc-collection's `orgChartViewer`](https://github.com/svierk/awesome-lwc-collection/tree/main/force-app/main/default/lwc/orgChartViewer)
  (MIT licensed) - that component renders a pannable/zoomable chart with PNG export, powered by a
  third-party static resource this app's no-external-scripts convention doesn't take on; this tab
  is a from-scratch reimplementation in the same spirit (search, click-to-navigate a people
  hierarchy) using this app's own established patterns instead.
- **Record Access Inspector tab** - "why can/can't user X see record Y": pick a user (the same
  server-searched picker Permissions and Groups uses) and paste a record Id, and see their Read/
  Edit/Delete/Transfer access plus overall MaxAccessLevel. Backed by `UserRecordAccess`, the
  platform's own purpose-built object for this - read-only. A meaningful result depends on the
  person running this tool being able to see the record themselves too; an empty/no-access result
  can mean either the target user genuinely has no access, or the record isn't visible to whoever's
  running the check - that ambiguity is called out directly in the tab.
- **User Comparison tab** - pick two users (the same server-searched picker Permissions and Groups/
  Record Access Inspector use) and see them side by side, grouped into six categories: Basic
  Settings (Username, Email, Alias, Title, Department, Division, Active, User Type, Time Zone,
  Locale, Language), Profile & Role (Profile, Role, Manager), Permission Sets, Permission Set Groups,
  Public Groups, and Queues. Basic Settings/Profile & Role show each user's actual value side by
  side; the other four instead render one row per distinct item across both users with a checkbox
  per side (checked = that user has it) - a checkbox column instead of repeating the item's own
  name, which is already the row's label, left-aligned under its header the same way FLS Matrix's
  own per-cell checkboxes are (not centered - a checkbox is far narrower than the column its header
  name drives, so centering it drifts it away from that header once the column is wider than either
  needs). Either way, a row where the two sides differ is visually highlighted. Every category's
  table shares the same minimum column widths, so the Item/User A/User B columns line up at the same
  position from one category's table to the next, not just within a single one. A **Show All / Show
  Only Different** toggle controls the view - defaults to different only, per category (a category
  that's fully identical simply doesn't render at all while "different only" is selected).

  Basic Settings/Profile & Role come from two independent, single-`eq`-match GraphQL queries (one per
  selected user), the same query shape Org Chart's `Manager { Name { value } }` traversal already
  proved out - `Profile { Name { value } }`/`UserRole { Name { value } }` traversal is a reasonable,
  low-risk extension of that same proven mechanism, but hasn't been used anywhere else in this app
  before, so it's the one piece of this tab most worth confirming on first live use. Permission Sets/
  Permission Set Groups/Public Groups/Queues come from `InspectorNativeUserComparison.
  getUserAssignments` (Apex, read-only, no DML) - this app has only ever queried
  `PermissionSetAssignment`/`GroupMember` via plain Apex SOQL (never GraphQL), so that's the path
  reused here too rather than an unverified GraphQL-exposure gamble. Public Group/Queue membership
  both come from the same `GroupMember` query, split by `Group.Type` (`Regular` vs `Queue`) - the
  same scoping Permissions and Groups' own assignable-items list already uses for Public Groups.
  Role-type groups are excluded since Role already has its own dedicated comparison row. Unlike FLS
  Matrix/Picklist Manager (editors, which only ever offer `Type = 'Regular'` permission sets - the
  only ones actually editable), this is read-only reporting: every permission set a user directly
  has is shown, Standard/package-provided ones included, since the point is visibility into
  everything assigned, not what's safe to edit.

- **Permission Risk tab** - every active user holding a "dangerous" system permission, rated
  red/amber/green. Which permissions count, their risk level (Critical, High, Medium) and the reason
  shown are records of the `Inspector_Native_Risky_Permission__mdt` custom metadata type
  (Permission Name, Risk Level, Description, Is Active), edited in Setup without a deploy. 34 records
  ship with the app: **Critical** - Modify All Data, Author Apex, Manage Users, Manage Profiles and
  Permission Sets, Modify Metadata, Manage Encryption Keys; **High** - View All Data, Customize
  Application, Assign Permission Sets, Manage Sharing, Manage Internal Users, Reset User Passwords and
  Unlock Users, Manage Connected Apps, Manage Auth Providers, Manage IP Addresses, Manage Login Access
  Policies, Manage Password Policies, Manage MFA in API, Manage Certificates, Manage Named
  Credentials, View Encrypted Data, Download AppExchange Packages, Bulk API Hard Delete, Query All
  Files; **Medium** - View Setup, Export Reports, Manage Roles, Transfer Record, View All Users, View
  All Profiles, Edit Read Only Fields, Password Never Expires, Manage Data Integrations, View Event
  Log Files. Only active records whose permission exists in the org's PermissionSet describe are
  queried; the others are listed in a warning on the tab.

  Apex (`getRiskReport`) finds every PermissionSet (profile-owned, regular and group-aggregate)
  granting any of them, then their active assignments to active users (at most 10,000; the tab says
  when that cap is hit). One row per user × permission × source: Profile, Permission Set, or
  Permission Set Group. "Held since" is the assignment's `SystemModstamp` - PermissionSetAssignment
  has no CreatedDate, so this is when it was made or last changed (e.g. its expiry edited); for a
  profile, when the user got it. A user is an **admin** when their profile grants Modify All Data -
  a permission set doesn't make someone an admin, since a permission set granting Modify All Data to
  a non-admin is exactly what this should flag. Salesforce-managed system users (Automated Process,
  Platform Integration User, the Analytics Cloud integration/security users, Chatter Expert) are
  flagged and hidden by default.

  The rating is client-side (`inspectorNativePermissionRiskUtils.rateRow`), so thresholds re-rate
  instantly: admins are green; a non-admin with a Critical/High permission is amber, red once held
  longer than "Too long after" (30 days by default) with no future expiry date; a Medium permission
  is green, amber after the threshold without expiry; a dormant user (no login for "Dormant after",
  90 days by default, or never) moves up one colour; system users are capped at amber and never
  dormant. Each row carries the sentences explaining its colour. Filters, sortable columns, summary
  tiles (click to filter) and a CSV export of the filtered rows.

## Where Apex is used

Everything above is UI API/GraphQL except: the object list, running SOQL, field deployment/
permissions, permission/group assignment, org info reads, the FLS matrix, the record access read,
picklist value management, dependency analysis, the User Comparison tab's Permission Set/Group/
Public Group/Queue reads, the Permission Risk report, and the Translation Finder search. Each has a narrow, single-purpose Apex
class behind it:

- `InspectorNativeObjectPicker` - `getCreatableObjects` (Create Records, Field Creator) and
  `getQueryableObjects` (Schema Explorer, Relationship Map, Data Export & Query, Data Masking, FLS Matrix,
  Picklist Manager, Impact Analysis). Read-only, cacheable - `Schema.getGlobalDescribe()` isn't
  reachable client-side.
- `InspectorNativeSoqlRunner` - runs an arbitrary SOQL query via `Database.query(soql,
  AccessLevel.USER_MODE)`, the modern way to enforce the running user's own CRUD/FLS/sharing on a
  dynamic query (and `Database.countQuery` for `SELECT COUNT()`), plus `describeFields`, a cacheable
  describe of an object's readable fields for the editor's suggestions and the Query Builder.
  Read-only - `Database.query` can only ever execute a SELECT. Used by Data Export & Query, and
  reused as-is by Data Masking's own read step (a plain `SELECT` it builds client-side).
- `InspectorNativeFieldCreator` - builds a `CustomField` definition per requested field and
  creates it with `InspectorNativeMetadataApi.create`.
- `InspectorNativeMetadataApi` - a small Metadata API SOAP client (`readMetadata`,
  `createMetadata`, `updateMetadata`) on the org's own domain, with the session ID from
  `InspectorNativeSessionId`. A SOAP fault becomes an `AuraHandledException` with the fault text.
- `InspectorNativeAccess` - checks whether the running user has a system permission (through any
  assigned permission set or the profile, or Modify All Data), and throws a readable
  `AuraHandledException` naming the missing permission and the Admin permission set. Called at the
  start of every admin action.
- `InspectorNativeFieldPermissions` / `InspectorNativeFlsMatrix` - grant/revoke field-level and
  object-level access via plain SOQL/DML, no callout needed (`PermissionSet`, `FieldPermissions`,
  and `ObjectPermissions` are all normal queryable/DML-able objects).
- `InspectorNativePermissionAssignment` - lists assignable Permission Sets/Groups/Public Groups,
  searches users, and performs the assignment via `PermissionSetAssignment`/`GroupMember`.
- `InspectorNativeOrgInfo` - reads `UserLicense`/`PermissionSetLicense` and
  `System.OrgLimits.getMap()`. Read-only.
- `InspectorNativeRecordAccess` - reads `UserRecordAccess` for a given user + record Id. Read-only.
  `UserRecordAccess` has real, enforced query constraints: the WHERE clause must filter on a single
  `UserId` and a single `RecordId`, only `RecordId`/the `Has*Access` fields/`MaxAccessLevel` may be
  selected, and `RecordId` must be explicitly in the SELECT list too even though it's already
  pinned in the WHERE clause.
- `InspectorNativePicklistManager` - reads a custom picklist field with
  `InspectorNativeMetadataApi.read`, and saves it back with `updateRecord` after replacing its
  `<value>` entries.
- `InspectorNativeDependencyAnalysis` - looks up the field's or object's Id from
  `FieldDefinition`/`EntityDefinition.DurableId`, then queries `MetadataComponentDependency` for
  what references it. Both are Tooling API queries over HTTP; `MetadataComponentDependency` isn't
  queryable from Apex SOQL. Read-only.
- `InspectorNativeUserComparison` - reads a user's directly-assigned Permission Sets, Permission Set
  Groups, Public Group membership, and Queue membership (`PermissionSetAssignment`/`GroupMember`,
  plain SOQL) for the User Comparison tab. Read-only, `with sharing`, no DML anywhere - same
  low-risk tier as `InspectorNativeOrgInfo`/`InspectorNativeRecordAccess`.
- `InspectorNativePermissionRisk` - `getRiskReport` for the Permission Risk tab: PermissionSet and
  PermissionSetAssignment in user mode, with the permission fields checked against the org's
  describe first (they vary by edition and API version). Read-only, no DML, no callout. Needs
  View Setup and Configuration to read permission sets and assignments.
- `InspectorNativeTranslationSearch` - `search` for the Translation Finder tab. Custom Label matches
  come from a Tooling API `ExternalString` query; Object/Field/Picklist Value matches come from a
  `Schema.getGlobalDescribe()` scan. Read-only.

`InspectorNativeFieldCreator`, `InspectorNativePicklistManager`, `InspectorNativeDependencyAnalysis`
and `InspectorNativeTranslationSearch` make HTTP callouts (Metadata API or Tooling API) to the org's
own domain with the `InspectorNativeSessionId` session; no Remote Site Setting is needed.
`InspectorNativeFieldCreator`, `InspectorNativeFieldPermissions`, `InspectorNativePermissionAssignment`,
`InspectorNativeFlsMatrix` and `InspectorNativePicklistManager` change org schema or security, and
each checks the needed permission with `InspectorNativeAccess` first. The rest are read-only.

## Tab visibility

Which tabs show up in the left-hand nav is controlled by `Salesforce_Inspector_Native_Tab__mdt`, a
custom metadata type with one record per tab and a single `Is_Enabled__c` checkbox.
`inspectorNativeApp` reads it via a plain GraphQL query on load - no Apex involved. All sixteen
tabs ship enabled by default.

To show or hide a tab: Setup → Custom Metadata Types → **Salesforce Inspector Native Tab** → Manage
Records → open the record for that tab → toggle **Is Enabled** → Save. Takes effect the next time
the app loads - no redeploy needed. The app's own **Tab Settings** nav item links straight there.

A tab whose record doesn't exist, or whose config fails to load for any reason, defaults to
**visible** - a missing record or a failed read should never silently hide a feature nobody meant
to hide.

## Setting it up

1. Deploy the project (see the README's Quickstart). This deploys two permission sets.
2. Assign **Salesforce Inspector Native** to everyone who uses the app. It grants the app, its tab,
   its Apex classes and the internal Visualforce page - **no** object, field or record access. The
   app only works with the objects, fields and records the user can already reach through their
   profile and other permission sets, and editing or deleting a record needs the usual access to
   it.
   - Data Export & Query gives general-purpose SOQL query access, like Data Loader or Workbench, so
     assign it with the same care. Data Masking reads with the same access and writes with the
     user's own edit access to the fields.
3. Also assign **Salesforce Inspector Native Admin** to people who administer the org with the app.
   It adds these system permissions, and no object or record access:

   | Tools | Permission |
   |---|---|
   | Field Creator, Picklist Manager | Customize Application + Modify Metadata Through Metadata API Functions |
   | FLS Matrix saving, Field Creator's field permissions | Manage Profiles and Permission Sets |
   | Permissions and Groups | Assign Permission Sets (public groups need Manage Users, which the set doesn't include) |
   | Impact Analysis, Permission Risk, Setup Audit Trail | View Setup and Configuration |

   If Translation Workbench is on, Salesforce also requires Manage Translation alongside Customize
   Application. Orgs without Translation Workbench reject that permission, so the set leaves it out;
   add `ManageTranslation` to the set's XML before deploying to an org that has it on.

   A user without one of these sees a message naming the missing permission instead of a platform
   error. The other tabs are read-only and need only the base permission set.
4. App Launcher → search "Salesforce Inspector Native".

## Package contents

| Component | Role |
|---|---|
| `inspectorNativeApp` | Shell, exposed as the app's Custom Tab (`lightning__Tab`) - vertical nav on the left, active tab's content on the right, About/Tab Settings admin pages. Owns tab-visibility/selected-tab state (reads `Salesforce_Inspector_Native_Tab__mdt` via GraphQL). |
| `Salesforce_Inspector_Native_Tab__mdt` (Custom Metadata Type) | One record per tab, `Is_Enabled__c` checkbox - controls what `inspectorNativeApp` shows. |
| `inspectorNativeCreateRecords` | Create Records tab content: object combobox, layout combobox, and `inspectorNativeRecordEntry` rendered inline once both are chosen. |
| `inspectorNativeFieldCreator` | Field Creator tab content: object picker, field table (add/remove/clone rows), client-side validation, calling `InspectorNativeFieldCreator` then `InspectorNativeFieldPermissions.grantFieldPermissions` for any created field with permissions configured. |
| `inspectorNativeFieldOptions` | "Set Field Options" modal for one Field Creator row. |
| `inspectorNativeFieldPermissions` | "Set Field Permissions" modal for one Field Creator row - lists permission sets via `InspectorNativeFieldPermissions.getAssignablePermissionSets`. |
| `inspectorNativePermissionsGroups` | Permissions and Groups tab content: the 3-step select-items/select-users/results flow, via `InspectorNativePermissionAssignment`. |
| `inspectorNativeLimitsAndLicenses` | Limits and Licenses tab shell, nesting the two sub-tabs below. |
| `inspectorNativeLimits` | Limits sub-tab: org limits as gauges via `InspectorNativeOrgInfo.getOrgLimits`. |
| `inspectorNativeLicenses` | Licenses sub-tab: License usage as bars via `InspectorNativeOrgInfo.getLicenseUsage`. |
| `inspectorNativeRecordEntry` | The grid/CSV/matching/save engine - a plain inline `LightningElement`. Also owns `queryMode` (Data Export & Query's edit-existing-records path). |
| `inspectorNativeSchemaExplorer` | Schema Explorer tab content: object picker + searchable field table, via `inspectorNativeSchemaExplorerUtils`. |
| `inspectorNativeSchemaExplorerUtils` | Pure functions: building/searching the field row list from a `getObjectInfo` response. |
| `inspectorNativeRelationshipMap` | Relationship Map tab content: object picker + the three-column parent/child layout, via `inspectorNativeRelationshipMapUtils`. |
| `inspectorNativeRelationshipMapUtils` | Pure functions: building the parent/child lists and capping how many of each render. |
| `inspectorNativeDataExport` | Data Export & Query tab content: the SOQL editor with suggestions and history, the Query Builder, results (record grid, aggregate table or count), and the paged "export all rows" CSV download. |
| `inspectorNativeSoqlUtils` | Pure functions: SOQL clause parser, autocomplete context/suggestions/insertion, the Query Builder's SOQL generator, display-limit and keyset-page rewriting, result column order, query history. |
| `inspectorNativeFlsMatrix` | FLS Matrix tab content: object picker + the field x permission-set grid + the object-level-access header row, via `inspectorNativeFlsMatrixUtils`. |
| `inspectorNativeFlsMatrixUtils` | Pure functions: merging server state with in-progress unsaved edits, the Edit-implies-Read field checkbox toggle logic, and the object-level-access checkbox toggle/dependency-cascade logic. |
| `inspectorNativeOrgChart` | Org Chart tab content: search box, Reports To/centered-user/Direct Reports layout, via `inspectorNativeOrgChartUtils`. |
| `inspectorNativeOrgChartUtils` | Pure functions: building the user/manager/direct-reports/search GraphQL queries and extracting rows from their responses. |
| `inspectorNativeRecordAccess` | Record Access Inspector tab content: user search (reusing `InspectorNativePermissionAssignment.searchUsers`), record Id input, and the results, via `InspectorNativeRecordAccess`. |
| `inspectorNativeUserComparison` | User Comparison tab content: two user pickers (reusing `InspectorNativePermissionAssignment.searchUsers`) + the Show All/Different Only toggle + one table per category, via `inspectorNativeUserComparisonUtils` and `InspectorNativeUserComparison` (Apex). |
| `inspectorNativePermissionRisk` | Permission Risk tab content: thresholds, filters, summary tiles, sortable table, permission list and CSV export, via `inspectorNativePermissionRiskUtils` and `InspectorNativePermissionRisk` (Apex). |
| `inspectorNativePermissionRiskUtils` | Pure functions: the red/amber/green rating with its reasons, joining rows with permission definitions, summary counts, filtering, sorting, CSV. |
| `inspectorNativeUserComparisonUtils` | Pure functions: building each user's GraphQL comparison query, flattening its response, building field-diff and set-diff rows, and filtering to differences only. |
| `inspectorNativeDataMasking` | Data Masking tab content: object/field picker + optional filter builder + preview-then-apply flow, via `inspectorNativeDataMaskingUtils`. Calls `InspectorNativeSoqlRunner` (read) and `inspectorNativeRecordEntryUtils`'s mutation builders (write) directly - no Apex class of its own. |
| `inspectorNativeDataMaskingUtils` | Pure functions: eligible-field filtering, the masking read query, the fake-value generators, and building the preview/mutation row shapes `inspectorNativeRecordEntryUtils`'s mutation builders expect. |
| `inspectorNativePicklistManager` | Picklist Manager tab content: object/picklist-field picker + the value table (view/add/activate/deactivate/rename/reorder), via `inspectorNativePicklistManagerUtils`, calling `InspectorNativePicklistManager` (Apex) for the Metadata API read and save. |
| `inspectorNativePicklistManagerUtils` | Pure functions: filtering custom picklist fields, duplicate-value checks, and value list edits (toggle active, append new). |
| `inspectorNativeDependencyAnalysis` | Impact Analysis tab content: type, name and field pickers, the direction switch, and grouped, linked results, via `inspectorNativeDependencyAnalysisUtils`, calling `InspectorNativeDependencyAnalysis` (Apex). |
| `inspectorNativeDependencyAnalysisUtils` | Pure functions: the metadata types offered, Setup links per component type, name search, building the result sections (field vs object-only references), filtering and CSV. |
| `inspectorNativeAuditLogs` | Audit Logs tab content: the Inspector Changes and Setup Audit Trail lists with filters, expandable details and CSV export, calling `InspectorNativeAuditLog` (Apex). |
| `inspectorNativeAuditLogUtils` | `logChange` (used by every tool that writes) and pure helpers: building log entries, parsing details, filtering and CSV. |
| `inspectorNativeDebugLogs` | Debug Logs tab content: trace flags (start, extend, turn off), the log list with background summaries, filters, auto refresh, download and delete, calling `InspectorNativeDebugLogs` and `InspectorNativeTraceFlags` (Apex). |
| `inspectorNativeDebugLogViewer` | One debug log: overview, what ran, debug output, queries and DML, and the full log with search, event filters and "Show in log". |
| `inspectorNativeDebugLogUtils` | Pure functions: parsing a debug log into entries and sections (`parseLog`), grouping repeated queries, filtering logs and log lines, and formatting sizes, durations and time left. |
| `inspectorNativeTranslationSearch` | Translation Finder tab content: a single search box + grouped results, via `inspectorNativeTranslationSearchUtils`, calling `InspectorNativeTranslationSearch` (Apex) for the Custom Label Tooling API callout and the describe-based Object/Field/Picklist Value scan. |
| `inspectorNativeTranslationSearchUtils` | Pure functions: grouping search results by item type and building each result's View in Setup link. |
| `InspectorNativeRecordAccess` (Apex) | Read-only `UserRecordAccess` lookup for a given user + record Id. |
| `InspectorNativeObjectPicker` (Apex) | Read-only, cacheable object lists (`getCreatableObjects`, `getQueryableObjects`). |
| `InspectorNativeSoqlRunner` (Apex) | Read-only SOQL execution (records, aggregates, `COUNT()`) and field describes for Data Export & Query; also Data Masking's read step. |
| `InspectorNativePermissionRisk` (Apex) | Who holds which dangerous system permission, through what, since when (`getRiskReport`) - for the Permission Risk tab. Read-only, no DML. |
| `InspectorNativeFieldCreator` (Apex) | Builds a `CustomField` definition per requested field and creates it through `InspectorNativeMetadataApi`. |
| `InspectorNativeMetadataApi` (Apex) | Metadata API SOAP client (`read`, `create`, `updateRecord`) on the org's own domain. |
| `InspectorNativeAccess` (Apex) | Checks the running user's system permissions and throws a readable error naming a missing one. |
| `InspectorNativeFieldSpec` (Apex) | One field to create - what `deployCustomFields`'s `fieldSpecsJson` parameter deserializes into. |
| `InspectorNativeSessionId` (Visualforce page) | Internal session-ID bridge for the Metadata API and Tooling API callouts - renders `{!$Api.Session_ID}`, read back via `PageReference.getContent()`. Never navigated to directly. |
| `InspectorNativeFieldPermissions` (Apex) | Lists assignable permission sets (`Type = 'Regular'` only) and grants field-level Read/Edit access - for the Permissions modal, shared by FLS Matrix. |
| `InspectorNativeFieldPermissionGrant` (Apex) | One permission set's Read/Edit selection for a field - a parameter type for `grantFieldPermissions`. |
| `InspectorNativePermissionAssignment` (Apex) | Lists assignable Permission Sets/Groups/Public Groups, searches users, performs bulk assignment. |
| `InspectorNativeOrgInfo` (Apex) | Read-only license usage and org limit reads. |
| `InspectorNativeFlsMatrix` (Apex) | Reads the full field x permission-set matrix plus object-level access, auto-grants object-level Read where a field grant needs it (`ensureObjectReadForFieldGrants`), and bulk-saves both (`saveFieldPermissions`). |
| `InspectorNativeFlsGrant` (Apex) | One (field, permission set) cell's desired Read/Edit state - a parameter type for `saveFieldPermissions`. |
| `InspectorNativeObjectPermissionGrant` (Apex) | One permission set's desired object-level access on the FLS Matrix's object - the other parameter type for `saveFieldPermissions`. |
| `InspectorNativePicklistManager` (Apex) | Reads a custom picklist field through the Metadata API and saves its edited value list (`getPicklistValues`, `savePicklistValues`) - for the Picklist Manager tab. |
| `InspectorNativeDependencyAnalysis` (Apex) | Lists components of a metadata type (`listComponents`) and an object's fields (`listObjectFields`), and queries the Tooling API's `MetadataComponentDependency` in either direction (`analyze`) - for the Impact Analysis tab. Read-only. |
| `InspectorNativeDebugLogs` (Apex) | Lists debug logs with storage use (`getLogs`), summarizes what logs ran (`getLogSummaries`), returns a log's text (`getLogBody`) and deletes logs (`deleteLogs`, `deleteAllLogs`) - for the Debug Logs tab. |
| `InspectorNativeTraceFlags` (Apex) | Trace flags and debug levels through the Tooling API: `getLoggingState`, `getTraceTargets`, `startLogging`, `extendLogging`, `stopLogging`; creates the two preset debug levels on first use. |
| `InspectorNativeRestClient` (Apex) | REST and Tooling API client on the org's own domain with the user's session: queries (with paging), create, PATCH, DELETE, and readable errors. Used by the Debug Logs classes. |
| `InspectorNativeRestMock` (Apex, test only) | Rule-based `HttpCalloutMock` for `InspectorNativeRestClient` callouts. |
| `InspectorNativeAuditLog` (Apex) | Stores change log entries (`recordChange`, system-mode insert) and reads them (`getChanges`) and the Setup Audit Trail (`getSetupAuditTrail`) in user mode - for the Audit Logs tab. |
| Custom Object (`Salesforce_Inspector_Native_Audit_Log__c`) | One record per save made through the app. Private sharing; the base set reads own entries, the Admin set reads all. |
| Custom Metadata Type (`Inspector_Native_Risky_Permission__mdt`) | The permissions Permission Risk reports and their risk level. |
| `InspectorNativeTranslationSearch` (Apex) | Free-text lookup across Custom Labels (Tooling API `ExternalString` query), and Objects/Fields/Picklist Values (`Schema.getGlobalDescribe()` scan) (`search`) - for the Translation Finder tab. Read-only, results capped at 100. |
| `InspectorNativeUserComparison` (Apex) | Reads a user's directly-assigned Permission Sets, Permission Set Groups, Public Group membership, and Queue membership (`getUserAssignments`) - for the User Comparison tab. Read-only, no DML. |
| Custom Tab / Custom Application (`Salesforce_Inspector_Native`) | App Launcher entry point. |
| Permission Set (`Salesforce_Inspector_Native`) | Grants the app, its tab, all Apex classes, access to the `InspectorNativeSessionId` Visualforce page and the two custom metadata types, and Read on the audit log (own entries) - no other object/field permissions, see "Setting it up" above. |
| Permission Set (`Salesforce_Inspector_Native_Admin`) | Added on top of the base set for admins: Customize Application, Modify Metadata, Manage Profiles and Permission Sets, Assign Permission Sets, View Setup and related permissions (add Manage Translation in orgs with Translation Workbench on). No object or record access, except reading everyone's audit log entries. |
| `inspectorNativeCsvUtils`, `inspectorNativeQueryBridge`, `inspectorNativeRecordEntryUtils`, `inspectorNativeSharedUtils`, `inspectorNativeMapping`, `inspectorNativeFormField` | Supporting bundles for the grid: CSV parsing/mapping, the GraphQL query-to-Promise bridge, column/mutation-building utilities, shared toast/navigation/field-model helpers, the CSV-to-field mapping dialog, and the typed form-field renderer. |
