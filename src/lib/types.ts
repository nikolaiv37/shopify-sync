export type SupplierKey = 'megapap' | 'b2bmarkt' | 'symetron';
export type SyncTarget = 'shopify' | 'b2bcenter';

export type SessionResponse = {
  authenticated: boolean;
  hasDashboardPassword: boolean;
};

export type SyncSummary = {
  target: SyncTarget;
  supplierKey: SupplierKey;
  supplier: string;
  manufacturer: string | null;
  vendor: string | null;
  mode: 'dry-run' | 'apply';
  dryRun: boolean;
  updated: number;
  errors: number;
  skipped: number;
  planned: number;
  elapsed: number | null;
  elapsedSeconds: number | null;
  finishedAt: string | null;
  previewToken?: string | null;
  safety?: { plannedChangePct: number; maxChangePct: number; thresholdBlocked: boolean };
  logFiles?: unknown;
  logs?: string[];
};

export type SyncRun = {
  target: SyncTarget;
  supplierKey: SupplierKey;
  dryRun: boolean;
  logs: string[];
  summary: SyncSummary | null;
};

export type StatusResponse = {
  running: boolean;
  run: SyncRun | null;
};

export type RecentRun = {
  target: SyncTarget;
  supplierKey: SupplierKey;
  supplier: string;
  vendor: string | null;
  mode: 'dry-run' | 'apply';
  updated: number;
  errors: number;
  skipped: number;
  planned: number;
  elapsed: number | null;
  finishedAt: string | null;
};

export type SupplierCategoryList = { supplier: SupplierKey; feed?: FeedInfo | null; categories: SupplierCategory[] };

export type SupplierCategory = {
  id: string;
  name: string;
  productCount: number;
  level: string;
  displayName: string;
  originalName: string;
  originalPath: string;
  parentPath: string;
  parentPathOriginal: string;
  hasTranslation: boolean;
  hasParent: boolean;
};

export type MissingSupplier = {
  key: SupplierKey;
  name: string;
  vendor: string;
  available: boolean;
  feedSource?: 'url' | 'file' | null;
  unavailableReason?: string | null;
  priceMultiplier: number | null;
};

export type MissingProductRow = {
  id: string;
  supplierSku: string;
  title: string;
  category: string;
  categoryDisplay: string;
  supplierPrice: string;
  shopifyPrice: string;
  stock: string;
  availability: string;
  hasImages: boolean;
  imageCount: number;
  validationState: 'valid' | 'warning' | 'blocked';
  importable: boolean;
  validationErrors: string[];
  validationWarnings: string[];
  barcode: string;
  dimensions: Record<string, string | null> | null;
  weightKg: string;
  typePreview: string;
  tagsPreview: string[];
  description: string;
  imageUrls: string[];
};

export type MissingProductsExportSummary = {
  supplier: SupplierKey;
  supplierName: string;
  category: {
    id: string;
    name: string;
  };
  requested: number;
  selected: number;
  exported: number;
  excluded: number;
  warningProducts: number;
  blockedExcluded: number;
  duplicateExcluded: number;
  missingImages: number;
  zeroStock: number;
  rows: number;
  durationMs: number;
  excludedProducts?: Array<{ id: string; sku: string; title: string; reasons: string[] }>;
};

export type SkuSupplierInfo = {
  key: SupplierKey;
  name: string;
  vendor: string;
  oldField: string;
  newField: string;
  batchSize: number;
};

export type SkuMigrationStatus = 'change' | 'already' | 'unmatched' | 'conflict';

export type SkuMigrationRow = {
  oldSku: string;
  newSku: string;
  title: string;
  shopifyTitle: string | null;
  variantId: string | null;
  productId: string | null;
  vendor: string;
  duplicateTarget: boolean;
  selectable: boolean;
  status: SkuMigrationStatus;
  reason: string | null;
};

export type SkuMigrationSummary = {
  totalFeedProducts: number;
  toChange: number;
  alreadyChanged: number;
  unmatched: number;
  conflicts: number;
  duplicateTargetProducts: number;
  duplicateTargetValues: number;
  missingOldSku: number;
  missingNewSku: number;
};

export type SkuMigrationPreview = {
  supplier: SkuSupplierInfo;
  generatedAt: string;
  feedSnapshotAt: string;
  shopifyVariantsScanned: number;
  rows: SkuMigrationRow[];
  summary: SkuMigrationSummary;
};

export type SkuApplyResult = {
  variantId: string;
  oldSku: string;
  newSku: string;
  status: 'success' | 'already' | 'skipped_stale' | 'conflict' | 'failed';
  reason?: string;
  error?: string;
};

export type SellingOperationType = 'keep' | 'source' | 'multiplier';
export type CompareOperationType = 'keep' | 'clear' | 'source' | 'multiplier';

export type PriceOperation = {
  type: SellingOperationType | CompareOperationType;
  multiplier: number | null;
  effectiveMultiplier: number | null;
  markupPercent: number | null;
};

export type PriceSupplierInfo = {
  key: SupplierKey;
  name: string;
  vendor: string;
  skuField: string | null;
  sourceField: string | null;
  defaultMultiplier: number;
  defaultMarkupPercent: number;
  applyEnabled: boolean;
  batchSize: number;
};

export type PriceRowStatus = 'change' | 'already' | 'unmatched' | 'invalid_price' | 'conflict';

export type PriceRow = {
  sku: string;
  title: string;
  wholesale: number | null;
  currentPrice: number | null;
  target: number | null;
  diff: number | null;
  currentCompareAt: number | null;
  targetCompareAt: number | null | undefined;
  compareMode: 'keep' | 'set' | 'clear';
  sellingChanged: boolean;
  compareChanged: boolean;
  compareWarn: boolean;
  status: PriceRowStatus;
  reason: string | null;
  variantId: string | null;
  productId: string | null;
  vendor: string | null;
  selectable: boolean;
};

export type PricePreviewSummary = {
  supplier: SupplierKey;
  vendor: string;
  selling: PriceOperation | null;
  compare: PriceOperation | null;
  feedProducts: number;
  feedRows: number;
  feedEmptySku: number;
  feedDuplicateSku: number;
  matched: number;
  toChange: number;
  alreadyCorrect: number;
  unmatched: number;
  invalidPrice: number;
  conflict: number;
  changeSellingOnly: number;
  changeCompareOnly: number;
  changeBoth: number;
  compareWarnings: number;
};

export type PricePreview = {
  supplier: PriceSupplierInfo;
  selling: PriceOperation;
  compare: PriceOperation;
  generatedAt: string;
  feedSnapshotAt: string;
  warnings: string[];
  rows: PriceRow[];
  summary: PricePreviewSummary;
};

export type PriceApplyItemResult = {
  sku: string;
  variantId: string;
  status: 'success' | 'skipped_stale' | 'conflict' | 'failed' | 'already';
  sellingChanged?: boolean;
  compareChanged?: boolean;
  oldSellingPrice?: number | null;
  newSellingPrice?: number | null;
  oldCompareAtPrice?: number | null;
  newCompareAtPrice?: number | null;
  wholesale?: number | null;
  reason?: string;
  error?: string;
};

export type PriceApplyBatchResult = {
  results: PriceApplyItemResult[];
  feedSnapshotAt?: string;
};

export type MissingProductsScanResult = {
  supplier: SupplierKey;
  supplierName: string;
  category: {
    id: string;
    name: string;
    displayName: string;
    originalName: string;
    originalPath: string;
    parentPath: string;
    hasTranslation: boolean;
    hasParent: boolean;
  };
  totals: {
    supplierProducts: number;
    alreadyInShopify: number;
    missing: number;
    invalid: number;
    duplicateCodes: number;
    shopifyVariants: number;
    otherVendor?: number;
    matchBreakdown?: Partial<Record<MatchKind, number>>;
  };
  feed?: FeedInfo | null;
  reviewMatches?: MatchReviewRow[];
  missingProducts: MissingProductRow[];
  warnings: string[];
  durationMs: number;
};

export type InventoryRow = {
  rowId: string; supplier: SupplierKey; supplierProductId: string; itemCode: string;
  title: string; shopifyTitle: string; currentSku: string; variantId: string | null;
  currentQuantity: number | null; quantity: number | null; delta: number | null;
  status: 'change' | 'already' | 'unmatched' | 'conflict' | 'invalid_quantity' | 'skipped'; reason: string | null;
};
export type InventoryPreview = {
  setup?: IdentityDiscovery;
  version: string; runId: string; supplier: SupplierKey; generatedAt: string; expiresAt: string;
  location: { id: string; name: string }; mappingReady: boolean; mappingMissing: number; canApply: boolean; partial?: boolean;
  changePercent: number; thresholdExceeded: boolean; prerequisites: string[]; batches: string[]; rows: InventoryRow[];
  feedHealth?: { productCount: number; zeroShare: number; blocked: boolean };
  summary: { feedRows: number; validRows: number; matched: number; unmatched: number; conflicts: number; invalidQuantities: number; changes: number; alreadyCorrect: number; skipped: number; errors: number };
};
export type InventoryBatchResult = {
  results: Array<{ rowId?: string; variantId: string; status: string; reason?: string }>;
  counts: { updated: number; skipped: number; errors: number }; replayed?: boolean;
};
export type InventoryHistory = {
  recentUpdates?: Array<{ variantId: string; supplierProductId: string; title: string; sku: string; before: number; after: number }>;
  runId: string; operation: 'inventory' | 'backfill'; supplier: SupplierKey | 'all'; target: 'shopify';
  startedAt: string; finishedAt: string; status: string; totals: { updated: number; skipped: number; errors: number };
};
export type IdentityDiscovery = {
  supplier?: SupplierKey;
  runId: string; generatedAt: string; expiresAt: string; proposedMappings: number; prerequisites: string[]; batches: string[];
  summary: Record<SupplierKey, { total: number; verified: number; unmatched: number; insufficient: number; conflicts: number; overlaps: number }>;
  rows: Array<{ rowId: string; supplier: SupplierKey; supplierProductId: string; itemCode: string; title: string; shopifyTitle?: string; currentSku?: string; currentQuantity: number | null; quantity: number | null; delta: null; variantId: string | null; status: string; reason: string; owner?: SupplierKey; overlap?: boolean }>;
};

export type MatchKind = 'identity' | 'sku' | 'legacy-sku' | 'barcode';

export type FeedInfo = { source: 'url' | 'file'; sourceLabel: string; snapshotAt: string; productCount: number };

export type MatchReviewRow = {
  id: string; supplierSku: string; title: string; matchKind: MatchKind; matchReason: string; otherVendor: boolean;
  shopifySku: string; shopifyTitle: string; shopifyVendor: string; shopifyProductId: string;
};

export type OverviewCategory = {
  id: string; name: string; displayName: string; originalName: string; parentPath: string; scannable: boolean;
  total: number; present: number; missing: number; missingInStock: number; otherVendor: number; invalid: number;
};

export type MissingOverview = {
  supplier: SupplierKey; supplierName: string; feed: FeedInfo | null; generatedAt: string; durationMs: number;
  totals: {
    supplierProducts: number; alreadyInShopify: number; missing: number; missingInStock: number; blocked: number; invalid: number;
    otherVendor: number; matchBreakdown: Partial<Record<MatchKind, number>>; categoriesWithMissing: number; categories: number; shopifyVariants: number;
  };
  categories: OverviewCategory[];
};

export type GoneProduct = {
  productId: string; title: string; handle: string | null; status: string; variants: number; goneVariants: number;
  skus: string[]; reasons: Array<'identity-gone' | 'no-feed-match' | 'no-identifiers'>; suppliers: SupplierKey[];
};

export type GoneReport = {
  supplier: SupplierKey; vendor: string; vendorProducts: number; active: number; products: GoneProduct[];
  feedsChecked: Array<{ key: SupplierKey; name: string; productCount: number; snapshotAt: string }>;
  blocked: boolean; blockedReason: string | null; generatedAt: string;
};

export type GoneDraftResult = {
  results: Array<{ productId: string; status: 'success' | 'skipped' | 'failed'; reason?: string; title?: string }>;
  counts: { drafted: number; skipped: number; failed: number };
};

type HealthSection<T> = ({ ok: true } & T) | { ok: false; error: string };
export type SupplierHealth = {
  key: SupplierKey; name: string; vendor: string;
  feed: HealthSection<{ source: 'url' | 'file'; snapshotAt: string; productCount: number; zeroShare: number }>;
  inventory: { ok: true; lastSuccessAt: string | null; lastRunAt: string | null; lastRunStatus: string | null; daysSinceSync: number | null; stale: boolean };
  missing: HealthSection<{ missing: number; missingInStock: number; otherVendor: number; categoriesWithMissing: number }>;
  sku: HealthSection<{ toChange: number; conflicts: number; alreadyChanged: number }>;
};
export type HealthSnapshot = { version: number; generatedAt: string; durationMs: number; staleSyncDays: number; suppliers: Record<SupplierKey, SupplierHealth> };

export type PublishItemResult = {
  id: string; sku?: string; title?: string; status: 'created' | 'skipped' | 'failed'; reason?: string;
  productId?: string; handle?: string; productStatus?: string; adminUrl?: string | null; images?: number;
};
export type PublishResult = { results: PublishItemResult[]; location: string | null; counts: { created: number; skipped: number; failed: number } };

// ---------- Ops pages ----------
export type JournalType = 'inventory' | 'prices' | 'prices-undo' | 'sku' | 'upload' | 'hide' | 'publish' | 'translate' | 'automation' | 'settings' | 'mapping';
export type JournalEntry = {
  id: string; type: JournalType; at: string; title: string; detail: string; supplier: SupplierKey | null; source: 'dashboard' | 'automation';
  counts: { ok: number; skipped: number; failed: number }; examples: Array<{ label: string; before: string; after: string }>; link: string | null;
  undo?: { kind: 'prices'; supplierKey: SupplierKey; chunks: number; items: number; status: 'available' | 'done'; undoneAt?: string; result?: { ok: number; skipped: number; failed: number } };
};
export type JournalInput = { type: JournalType; title: string; detail?: string; supplier?: SupplierKey | null; counts?: { ok?: number; skipped?: number; failed?: number }; examples?: Array<{ label: string; before?: string; after?: string }>; link?: string };

export type Recipient = { email: string; name: string; daily: boolean; problems: boolean };
export type AutomationSettings = {
  version: number; enabled: boolean; mode: 'apply' | 'preview';
  inventory: { suppliers: Record<SupplierKey, boolean>; maxChangePct: number };
  reports: { priceSignals: boolean; quality: boolean }; minMultiplier: number; recipients: Recipient[]; updatedAt?: string;
};
export type AutomationStepResult = {
  status: 'ok' | 'partial' | 'preview' | 'held' | 'blocked' | 'failed'; reason?: string; updated?: number; skipped?: number; errors?: number;
  changes?: number; changePercent?: number; alreadyCorrect?: number; problems?: string[]; emailed?: string[];
  suppliers?: Array<{ key: SupplierKey; feedOk: boolean; products: number; missingInStock: number | null; oldSku: number | null; daysSinceSync: number | null }>;
  prices?: Array<{ supplier: SupplierKey; matched?: number; avgMargin?: number; loss?: number; low?: number; underpriced?: number; overpriced?: number; error?: string }>;
  quality?: { score: number; active: number; drafts: number; noImage: number; noDescription: number; untranslated: number } | null;
};
export type AutomationRun = { id: string; trigger: 'cron' | 'manual'; mode: 'apply' | 'preview'; startedAt: string; finishedAt: string | null; steps: string[]; done: string[]; results: Record<string, AutomationStepResult> };
export type MailStatus = { configured: boolean; provider: 'smtp' | 'resend' | null; label: string | null; from: string | null };
export type AutomationState = { settings: AutomationSettings; run: AutomationRun | null; mail: MailStatus; cronReady: boolean; schedule: string };

export type PriceSignalFlag = 'loss' | 'low' | 'underpriced' | 'overpriced' | 'compare-issue';
export type PriceSignal = {
  sku: string; title: string; category: string; variantId: string; productId: string; status: string; wholesale: number; price: number; compareAt: number | null;
  multiplier: number; margin: number; expected: number | null; drift: number; flags: PriceSignalFlag[];
};
export type PriceSignalsReport = {
  supplier: SupplierKey; supplierName: string; vendor: string; applyEnabled: boolean; feedSnapshotAt: string; generatedAt: string;
  matched: number; avgMargin: number; rule: { selling: number | null; sellingShare: number; compare: number | null; reliable: boolean }; minMultiplier: number;
  counts: { loss: number; low: number; underpriced: number; overpriced: number; compareIssue: number };
  categories: Array<{ category: string; products: number; avgMargin: number; low: number; underpriced: number }>;
  signals: PriceSignal[]; signalsTotal: number;
};

export type QualityIssue = 'no-image' | 'no-description' | 'untranslated' | 'no-type' | 'zero-price' | 'compare-issue' | 'short-description' | 'no-tags' | 'draft' | 'out-of-stock';
export type QualityRow = {
  id: string; title: string; handle: string; status: 'ACTIVE' | 'DRAFT' | 'ARCHIVED'; vendor: string; type: string; inventory: number; media: number; image: string | null;
  price: number; compareAt: number | null; variants: number; description: string; updatedAt: string; issues: QualityIssue[];
  needsTitle?: boolean; needsDescription?: boolean;
};
export type QualitySummary = {
  generatedAt: string; storeHandle: string | null; issues: Record<QualityIssue, { label: string; critical: boolean }>; products: number; active: number; drafts: number; archived: number;
  score: number; healthyActive: number; counts: Record<QualityIssue, number>; activeCounts: Record<QualityIssue, number>;
  vendors: Array<{ vendor: string; products: number; active: number; healthy: number }>;
};
export type QualityList = { generatedAt: string; total: number; offset: number; rows: QualityRow[]; ids: string[] | null };

export type TranslationProposal = {
  productId: string; status: 'ok' | 'review' | 'failed'; original: { title: string; descriptionHtml: string };
  translation?: { title: string; descriptionHtml: string; seoTitle: string; seoDescription: string; problems: string[] }; productStatus?: string; error?: string;
};
