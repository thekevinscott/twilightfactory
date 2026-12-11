# test-proxy tests

These specs cover `test-proxy` ([README](../README.md)), the HTTPS proxy that serves fixture files to code running in a child process, where in-process mocks can't reach. tf's own specs run tf through it to fake GitHub. They are unit specs for agents' own use and never run in CI (#2361).

The specs start a real proxy on localhost and send requests through it from child processes, as tf's specs do. `proxy.test.ts` holds the fixture lookup rules, sessions and record mode. `headers-delay.test.ts` holds the request header log and held-back answers. `refuse.test.ts` holds the hook that fails a spec on a GitHub request without its `x-tf-path` header.
