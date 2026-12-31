// One attempt at a frozen batch. The same bytes and ID are used every time.
import type { Batch, Receipt } from '../../contracts/src/index.ts';
import { digestOf } from './attachments.ts';

/** V1 batches contain only JSON primitives, arrays and objects with named schema fields. */
export async function verifyReceipt(body: string, receipt: Receipt): Promise<Receipt> {
  const batch = JSON.parse(body) as Batch;
  const sorted = JSON.stringify(batch, (_, value: unknown) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [key, (value as Record<string, unknown>)[key]]),
    );
  });
  if (
    batch.batchId !== receipt.batchId ||
    batch.review !== receipt.review ||
    batch.epoch !== receipt.epoch ||
    batch.revision !== receipt.revision ||
    batch.end !== receipt.ended ||
    !Array.isArray(receipt.items) ||
    batch.items.length !== receipt.items.length ||
    batch.items.some((item, i) => item.id !== receipt.items[i]) ||
    (await digestOf(new TextEncoder().encode(sorted).buffer)) !== receipt.requestHash
  ) {
    throw new Error('The receipt does not match the frozen batch.');
  }
  return receipt;
}

export type Transport = {
  lookup(batchId: string): Promise<Receipt | null>;
  submit(body: string): Promise<Receipt>;
  /** Stages one frozen image. Repeating it with the same bytes reuses the reference. */
  upload?(file: { digest: string; mediaType: string }): Promise<void>;
};
export type Outcome =
  | { kind: 'stored'; receipt: Receipt }
  | { kind: 'unsure'; reason: string }
  | { kind: 'rejected'; reason: string }
  | { kind: 'reconcile' }
  | { kind: 'pair' };

const status = (error: unknown) => (error as { status?: number } | null)?.status;
// fetch reports an unreachable host as a TypeError whose wording differs by browser.
const reason = (error: unknown) =>
  error instanceof Error && !(error instanceof TypeError) ? error.message : 'Proofsheet didn’t respond.';

export async function deliver(
  batch: { batchId: string; body: string; attempts: number; files?: { digest: string; mediaType: string }[] },
  transport: Transport,
  replay: boolean,
  staged = new Map<string, number>(),
): Promise<Outcome> {
  const found = async () => {
    const receipt = await transport.lookup(batch.batchId);
    if (receipt && receipt.batchId !== batch.batchId)
      throw new Error('The receipt does not match this batch.');
    return receipt;
  };
  try {
    if (batch.attempts > 0 || !replay) {
      const receipt = await found();
      if (receipt) return { kind: 'stored', receipt };
      if (!replay) return { kind: 'reconcile' };
    }
    // Resume interrupted staging within this batch. Refresh well before the seven-day expiry.
    const files = (batch.files ?? []).filter((file) => (staged.get(file.digest) ?? 0) <= Date.now());
    for (let i = 0; i < files.length; i += 4) {
      const results = await Promise.allSettled(
        files.slice(i, i + 4).map((file) =>
          transport.upload!(file)
            .then(() => {
              staged.set(file.digest, Date.now() + 86400000);
            })
            .catch((error: unknown) => {
              // A host with no upload route refuses the image; retrying the same batch cannot succeed.
              if (status(error) === 404 || status(error) === 405)
                throw Object.assign(new Error('The host does not accept images.'), { status: 422 });
              throw error;
            }),
        ),
      );
      const failed = results.find((result) => result.status === 'rejected');
      if (failed) throw failed.reason;
    }
    staged.clear();
    const receipt = await transport.submit(batch.body);
    if (receipt.batchId !== batch.batchId)
      return { kind: 'unsure', reason: 'The receipt does not match this batch.' };
    return { kind: 'stored', receipt };
  } catch (error) {
    const code = status(error);
    if (code === 401 || code === 403) return { kind: 'pair' };
    if (code === 400 || code === 409 || code === 410 || code === 413 || code === 415 || code === 422) {
      // Never infer rejection while an earlier attempt may have committed.
      try {
        const receipt = await found();
        return receipt ? { kind: 'stored', receipt } : { kind: 'rejected', reason: reason(error) };
      } catch (again) {
        return { kind: 'unsure', reason: reason(again) };
      }
    }
    return { kind: 'unsure', reason: reason(error) };
  }
}
