import { z } from "zod";
import { NamedActor } from "./actors";
import { ActorId } from "./ids";
import { Role } from "./primitives";

/** Gives the actor this role, replacing any it had. `owner` can be granted; an artifact keeps at least one. */
export const GrantRequest = z.object({ role: Role });
export type GrantRequest = z.infer<typeof GrantRequest>;

export const Grant = z.object({ actor: ActorId, role: Role });
export type Grant = z.infer<typeof Grant>;

// Who holds a role, for anyone who may list people: owners first, then the others in the order they
// joined. `label` is the directory's label: an Access sign-in's email, or the name the operator gave
// an agent.
export const Member = NamedActor.extend({ role: Role });
export type Member = z.infer<typeof Member>;

export const PeopleList = z.object({ people: z.array(Member) });
export type PeopleList = z.infer<typeof PeopleList>;
