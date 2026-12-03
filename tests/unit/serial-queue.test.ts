import { describe, expect, it } from 'vitest';
import { SerialQueue } from '../../src/audit/serial-queue.ts';

const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

describe('SerialQueue', () => {
  it('runs tasks one at a time, in submission order', async () => {
    const queue = new SerialQueue();
    const events: string[] = [];
    let running = 0;
    let maxRunning = 0;

    const task = (name: string, ms: number) => async (): Promise<string> => {
      running += 1;
      maxRunning = Math.max(maxRunning, running);
      events.push(`start ${name}`);
      await delay(ms);
      events.push(`end ${name}`);
      running -= 1;
      return name;
    };

    const results = await Promise.all([
      queue.run(task('a', 15)),
      queue.run(task('b', 1)),
      queue.run(task('c', 5)),
    ]);

    expect(results).toEqual(['a', 'b', 'c']);
    expect(maxRunning).toBe(1);
    expect(events).toEqual(['start a', 'end a', 'start b', 'end b', 'start c', 'end c']);
  });

  it('keeps going after a task fails, and reports the failure to its caller only', async () => {
    const queue = new SerialQueue();

    const failing = queue.run(async () => {
      throw new Error('boom');
    });
    const next = queue.run(async () => 'still works');

    await expect(failing).rejects.toThrow('boom');
    await expect(next).resolves.toBe('still works');
  });
});
