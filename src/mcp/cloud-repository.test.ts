import assert from 'node:assert/strict';
import test from 'node:test';
import { AppError } from '../errors/app-error.js';
import { CloudResourceRepository } from '../resources/cloud-repository.js';
import { McpCloudResourceRepository } from './cloud-repository.js';
import type { CloudResourceDetail, CloudResourceListItem } from '../client/client-api.js';

test('MCP exposes only explicitly enabled cloud resources while ordinary CLI is unchanged', async () => {
  const oldList = CloudResourceRepository.prototype.list;
  const oldGet = CloudResourceRepository.prototype.get;
  const item = (id: string, mcpEnabled?: boolean) => ({ id, mcpEnabled, spaceId: 's', name: id, type: 'doc', createdAt: '', updatedAt: '' }) as CloudResourceListItem;
  const values = [{ ...item('enabled', true), mcpDescription: 'Instructions for AI' }, item('disabled', false), item('legacy')];
  let requestedMcpOnly = false;
  try {
    CloudResourceRepository.prototype.list = async input => {
      requestedMcpOnly = input.mcpOnly === true;
      return { items: values, total: values.length, page: 1, pageSize: 100 };
    };
    CloudResourceRepository.prototype.get = async (_spaceId, id) => values.find(value => value.id === id) as CloudResourceDetail;
    const ordinary = new CloudResourceRepository();
    const mcp = new McpCloudResourceRepository();
    assert.equal((await ordinary.list({ spaceId: 's' })).items.length, 3);
    assert.equal((await ordinary.get('s', 'disabled')).id, 'disabled');
    const filtered = await mcp.list({ spaceId: 's' });
    assert.equal(requestedMcpOnly, true);
    assert.deepEqual(filtered.items.map(value => value.id), ['enabled']);
    assert.equal(filtered.items[0].mcpDescription, 'Instructions for AI');
    assert.equal(filtered.total, 1);
    assert.equal((await mcp.get('s', 'enabled')).id, 'enabled');
    assert.equal((await mcp.get('s', 'enabled')).mcpDescription, 'Instructions for AI');
    for (const id of ['disabled', 'legacy']) {
      await assert.rejects(() => mcp.get('s', id), (error: unknown) => error instanceof AppError && error.code === 'MCP_RESOURCE_DISABLED');
    }
  } finally {
    CloudResourceRepository.prototype.list = oldList;
    CloudResourceRepository.prototype.get = oldGet;
  }
});
