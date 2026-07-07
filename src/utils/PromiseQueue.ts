/**
 * Runs queued tasks with a limit on how many can actually be in progress at once.
 */
export class PromiseQueue {
  private readonly concurrency: number;
  private running = 0;
  private readonly queue: (() => void)[] = [];

  constructor(concurrency: number) {
    if (!Number.isInteger(concurrency) || concurrency < 1) {
      throw new Error(
        "concurrency must be an integer greater than or equal to 1",
      );
    }
    this.concurrency = concurrency;
  }

  add<T>(task: () => Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const run = async () => {
        this.running++;
        try {
          resolve(await task());
        } catch (error) {
          reject(error);
        } finally {
          this.running--;
          this.dequeue();
        }
      };

      if (this.running < this.concurrency) {
        run();
      } else {
        this.queue.push(run);
      }
    });
  }

  private dequeue() {
    if (this.running < this.concurrency) {
      this.queue.shift()?.();
    }
  }
}
