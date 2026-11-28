import test from 'node:test';
import assert from 'node:assert/strict';
import { getSupplier } from '../lib/suppliers/index.js';
import { clearFeedCache, loadSupplierFeed, resolveFeedSource } from '../lib/suppliers/shared/feed-source.js';

const MEGAPAP_XML = `<?xml version="1.0"?><products>
  <product><model>OLD-1</model><sku>NEW-1</sku><name>Chair</name><category>Indoor &gt; Chairs</category><quantity>3</quantity></product>
  <product><model>OLD-2</model><sku>NEW-2</sku><name>Table</name><category>Indoor &gt; Tables</category><quantity>0</quantity></product>
</products>`;

const fakeFetch = (calls) => async (url) => {
  calls.push(url);
  return { ok: true, status: 200, text: async () => MEGAPAP_XML };
};

test('feed URL from env wins over the local XML file', async () => {
  clearFeedCache();
  const adapter = getSupplier('megapap');
  const env = { MEGAPAP_FEED_URL: 'https://example.test/feed.xml' };
  assert.deepEqual(await resolveFeedSource(adapter, { env }), { type: 'url', envName: 'MEGAPAP_FEED_URL', url: 'https://example.test/feed.xml' });

  const calls = [];
  const [a, b] = await Promise.all([
    loadSupplierFeed(adapter, { env, fetchImpl: fakeFetch(calls) }),
    loadSupplierFeed(adapter, { env, fetchImpl: fakeFetch(calls) }),
  ]);
  assert.equal(calls.length, 1, 'concurrent loads share one download');
  assert.equal(a, b);
  assert.equal(a.source, 'url');
  assert.equal(a.products.length, 2);
  assert.equal(adapter.extractProduct(a.products[0]).sku, 'NEW-1');

  await loadSupplierFeed(adapter, { env, fetchImpl: fakeFetch(calls) });
  assert.equal(calls.length, 1, 'cached within TTL');
});

test('symetron accepts either the English or the Greek feed variable', async () => {
  const adapter = getSupplier('symetron');
  const source = await resolveFeedSource(adapter, { env: { B2BMARKT_SYMETRON_URL: 'https://example.test/gr.xml' } });
  assert.equal(source.envName, 'B2BMARKT_SYMETRON_URL');
});

test('HTTP errors surface as a 502 with the supplier name', async () => {
  clearFeedCache();
  const adapter = getSupplier('b2bmarkt');
  await assert.rejects(
    () => loadSupplierFeed(adapter, {
      env: { B2BMARKT_MAIN_URL: 'https://example.test/x' },
      fetchImpl: async () => ({ ok: false, status: 500, text: async () => '' }),
    }),
    (error) => error.statusCode === 502 && /B2BMarkt/.test(error.message),
  );
});
