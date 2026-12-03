import { gql } from 'lightning/graphql';

/**
 * Pure functions behind the User Comparison tab: the per-user GraphQL query, flattening its
 * response, and the two row shapes - field rows (basic settings, profile and role; both users
 * always have a value) and set rows (permission sets, groups, public groups, queues; an item may be
 * missing on one side).
 */

/** Every Basic Settings field, in display order - see extractComparisonUserNode for where each key comes from. */
export const BASIC_SETTINGS_FIELDS = [
  { key: 'username', label: 'Username' },
  { key: 'email', label: 'Email' },
  { key: 'alias', label: 'Alias' },
  { key: 'title', label: 'Title' },
  { key: 'department', label: 'Department' },
  { key: 'division', label: 'Division' },
  { key: 'active', label: 'Active' },
  { key: 'userType', label: 'User Type' },
  { key: 'timeZone', label: 'Time Zone' },
  { key: 'locale', label: 'Locale' },
  { key: 'language', label: 'Language' }
];

/** Every Profile & Role field, in display order. */
export const PROFILE_ROLE_FIELDS = [
  { key: 'profile', label: 'Profile' },
  { key: 'role', label: 'Role' },
  { key: 'manager', label: 'Manager' }
];

/** One user's own comparison data - every Basic Settings/Profile & Role field this tab needs, in one request. */
export function buildUserComparisonQuery(userId) {
  return gql`
    query {
      uiapi {
        query {
          User(where: { Id: { eq: "${userId}" } }, first: 1) {
            edges {
              node {
                Id
                Name {
                  value
                }
                Username {
                  value
                }
                Email {
                  value
                }
                Alias {
                  value
                }
                Title {
                  value
                }
                Department {
                  value
                }
                Division {
                  value
                }
                IsActive {
                  value
                }
                UserType {
                  value
                }
                TimeZoneSidKey {
                  value
                }
                LocaleSidKey {
                  value
                }
                LanguageLocaleKey {
                  value
                }
                Profile {
                  Name {
                    value
                  }
                }
                UserRole {
                  Name {
                    value
                  }
                }
                Manager {
                  Name {
                    value
                  }
                }
              }
            }
          }
        }
      }
    }
  `;
}

/**
 * Flattens a buildUserComparisonQuery response into an object keyed like BASIC_SETTINGS_FIELDS and
 * PROFILE_ROLE_FIELDS, or null when the user isn't found. A missing role or manager shows a
 * placeholder such as "(No Role)".
 */
export function extractComparisonUserNode(data) {
  const edge = data?.uiapi?.query?.User?.edges?.[0];
  if (!edge) {
    return null;
  }
  const node = edge.node;
  return {
    id: node.Id,
    name: node.Name?.value ?? node.Id,
    username: node.Username?.value ?? '',
    email: node.Email?.value ?? '',
    alias: node.Alias?.value ?? '',
    title: node.Title?.value ?? '',
    department: node.Department?.value ?? '',
    division: node.Division?.value ?? '',
    active: node.IsActive?.value ? 'Active' : 'Inactive',
    userType: node.UserType?.value ?? '',
    timeZone: node.TimeZoneSidKey?.value ?? '',
    locale: node.LocaleSidKey?.value ?? '',
    language: node.LanguageLocaleKey?.value ?? '',
    profile: node.Profile?.Name?.value ?? '',
    role: node.UserRole?.Name?.value ?? '(No Role)',
    manager: node.Manager?.Name?.value ?? '(No Manager)'
  };
}

/**
 * One row per field def, with each user's value.
 */
export function buildFieldRows(userA, userB, fieldDefs) {
  return fieldDefs.map((fieldDef) => {
    const valueA = userA?.[fieldDef.key] ?? '';
    const valueB = userB?.[fieldDef.key] ?? '';
    return { label: fieldDef.label, valueA, valueB, isDifferent: valueA !== valueB };
  });
}

/**
 * One row per name in either list, sorted alphabetically, with hasA/hasB booleans.
 */
export function buildSetDiffRows(namesA, namesB) {
  const setA = new Set(namesA || []);
  const setB = new Set(namesB || []);
  const allNames = [...new Set([...setA, ...setB])].sort((a, b) => a.localeCompare(b));
  return allNames.map((name) => {
    const hasA = setA.has(name);
    const hasB = setB.has(name);
    return { label: name, hasA, hasB, isDifferent: hasA !== hasB };
  });
}

/** `rows` unchanged when showAll is true, otherwise only the rows that actually differ - the entire "Show All / Show Only Different" mechanism. */
export function filterDifferentOnly(rows, showAll) {
  return showAll ? rows : rows.filter((row) => row.isDifferent);
}
