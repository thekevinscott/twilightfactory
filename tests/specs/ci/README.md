# ci tests

Specs for the CI setup: tests.yml, train-tests.yml, the shared setup-tests action and the scripts under .github/scripts that they call. Most parse the workflow YAML and check its structure, since a real run can only happen on GitHub. The rest are pure units over the scripts, such as duration sharding and the per-shard progress check run. None start tf.
