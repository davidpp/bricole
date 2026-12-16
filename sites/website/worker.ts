import { insertEmail, signup, signupConfirmation } from "./waitlist";

export default {
  fetch(request, env) {
    return signup(request, async (email) => {
      await env.WAITLIST.prepare(insertEmail).bind(email).run();
    }, signupConfirmation);
  },
} satisfies ExportedHandler<Env>;
