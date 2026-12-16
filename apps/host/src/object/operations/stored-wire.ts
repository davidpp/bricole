// JSON across Durable Object RPC, typed by the protocol schema that reads it back. RPC's types map
// any `unknown` member, such as a manifest's `source` or a tool's schemas, to `never`, so an answer
// holding one crosses as its JSON text: a plain string on the wire whose type remembers what it
// encodes, and which the edge decodes with that schema. Any operation, and the edge, may use it.

import { ArtifactRevision, PublishAnswer } from "@bricole/protocol";

declare const encoded: unique symbol;

/** The JSON text of a `T`. At runtime a string; RPC passes it as one. */
export type Wire<T> = string & { readonly [encoded]: T };

/** What decodes a `T`: a protocol schema, or anything with its `parse`. */
export type Codec<T> = { parse(input: unknown): T };

/**
 * Writes `value` as the JSON its codec reads. The codec is taken for its type, so a producer can
 * only encode what the edge will decode; the edge parses the text, which is the check.
 */
export function encode<T>(_codec: Codec<T>, value: T): Wire<T> {
  // A string branded with the type its producer was checked against at compile time.
  return JSON.stringify(value) as Wire<T>;
}

/**
 * Reads a value back, parsed by its codec: the boundary where the edge trusts it. The codec may be
 * stricter than the producer's, as the public answer schema is than a stored record's.
 */
export function decode<T extends W, W>(codec: Codec<T>, wire: Wire<W>): T {
  return codec.parse(JSON.parse(wire));
}

// The bundle operations' records: the public answers without the `url` only the edge can form. A
// revision's registry crosses as it was stored.

/** A revision as read, create and readRevision send it. */
export const revisionRecord = ArtifactRevision.omit({ url: true });
export type RevisionRecord = ReturnType<typeof revisionRecord.parse>;

/** A publish's answer as the object sends it. */
export const publishRecord = PublishAnswer.omit({ url: true });
export type PublishRecord = ReturnType<typeof publishRecord.parse>;
