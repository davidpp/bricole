import { limitsOf } from "../../domain/limits";
import { describeApi } from "../discovery";
import type { Handler } from "./handler";

export const describe: Handler<"describe"> = async ({ env }) => ({
  ok: true,
  status: 200,
  json: describeApi(limitsOf(env)),
});
