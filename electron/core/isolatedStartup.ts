/**
 * Runs startup work without allowing one component to abort its siblings.
 *
 * Startup callbacks are frequently a mix of synchronous registration and
 * asynchronous process launch. Promise.allSettled alone does not protect the
 * caller from a synchronous throw, so each step is invoked inside this runner.
 */

export interface IsolatedStartupStep<T> {
  name: string;
  run: () => T | Promise<T>;
}

export type IsolatedStartupResult<T> =
  | {
      name: string;
      status: 'fulfilled';
      value: T;
      error?: never;
      durationMs: number;
    }
  | {
      name: string;
      status: 'rejected';
      value?: never;
      error: Error;
      durationMs: number;
    };

export interface IsolatedStartupOptions {
  /**
   * Maximum steps running at once. Defaults to 1 so callers that depend on
   * registration order keep deterministic behavior unless they opt in.
   */
  concurrency?: number;
}

function toError(value: unknown): Error {
  return value instanceof Error ? value : new Error(String(value));
}

export async function runIsolatedStartupStep<T>(
  name: string,
  run: () => T | Promise<T>,
): Promise<IsolatedStartupResult<T>> {
  const startedAt = Date.now();
  try {
    const value = await run();
    return {
      name,
      status: 'fulfilled',
      value,
      durationMs: Date.now() - startedAt,
    };
  } catch (error) {
    return {
      name,
      status: 'rejected',
      error: toError(error),
      durationMs: Date.now() - startedAt,
    };
  }
}

export async function runIsolatedStartupSteps<T>(
  steps: ReadonlyArray<IsolatedStartupStep<T>>,
  options: IsolatedStartupOptions = {},
): Promise<Array<IsolatedStartupResult<T>>> {
  if (steps.length === 0) return [];

  const requested = Number.isFinite(options.concurrency)
    ? Math.floor(options.concurrency as number)
    : 1;
  const workerCount = Math.max(1, Math.min(requested, steps.length));
  const results = new Array<IsolatedStartupResult<T>>(steps.length);
  let nextIndex = 0;

  const worker = async (): Promise<void> => {
    while (nextIndex < steps.length) {
      const index = nextIndex++;
      const step = steps[index];
      results[index] = await runIsolatedStartupStep(
        step.name || `step-${index + 1}`,
        step.run,
      );
    }
  };

  await Promise.all(Array.from({ length: workerCount }, () => worker()));
  return results;
}
