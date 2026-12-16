import css from "./avatar.css" with { type: "text" };
import { element, type Placement } from "./html";

export { css as avatarCss };

/** A 24px ink disc with an initial, already escaped; an agent's is squared. */
export function avatar(
  initial: string,
  { agent = false, ...placement }: Placement & { readonly agent?: boolean } = {},
): string {
  return element("span", ["avatar", agent && "is-agent"], initial, placement);
}

/** An avatar then a name that ellipsises, as a row's cell. */
export function personCell(content: string, placement?: Placement): string {
  return element("span", ["person-cell"], content, placement);
}

/** Who has access: one `<li>` per person, already escaped. */
export function peopleList(items: string, placement?: Placement): string {
  return element("ul", ["people-list"], items, placement);
}

/** A person's line in the people list: their name and marks. */
export function person(content: string, placement?: Placement): string {
  return element("span", ["person"], content, placement);
}

export function personName(content: string, placement?: Placement): string {
  return element("span", ["person-name"], content, placement);
}

/** "(you)" after the signed-in person's name. */
export function personYou(content: string, placement?: Placement): string {
  return element("span", ["person-you"], content, placement);
}

/** A person's role, aligned to the end of their line. */
export function personRole(content: string, placement?: Placement): string {
  return element("span", ["person-role"], content, placement);
}

/** Marks an agent, or a person, wherever an actor is named. */
export function actorKind(content: string, placement?: Placement): string {
  return element("span", ["actor-kind"], content, placement);
}
