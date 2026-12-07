import { createOAuthDeviceAuth } from "@octokit/auth-oauth-device";
import { Octokit } from "@octokit/rest";
import { silent } from "./client.js";
import { PATH_HEADER } from "./request-path.js";

export interface Verification {
  userCode: string;
  verificationUri: string;
}

// GitHub's device flow, before there is a token to make a client with. Both of its requests are POSTs.
export const deviceSignIn = async (clientId: string, onVerification: (verification: Verification) => void): Promise<string> => {
  const request = new Octokit({ log: silent }).request.defaults({ headers: { [PATH_HEADER]: "write" } });
  const auth = createOAuthDeviceAuth({
    clientType: "oauth-app",
    clientId,
    scopes: ["repo"],
    request,
    onVerification: ({ user_code, verification_uri }) =>
      onVerification({ userCode: user_code, verificationUri: verification_uri }),
  });
  const { token } = await auth({ type: "oauth" });
  return token;
};
