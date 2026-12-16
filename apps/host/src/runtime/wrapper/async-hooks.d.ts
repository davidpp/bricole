// The loaded code runs with the nodejs_als flag (facets.ts), which gives it this module alone.
declare module "node:async_hooks" {
  export class AsyncLocalStorage<T> {
    getStore(): T | undefined;
    run<R>(store: T, callback: () => R): R;
  }
}
