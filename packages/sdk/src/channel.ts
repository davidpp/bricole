import { channelVersion } from "@bricole/protocol/constants";
import type { AppMessage, ShellMessage } from "@bricole/protocol";
import type { CommentTarget } from "./types";

// The SDK's end of the shell channel: the shell creates a MessageChannel on each load
// of the frame and transfers one port to it. The SDK takes a port only from window.parent and only
// from the shell origin /__bricole/context reported, and answers `hello` on it. Every message it
// sends is a claim the shell validates; none carries a credential, a body or an author.

type Offer = { readonly origin: string; readonly port: MessagePort };

// The shell transfers its port on the frame's load, which can come before an app's connect()
// finishes reading the context, so offers are kept from the moment this module loads.
const offers: Offer[] = [];
let accept: ((offer: Offer) => void) | undefined;

const framed = typeof window !== "undefined" && window.parent !== window;

if (framed)
  window.addEventListener("message", (event) => {
    const [port] = event.ports;
    if (event.source !== window.parent || port === undefined) return;
    if (!isShellHello(event.data)) return;
    const offer = { origin: event.origin, port };
    if (accept === undefined) offers.push(offer);
    else accept(offer);
  });

/** Whether this page runs inside a frame, the only place a shell can be. */
export const insideFrame = framed;

/**
 * Calls `onPort` with each port the shell at `shellOrigin` offers, the ones already offered first.
 * A port from any other origin is closed unanswered.
 */
export function onShellPort(shellOrigin: string, onPort: (port: MessagePort) => void): void {
  accept = (offer) => {
    if (offer.origin === shellOrigin) onPort(offer.port);
    else offer.port.close();
  };
  for (const offer of offers.splice(0)) accept(offer);
}

// The port the annotator said hello on, which the relay (relay.ts) sends its calls on too.
let opened: MessagePort | undefined;
const openedListeners = new Set<(port: MessagePort) => void>();

/** Called by the annotator once it has said hello on `port`: the shell now reads its messages. */
export function portOpened(port: MessagePort): void {
  opened = port;
  for (const listener of openedListeners) listener(port);
}

/** Calls `listener` with the port in use now, if any, and with each one opened after it. */
export function onPortOpened(listener: (port: MessagePort) => void): void {
  openedListeners.add(listener);
  if (opened !== undefined) listener(opened);
}

/** The SDK's hello, sent first on each port: the version it speaks and what it is running. */
export function hello(artifact: string, revision: number): AppMessage {
  return { type: "hello", version: channelVersion, artifact, revision } as AppMessage;
}

function isShellHello(data: unknown): boolean {
  return (
    typeof data === "object" &&
    data !== null &&
    "type" in data &&
    data.type === "hello" &&
    "version" in data &&
    typeof data.version === "number"
  );
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

/** A shell message, shape-checked: the shell validated each target against the protocol. */
export function shellMessage(data: unknown): ShellMessage | undefined {
  if (!isObject(data)) return undefined;
  switch (data["type"]) {
    case "hello":
      return typeof data["version"] === "number" ? (data as ShellMessage) : undefined;
    case "comments.picker":
      return ["off", "ready", "pick", "locked"].includes(String(data["mode"]))
        ? (data as ShellMessage)
        : undefined;
    case "comments.show": {
      const comments = data["comments"];
      return Array.isArray(comments) && comments.every(isShown)
        ? (data as ShellMessage)
        : undefined;
    }
    case "comments.reveal":
      return ["string", "undefined"].includes(typeof data["request"]) && isShown(data)
        ? (data as ShellMessage)
        : undefined;
    case "tools.result":
    case "artifacts.result":
      return isRelayed(data) ? (data as ShellMessage) : undefined;
    default:
      return undefined;
  }
}

function isShown(value: unknown): value is { id: string; target: CommentTarget } {
  return isObject(value) && typeof value["id"] === "string" && isObject(value["target"]);
}

/** A relayed call's answer: its request, and its result or its refusal; the rest is the caller's. */
function isRelayed(data: Record<string, unknown>): boolean {
  if (typeof data["request"] !== "string") return false;
  if (data["ok"] === true)
    return data["type"] === "tools.result"
      ? isObject(data["result"]) && Array.isArray(data["result"]["content"])
      : Array.isArray(data["artifacts"]);
  return (
    data["ok"] === false && typeof data["error"] === "string" && typeof data["message"] === "string"
  );
}
