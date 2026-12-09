# test-image tests

Specs for the Docker image the suite runs in and for tests/docker/run.sh, which starts it. They check the image stays fast to reuse: Node's compile cache works, and run.sh doesn't rebuild the image when nothing changed. run.sh is checked with a stand-in docker that logs its calls.
