/**
 * Runs async tasks strictly one at a time, in submission order (research.md R11).
 * A failing task rejects only its own caller; the queue keeps processing later tasks.
 */
export class SerialQueue {
  #tail: Promise<void> = Promise.resolve();

  run<T>(task: () => Promise<T>): Promise<T> {
    const result = this.#tail.then(task);
    this.#tail = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }
}
