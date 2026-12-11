import assert from 'node:assert/strict';
import test from 'node:test';
import { cloudResourceToGenerateOptions } from './cloud-resource.js';
import type { CloudResourceDetail } from '../client/client-api.js';

for (const type of ['upload', 'editor'] as const) {
  test(`does not use historical Git data for a current ${type} cloud template`, () => {
    const resource = { id: 'qa-template', type: 'template', template: { sourceType: type,
      gitRepo: 'https://old.example.invalid/repo', definition: { source: { type, git: { repo: 'https://old.example.invalid/repo' } } } } } as CloudResourceDetail;
    assert.throws(() => cloudResourceToGenerateOptions(resource), { code: 'CLOUD_TEMPLATE_SOURCE_UNSUPPORTED' });
    resource.template!.sourceType = 'git';
    assert.throws(() => cloudResourceToGenerateOptions(resource), { code: 'CLOUD_TEMPLATE_SOURCE_UNSUPPORTED' });
  });
}
test('preserves valid Git templates and legacy records without an explicit source type', () => {
  const resource = { id: 'qa-template', type: 'template', template: { gitRepo: 'https://git.example.invalid/repo' } } as CloudResourceDetail;
  assert.equal(cloudResourceToGenerateOptions(resource).gitUrl, 'https://git.example.invalid/repo');
  resource.template!.sourceType = 'git';
  resource.template!.definition = { source: { type: 'git', git: { repo: 'https://new.example.invalid/repo' } } };
  assert.equal(cloudResourceToGenerateOptions(resource).gitUrl, 'https://new.example.invalid/repo');
});
