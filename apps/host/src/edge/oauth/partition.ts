/**
 * The provider stores clients, grants and tokens by name and reuses names returned by list.
 * Only the binding sees the immutable host prefix, never the provider.
 */
export function partitionOAuth(kv: KVNamespace, hostId: string): KVNamespace {
  if (!/^[0-9a-f]{24}$/.test(hostId)) throw new Error("Invalid managed host ID");
  return scopedOAuth(kv, `managed:${hostId}:`);
}

/** Old grants have no prefix. The original must never list or address managed keys. */
export function originalOAuth(kv: KVNamespace): KVNamespace {
  return scopedOAuth(kv, "");
}

function scopedOAuth(kv: KVNamespace, prefix: string): KVNamespace {
  function physical(key: string): string {
    if (!prefix && key.startsWith("managed:")) throw new Error("Unexpected OAuth partition");
    return prefix + key;
  }
  function logical(key: string): string {
    if (!key.startsWith(prefix) || (!prefix && key.startsWith("managed:")))
      throw new Error("Unexpected OAuth partition");
    return key.slice(prefix.length);
  }

  // The two overloaded reads have the same key argument. Preserve every overload and pass
  // its options through untouched, calling the native method on the binding itself.
  function scoped<Read extends KVNamespace["get"] | KVNamespace["getWithMetadata"]>(
    read: Read,
  ): Read {
    return new Proxy(read, {
      async apply(method, _receiver, [key, ...args]: [string | string[], ...unknown[]]) {
        if (typeof key === "string") return Reflect.apply(method, kv, [physical(key), ...args]);
        const values = await Reflect.apply(method, kv, [key.map(physical), ...args]);
        const result = new Map<string, unknown>();
        for (const [name, value] of values) result.set(logical(name), value);
        return result;
      },
    });
  }

  return {
    get: scoped(kv.get),
    getWithMetadata: scoped(kv.getWithMetadata),
    put: (key, value, options) => kv.put(physical(key), value, options),
    delete: (key) => kv.delete(physical(key)),
    async list<Metadata>(options?: KVNamespaceListOptions) {
      const start = options?.prefix ?? "";
      if (!prefix && "managed:".startsWith(start)) throw new Error("Unsafe OAuth list prefix");
      const page = await kv.list<Metadata>({ ...options, prefix: physical(start) });
      return { ...page, keys: page.keys.map((key) => ({ ...key, name: logical(key.name) })) };
    },
  };
}
