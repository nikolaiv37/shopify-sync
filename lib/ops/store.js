/**
 * Small key/value store for the operations app, kept as app-owned JSON
 * metafields on the Shopify AppInstallation (no extra database).
 *
 * Namespace `$app:mebelcenter_ops` holds:
 *   automation_settings   automation config + email recipients
 *   automation_run        state of the latest automation run
 *   j_<time>_<rand>       journal entries (one metafield each)
 *   u_<entry>_<n>         undo payload chunks for a journal entry
 */

import { createShopifyClient } from '../shopify/client.js';

export const OPS_NAMESPACE = '$app:mebelcenter_ops';

const SET = `mutation opsSet($metafields: [MetafieldsSetInput!]!) {
  metafieldsSet(metafields: $metafields) { metafields { key } userErrors { field message code } }
}`;
const DELETE = `mutation opsDelete($metafields: [MetafieldIdentifierInput!]!) {
  metafieldsDelete(metafields: $metafields) { deletedMetafields { key } userErrors { field message } }
}`;

export function createOpsStore({ createClient = createShopifyClient } = {}) {
  let client = null;
  let appId = null;
  const gql = (query, variables) => {
    client ||= createClient();
    return client.gqlWithRetry(query, variables, 'ops-store');
  };

  async function owner() {
    if (!appId) appId = (await gql('query opsApp { currentAppInstallation { id } }')).currentAppInstallation.id;
    return appId;
  }

  async function get(key) {
    const d = await gql(`query opsGet($key: String!) { currentAppInstallation { metafield(namespace: "${OPS_NAMESPACE}", key: $key) { value } } }`, { key });
    const raw = d.currentAppInstallation?.metafield?.value;
    if (!raw) return null;
    try { return JSON.parse(raw); } catch { return null; }
  }

  async function setMany(entries) {
    const ownerId = await owner();
    for (let i = 0; i < entries.length; i += 25) {
      const metafields = entries.slice(i, i + 25).map(([key, value]) => ({ ownerId, namespace: OPS_NAMESPACE, key, type: 'json', value: JSON.stringify(value) }));
      const d = await gql(SET, { metafields });
      const errors = d.metafieldsSet?.userErrors || [];
      if (errors.length) throw Object.assign(new Error(errors.map((e) => e.message).join('; ')), { statusCode: 409 });
    }
  }

  const set = (key, value) => setMany([[key, value]]);

  async function remove(keys) {
    if (!keys.length) return;
    const ownerId = await owner();
    for (let i = 0; i < keys.length; i += 25) {
      await gql(DELETE, { metafields: keys.slice(i, i + 25).map((key) => ({ ownerId, namespace: OPS_NAMESPACE, key })) });
    }
  }

  /** All metafields whose key starts with `prefix`, newest key first. */
  async function list(prefix) {
    const out = [];
    let cursor = null;
    for (let page = 0; page < 40; page++) {
      const d = await gql(`query opsList($cursor: String) { currentAppInstallation { metafields(first: 100, after: $cursor, namespace: "${OPS_NAMESPACE}") { nodes { key value } pageInfo { hasNextPage endCursor } } } }`, { cursor });
      const conn = d.currentAppInstallation.metafields;
      for (const node of conn.nodes) {
        if (!node.key.startsWith(prefix)) continue;
        try { out.push({ key: node.key, value: JSON.parse(node.value) }); } catch { /* skip corrupt */ }
      }
      if (!conn.pageInfo.hasNextPage) break;
      cursor = conn.pageInfo.endCursor;
    }
    return out.sort((a, b) => b.key.localeCompare(a.key));
  }

  return { get, set, setMany, remove, list, owner };
}
