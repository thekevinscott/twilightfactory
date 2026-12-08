import * as gh from 'twilight-gh';

type Client = ReturnType<typeof gh.client>;

export const loopClients = () => {
  // The loop's one client: every machine and the event sources read through it (#1158).
  let shared: { token: string; github: Client } | undefined;
  const clientFor = (token: string) => {
    if (shared?.token !== token) {
      shared = { token, github: gh.client(token) };
    }
    return shared.github;
  };
  // A command waits on the socket's answer, so its reads skip the pacing of the client's pool (#724).
  let socket: typeof shared;
  const socketClient = (token: string) => {
    if (socket?.token !== token) {
      socket = { token, github: gh.client(token, {}, { paced: false }) };
    }
    return socket.github;
  };
  const helds = new Map<true | 'first', NonNullable<typeof shared>>();
  const heldClient = (token: string, mode: true | 'first') => {
    if (helds.get(mode)?.token !== token) {
      helds.set(mode, { token, github: gh.client(token, {}, { paced: false, held: mode }) });
    }
    return helds.get(mode)?.github as Client;
  };
  return { clientFor, socketClient, heldClient };
};
