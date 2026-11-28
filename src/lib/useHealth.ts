import { useEffect, useState } from 'react';
import { getHealth, refreshHealth } from './api';
import type { HealthSnapshot } from './types';

/**
 * Shared health snapshot (sidebar badges + Табло). Loaded once per page load.
 * When the saved snapshot is missing or older than a day it is refreshed in
 * the background, so nobody has to press a button.
 */
const STALE_MS = 26 * 3600_000;
let cached: HealthSnapshot | null = null;
let loading: Promise<HealthSnapshot | null> | null = null;
let refreshing: Promise<HealthSnapshot | null> | null = null;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((fn) => fn());

function load() {
  if (!loading) {
    loading = getHealth()
      .then(({ snapshot }) => {
        cached = snapshot;
        emit();
        if (!snapshot || Date.now() - new Date(snapshot.generatedAt).getTime() > STALE_MS) void backgroundRefresh();
        return snapshot;
      })
      .catch(() => null);
  }
  return loading;
}

function backgroundRefresh() {
  if (!refreshing) {
    emit();
    refreshing = refreshHealth()
      .then(({ snapshot }) => { cached = snapshot; return snapshot; })
      .catch(() => cached)
      .finally(() => { refreshing = null; emit(); });
  }
  return refreshing;
}

export function useHealth() {
  const [, tick] = useState(0);
  useEffect(() => {
    const fn = () => tick((n) => n + 1);
    listeners.add(fn);
    void load();
    return () => { listeners.delete(fn); };
  }, []);
  return { snapshot: cached, loaded: cached !== null || loading !== null, refreshing: refreshing !== null };
}
