<img width="1376" height="768" alt="Salesforce Inspector Native banner" src="https://github.com/user-attachments/assets/37c4f72c-890c-45c7-90b2-311028304c6c" />

# Salesforce Inspector Native

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
![Salesforce API 67.0](https://img.shields.io/badge/Salesforce%20API-67.0-00A1E0)
![No browser extension](https://img.shields.io/badge/install-metadata%20only-0176D3)

Eighteen admin and developer tools in one Lightning app: query and bulk-edit data, export and mask
it, explore and change schema, manage permissions, inspect users and org limits, and read debug logs. It installs as
plain Salesforce metadata, so there's no browser extension, Data Loader or local install.

**[Watch the demo and read the usage guide →](https://ilchec.github.io/salesforce-inspector-native/)**

## Who this is for

It's built for people on **managed, locked-down devices**. That includes places where IT policy, a
lack of local admin rights, or a browser-extension allowlist rules out Data Loader or Salesforce
Inspector Reloaded. This app runs entirely inside your org, on Salesforce's own domain. You open it
from the App Launcher like any other app. You don't need to install anything locally or get an
extension approved, and IT gets the same review as any other custom Lightning app.

## Quickstart

You need the [Salesforce CLI](https://developer.salesforce.com/tools/salesforcecli) (`sf`).

```bash
git clone https://github.com/ilchec/salesforce-inspector-native.git
cd salesforce-inspector-native

sf org login web --alias myorg
sf project deploy start --target-org myorg
```

Then:

1. Assign the **Salesforce Inspector Native** permission set: Setup → Permission Sets →
   Salesforce Inspector Native → Manage Assignments → Add Assignment.
2. For people who should also change schema, field access or permission assignments, assign
   **Salesforce Inspector Native Admin** too (see [Setting it up](#setting-it-up)).
3. Open the App Launcher and search for **Salesforce Inspector Native**.

The [setup video](https://ilchec.github.io/salesforce-inspector-native/#install) shows these steps,
plus granting admins the extra permissions some tools need and hiding tools you don't want.

Try it in a sandbox or Developer Edition org first. Several tools change data, schema or
security (see [What writes to your org](#what-writes-to-your-org)).

## The tools

| Section | Tool | What it does |
|---|---|---|
| **Data** | Create Records | Bulk create or upsert records in a grid. Paste from Excel, import a CSV with column auto-mapping, or type rows directly. |
| | Data Export & Query | Write SOQL with suggestions as you type (objects, fields, relationships, picklist values, keywords), or build the query point and click: fields, aggregate functions (COUNT, SUM, AVG, MIN, MAX), group by, filters, sort and limit. View, inline-edit or bulk-delete the results, and export every matching row to CSV (up to 50,000). |
| | Data Masking | Overwrite names, emails, phones and text with fake values on filtered records, for scrubbing a sandbox. Preview first, then apply. |
| **Schema** | Schema Explorer | Every field on an object in one searchable table: type, references, required, unique, external ID, createable, updateable. |
| | Relationship Map | What an object looks up to and what looks up to it. Click any node to re-center the map on it. |
| | Field Creator | Define several custom fields at once, with type-specific options and field-level security, and deploy them in one go. |
| | Picklist Manager | Add, rename, reorder, activate and deactivate custom picklist values. |
| | Impact Analysis | Where any piece of metadata is used, or what it uses: objects (with all their fields), fields, Apex, Flows, components, pages, labels, permission sets and more, from the Dependency API. For a field it also lists what uses its object without naming the field. Every result opens the component. |
| | Translation Finder | Type text you see in the UI and find which custom label, object, field or picklist value it comes from. |
| **Users & Security** | Permissions and Groups | Assign permission sets, permission set groups and public groups to many users at once, with an optional expiry date. |
| | FLS Matrix | Every field crossed with every permission set, with Read/Edit checkboxes plus object-level access, saved in one call. |
| | Org Chart | Browse the manager hierarchy: who someone reports to and who reports to them. |
| | Record Access Inspector | Why a user can or can't see a record: Read, Edit, Delete, Transfer and max access level. |
| | User Comparison | Two users side by side: settings, profile, role, permission sets, groups and queues, with differences highlighted. |
| | Audit Logs | Every change made through this app's tools (who, when, what, and the result of each record or field), plus Salesforce's Setup Audit Trail, with filters and CSV export. |
| | Permission Risk | Who holds dangerous system permissions (Modify All Data, Author Apex, Manage Users, View All Data... — configurable in custom metadata), through which profile, permission set or group, and for how long, with a red/amber/green rating and adjustable thresholds. |
| **Org Info** | Limits and Licenses | Org limits as gauges and license usage as bars, highest usage first. |
| | Debug Logs | Turn on debug logging for a user, or set log levels for an Apex class or trigger, with ready-made debug levels. Every log shows the classes, triggers and flows it ran and its first error. Open a log as an overview (errors, limit use), a tree of what ran, debug output, queries (repeated ones first) and DML, plus the full log with search. Download or delete logs. |

The [project site](https://ilchec.github.io/salesforce-inspector-native/) has a walkthrough video and
step-by-step instructions for every tool.

## Setting it up

The bundled permission set grants access to the app, its tab, its Apex classes and one internal
Visualforce page. It **doesn't** grant access to any object or field. Every tool only works with
data and metadata the user can already reach through their profile or other permission sets.

A few tools also need system permissions:

| Tool | Extra permission needed |
|---|---|
| Field Creator, Picklist Manager | **Customize Application** and **Modify Metadata Through Metadata API Functions** |
| FLS Matrix (saving), Field Creator (field permissions) | **Manage Profiles and Permission Sets** |
| Permissions and Groups | **Assign Permission Sets** for permission sets and groups. For public groups, the right to manage groups (normally **Manage Users**) |
| Impact Analysis, Permission Risk, Audit Logs (Setup Audit Trail) | **View Setup and Configuration** |
| Debug Logs | **View All Data**, which Salesforce requires for debug logs. The Admin permission set doesn't include it. |
| Data Export & Query, Data Masking | None, but Data Export & Query allows general-purpose SOQL. Grant it as carefully as you would Data Loader or Workbench. |
| All other tools | None |

The **Salesforce Inspector Native Admin** permission set grants all of these, plus View Roles and
Manage Custom Permissions, which Salesforce requires alongside them. It grants no object or record
access, and it doesn't include Modify All Data or View All Data. Assign it together with the base
permission set to delegated admins. Someone without a needed permission gets a message naming it
when they try the action.

If Translation Workbench or Territory Management is on in your org, Salesforce makes Customize
Application depend on another permission, and deploying the Admin set fails with an error naming it:

- **Manage Translation** (`ManageTranslation`) when Translation Workbench is on.
- **Manage Territories** (`ManageTerritories`) when Territory Management is on.

Add a block for each permission the error names to
`main/default/permissionsets/Salesforce_Inspector_Native_Admin.permissionset-meta.xml`, next to the
other `<userPermissions>` entries, and deploy again:

```xml
<userPermissions>
    <enabled>true</enabled>
    <name>ManageTranslation</name>
</userPermissions>
<userPermissions>
    <enabled>true</enabled>
    <name>ManageTerritories</name>
</userPermissions>
```

Add only the ones your org asks for: they aren't included by default because orgs without the
feature don't know the permission and reject it.

Record access works as everywhere else in Salesforce: a user can edit or delete a record only when
their object permissions and sharing allow it. Data Export & Query disables Edit or Delete for
objects the user can't edit or delete, and a refused delete names the reason.

No Remote Site Setting, Named Credential or Connected App is needed. The tools that use the Tooling API
or the Metadata API call your org's own domain.

## What writes to your org

| Changes data | Changes schema or security | Read-only |
|---|---|---|
| Create Records, Data Export & Query (edit, delete), Data Masking | Field Creator, Picklist Manager, FLS Matrix, Permissions and Groups, Debug Logs (trace flags, debug levels, deleting logs) | Schema Explorer, Relationship Map, Impact Analysis, Translation Finder, Org Chart, Record Access Inspector, User Comparison, Permission Risk, Audit Logs, Limits and Licenses |

Each tool that writes stages changes first and only writes when you click Save, Apply or Deploy.
The exceptions are **Delete Selected** in Data Export & Query and the delete buttons in Debug Logs, which delete as soon as you confirm, and **Start logging**, **+1 hour** and **Turn off** in Debug Logs, which change the trace flag right away. To delete, click **Edit** on the results first, then tick rows.

## Showing or hiding tools

Each tool has a record in the **Salesforce Inspector Native Tab** custom metadata type with an
**Is Enabled** checkbox. All eighteen are enabled by default. To hide one: Setup → Custom Metadata
Types → Salesforce Inspector Native Tab → Manage Records → edit the record → clear Is Enabled. The
change takes effect the next time the app loads, with no redeploy. In the app, **Tab Settings**
links straight there.

## Known limitations

- **Field Creator** supports the 12 standalone field types (Text, Text Area (Long), Checkbox, Number,
  Currency, Percent, Date, Date/Time, Email, Phone, URL, Picklist). It doesn't support Lookup or
  Master-Detail.
- **Picklist Manager** works on custom picklist fields with their own value set. It doesn't support
  standard picklists or global value sets. Salesforce's API can't delete a value, so the tool can
  only deactivate one.
- **Data Export & Query** loads at most 10,000 rows on screen, 100 per page (export gets up to 50,000). Child-relationship
  subqueries run, but their rows aren't shown: results show one row per top-level record. A query sorted
  by a field other than Id is exported in one request rather than paged, so a very large one can hit
  Salesforce's heap limit - add a filter, or sort by Id.
- **Permission Risk** shows how long a permission has been held from the assignment's last change
  (Salesforce keeps no original grant date) and treats a user as an admin when their profile grants
  Modify All Data. It reads at most 10,000 assignments.
- **Field Creator** creates fields that nobody can see until field-level security is granted - grant
  it in the same run (the permission set pickers), or later in FLS Matrix. Until then the field is
  hidden in the other tools too, even for admins.
- **Impact Analysis** depends on the Dependency API. That API doesn't cover Reports or standard
  fields, returns at most 2,000 references per query, and reports Flow references less completely
  than Apex or formula references.
- **Audit Logs** records saves made through this app in the `Salesforce_Inspector_Native_Audit_Log__c`
  object. Users see their own entries; the Admin permission set shows everyone's. Masked values are
  never logged, only record Ids.
- **Data Masking** handles up to 10,000 records per run.
- **Debug Logs** lists the latest 1,000 logs. It opens logs of up to 3 MB in the app; larger ones
  (up to Salesforce's 20 MB) download instead. It works out what each of the newest 300 logs ran
  by reading the log, for logs up to 2 MB. The first time you pick one of its two debug levels
  ("Inspector Native: Detailed" and "Inspector Native: Light"), it creates that debug level in the org.

## Development

```bash
npm install
npm run test:unit                                    # LWC Jest tests
sf apex run test --target-org myorg --wait 20        # Apex tests
```

[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) explains how each tool works, where and why Apex is
used, and what every component in the package does. Contributions are welcome. See
[CONTRIBUTING.md](CONTRIBUTING.md).

## Acknowledgements

- Field Creator is modeled on the
  [Salesforce Inspector Reloaded](https://github.com/tprouvot/Salesforce-Inspector-reloaded)
  browser extension's tool of the same name.
- Org Chart is inspired by (but not a port of)
  [svierk/awesome-lwc-collection's `orgChartViewer`](https://github.com/svierk/awesome-lwc-collection/tree/main/force-app/main/default/lwc/orgChartViewer)
  (MIT).

## Use at your own risk

This is a one-person, spare-time project. It comes as is, with no warranty, no support guarantee
and no promised response time for issues. Some tools change schema, field-level security and
permission assignments, so try it in a sandbox or Developer Edition org first. To report a security
problem, see [SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE) © 2026 Ilia Chechuro.

This is an independent open-source project and isn't affiliated with or endorsed by Salesforce, Inc.
