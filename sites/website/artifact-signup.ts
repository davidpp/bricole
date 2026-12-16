import { insertEmail, signup } from "./waitlist";

export function artifactSignup(message: string) {
  return {
    fetch(request: Request, env: { DB: { sql: Pick<SqlStorage, "exec"> } }) {
      return signup(request, (email) => { env.DB.sql.exec(insertEmail, email); }, message);
    },
  };
}
