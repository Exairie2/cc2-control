import { useState } from 'react';
import { errorMessage } from './api';
import { toast } from './toast';

/** Wraps an async action with a busy flag and error toast. */
export function useAction() {
  const [busy, setBusy] = useState(false);
  async function run<T>(fn: () => Promise<T>, okMsg?: string): Promise<T | undefined> {
    setBusy(true);
    try {
      const r = await fn();
      if (okMsg) toast.ok(okMsg);
      return r;
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  return { busy, run };
}
