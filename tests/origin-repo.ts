import { copiedOriginRepo } from './fixture-copy.ts';

// A repo whose origin is a bare repo of the test's own, for specs that watch tf push, as trains do (#2376). The origin's
// path ends in github.com/<repo>.git, so tf reads the same repo name from it as from GitHub's URL.
export const originRepo = (repo = 'thekevinscott/twilightfactory') => copiedOriginRepo(repo);
