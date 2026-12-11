import { describe, expect, it, vi } from 'vitest';
import {
  runIsolatedStartupStep,
  runIsolatedStartupSteps,
} from '../../electron/core/isolatedStartup';

describe('isolated startup runner', () => {
  it('contains synchronous and asynchronous failures without skipping sibling steps', async () => {
    const laterStep = vi.fn(async () => 'still-ran');
    const results = await runIsolatedStartupSteps<string>([
      {
        name: 'sync-failure',
        run: () => {
          throw new Error('broken registration');
        },
      },
      {
        name: 'async-failure',
        run: async () => {
          throw new Error('broken process launch');
        },
      },
      {
        name: 'healthy',
        run: laterStep,
      },
    ]);

    expect(results.map(result => [result.name, result.status])).toEqual([
      ['sync-failure', 'rejected'],
      ['async-failure', 'rejected'],
      ['healthy', 'fulfilled'],
    ]);
    expect(results[0]).toMatchObject({ error: { message: 'broken registration' } });
    expect(results[1]).toMatchObject({ error: { message: 'broken process launch' } });
    expect(results[2]).toMatchObject({ value: 'still-ran' });
    expect(laterStep).toHaveBeenCalledOnce();
  });

  it('preserves result order while running opted-in steps concurrently', async () => {
    let active = 0;
    let maxActive = 0;
    const makeStep = (name: string, delayMs: number) => ({
      name,
      run: async () => {
        active += 1;
        maxActive = Math.max(maxActive, active);
        await new Promise(resolve => setTimeout(resolve, delayMs));
        active -= 1;
        return name;
      },
    });

    const results = await runIsolatedStartupSteps(
      [makeStep('first', 30), makeStep('second', 10)],
      { concurrency: 2 },
    );

    expect(maxActive).toBe(2);
    expect(results.map(result => result.name)).toEqual(['first', 'second']);
    expect(results.map(result => result.value)).toEqual(['first', 'second']);
  });

  it('returns a rejected result instead of throwing for a single step', async () => {
    await expect(runIsolatedStartupStep('broken', () => {
      throw new Error('single failure');
    })).resolves.toMatchObject({
      name: 'broken',
      status: 'rejected',
      error: { message: 'single failure' },
    });
  });
});
