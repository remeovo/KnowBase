const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
test('vision gateway is an explicit opt-in route and preserves the existing Flash contract', () => {
  const standard = JSON.parse(
    fs.readFileSync('services/model-gateway/config.json'),
  );
  const vision = JSON.parse(
    fs.readFileSync('services/model-gateway/config.vision.json'),
  );
  assert.equal(standard.model_list.length, 1);
  assert.deepEqual(vision.model_list[0], standard.model_list[0]);
  assert.equal(vision.model_list.length, 2);
  assert.equal(vision.model_list[1].model_name, 'knowledge-vision');
  assert.equal(
    vision.model_list[1].litellm_params.model,
    'os.environ/VISION_UPSTREAM_MODEL',
  );
  assert.equal(
    vision.model_list[1].litellm_params.api_key,
    'os.environ/VISION_UPSTREAM_API_KEY',
  );
  assert.equal(vision.model_list[1].litellm_params.num_retries, 0);
  assert.deepEqual(vision.router_settings, standard.router_settings);
  assert.deepEqual(vision.litellm_settings, standard.litellm_settings);
  assert.deepEqual(vision.general_settings, standard.general_settings);
});
